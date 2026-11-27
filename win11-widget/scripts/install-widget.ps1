<#
.SYNOPSIS
  Sideloads the Sunpath Solar widget provider so it appears in the Win+W widget picker.

.DESCRIPTION
  The project is a framework-dependent, single-project MSIX. A normal MSBuild build
  produces a "loose layout" under bin\...\ (AppxManifest.xml + binaries + Assets) but
  does NOT inject the Windows App SDK framework PackageDependency into that loose
  manifest. Without it, the widget host can launch the COM server but the
  Microsoft.Windows.Widgets WinRT types fail to resolve.

  This script:
    1. (optional) builds Release|x64,
    2. injects the Microsoft.WindowsAppRuntime.2 framework PackageDependency into the
       generated AppxManifest.xml if it is missing,
    3. removes any previously installed copy of this widget package,
    4. registers the loose layout (Add-AppxPackage -Register), which is the supported
       sideload path Visual Studio itself uses for F5 debugging (needs Developer Mode),
    5. adds the loopback exemption so the widget may talk to the local server
       (only when run as Administrator; otherwise it prints the command).

  After it runs, open Win+W -> Add widgets and "Sunpath Solar" appears in the picker.

.PARAMETER Build
  Also rebuild Release|x64 before deploying (requires Visual Studio MSBuild on PATH or
  discoverable via vswhere).
#>
[CmdletBinding()]
param(
    [switch]$Build
)

$ErrorActionPreference = 'Stop'
$repoRoot   = Split-Path -Parent $PSScriptRoot
$projectDir = Join-Path $repoRoot 'src\SunpathWidget'
$outDir     = Join-Path $projectDir 'bin\x64\Release\net8.0-windows10.0.19041.0'
$manifest   = Join-Path $outDir 'AppxManifest.xml'

# --- Windows App SDK 2.x framework package the widget COM server depends on ---
$fwName      = 'Microsoft.WindowsAppRuntime.2'
$fwPublisher = 'CN=Microsoft Corporation, O=Microsoft Corporation, L=Redmond, S=Washington, C=US'
$fwMinVer    = '2.0.0.0'
$packageName = 'SunpowerLocal.SunpathWidget'

function Find-MSBuild {
    $vswhere = "${env:ProgramFiles(x86)}\Microsoft Visual Studio\Installer\vswhere.exe"
    if (Test-Path $vswhere) {
        $p = & $vswhere -latest -prerelease -products * -requires Microsoft.Component.MSBuild `
              -find 'MSBuild\**\Bin\MSBuild.exe' | Select-Object -First 1
        if ($p) { return $p }
    }
    $cmd = Get-Command MSBuild.exe -ErrorAction SilentlyContinue
    if ($cmd) { return $cmd.Source }
    return $null
}

if ($Build) {
    $msbuild = Find-MSBuild
    $sln = Join-Path $repoRoot 'SunpathWidget.sln'
    if ($msbuild) {
        Write-Host "Building Release|x64 with $msbuild ..."
        & $msbuild $sln /p:Configuration=Release /p:Platform=x64 /t:Rebuild /v:minimal /nologo
    } elseif (Get-Command dotnet.exe -ErrorAction SilentlyContinue) {
        Write-Host 'Building Release|x64 with the .NET SDK (dotnet build) ...'
        & dotnet build $sln -c Release -p:Platform=x64
    } else {
        throw 'Neither Visual Studio (MSBuild) nor the .NET 8+ SDK was found. Install the .NET SDK first.'
    }
    if ($LASTEXITCODE -ne 0) { throw "Build failed (exit $LASTEXITCODE)." }
}

# A Visual Studio build writes AppxManifest.xml into the output folder; a plain
# `dotnet build` only copies Package.appxmanifest. Build the same loose layout:
# the manifest under its packaged name, plus the Public folder that the
# manifest's widget extension points at.
if (-not (Test-Path $manifest)) {
    $source = Join-Path $outDir 'Package.appxmanifest'
    if (-not (Test-Path $source)) {
        throw "Build output not found at $outDir. Build the project first (or pass -Build)."
    }
    Copy-Item $source $manifest -Force
    Write-Host 'Created AppxManifest.xml from Package.appxmanifest.'
}
$publicDir = Join-Path $outDir 'Public'
if (-not (Test-Path $publicDir)) {
    New-Item -ItemType Directory -Force -Path $publicDir | Out-Null
    Get-ChildItem (Join-Path $outDir 'Assets') -Filter 'WidgetScreenshot*.png' |
        Copy-Item -Destination $publicDir -Force
}

# --- 1. Inject the framework PackageDependency if the build left it out ---
[xml]$xml = Get-Content $manifest -Raw
$ns = $xml.DocumentElement.NamespaceURI   # appx foundation namespace
$nsm = New-Object System.Xml.XmlNamespaceManager($xml.NameTable)
$nsm.AddNamespace('d', $ns)

$deps = $xml.SelectSingleNode('/d:Package/d:Dependencies', $nsm)
if ($null -eq $deps) { throw 'No <Dependencies> element in manifest.' }

$existing = $deps.SelectSingleNode("d:PackageDependency[@Name='$fwName']", $nsm)
if ($null -eq $existing) {
    $dep = $xml.CreateElement('PackageDependency', $ns)
    $dep.SetAttribute('Name', $fwName)
    $dep.SetAttribute('MinVersion', $fwMinVer)
    $dep.SetAttribute('Publisher', $fwPublisher)
    [void]$deps.AppendChild($dep)
    $xml.Save($manifest)
    Write-Host "Injected framework dependency on $fwName (MinVersion $fwMinVer)."
} else {
    Write-Host "Framework dependency on $fwName already present."
}

# --- 2. Remove any previously installed package (so we register the fixed build) ---
$installed = Get-AppxPackage -Name $packageName -ErrorAction SilentlyContinue
if ($installed) {
    Write-Host "Removing existing $($installed.PackageFullName) ..."
    $installed | Remove-AppxPackage
}

# --- 3. Register the loose layout (sideload) ---
Write-Host "Registering $manifest ..."
Add-AppxPackage -Register $manifest -ForceUpdateFromAnyVersion

# --- 4. Report ---
$pkg = Get-AppxPackage -Name $packageName -ErrorAction SilentlyContinue
if ($pkg) {
    Write-Host "Installed: $($pkg.PackageFullName)"
    Write-Host "Location : $($pkg.InstallLocation)"
    # Packaged apps cannot reach localhost without a loopback exemption.
    $isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole(
        [Security.Principal.WindowsBuiltInRole]::Administrator)
    if ($isAdmin) {
        CheckNetIsolation LoopbackExempt -a "-n=$($pkg.PackageFamilyName)" | Out-Null
        Write-Host "Loopback exemption added for $($pkg.PackageFamilyName)."
    } else {
        Write-Host ''
        Write-Host 'One more step, in an ADMINISTRATOR PowerShell window, so the widget can reach the server:'
        Write-Host "  CheckNetIsolation LoopbackExempt -a -n=$($pkg.PackageFamilyName)"
    }
    Write-Host ''
    Write-Host 'Open Win+W -> Add widgets to confirm "Sunpath Solar" appears in the picker.'
} else {
    throw "Registration reported success but $packageName is not installed."
}
