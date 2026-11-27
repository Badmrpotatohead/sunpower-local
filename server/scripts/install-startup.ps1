<#
.SYNOPSIS
  Makes SunPower Local start by itself when you sign in to Windows.

.DESCRIPTION
  Registers a scheduled task for the current user ("SunPower Local") that runs
  scripts\start-hidden.vbs at sign-in, which starts the server and poller with
  no console window. No administrator rights needed.

  Remove it again with:
    powershell -ExecutionPolicy Bypass -File scripts\install-startup.ps1 -Remove
#>
[CmdletBinding()]
param([switch]$Remove)

$ErrorActionPreference = 'Stop'
$taskName = 'SunPower Local'

if ($Remove) {
    Unregister-ScheduledTask -TaskName $taskName -Confirm:$false -ErrorAction SilentlyContinue
    Write-Host "Removed the '$taskName' startup task."
    return
}

if (-not (Get-Command node.exe -ErrorAction SilentlyContinue)) {
    throw 'Node.js was not found on PATH. Install Node.js 18 or newer first.'
}

$vbs = Join-Path $PSScriptRoot 'start-hidden.vbs'
$user = "$env:USERDOMAIN\$env:USERNAME"
$action = New-ScheduledTaskAction -Execute 'wscript.exe' -Argument ('"' + $vbs + '"')
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $user
$settings = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -StartWhenAvailable `
    -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero)
$principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited

Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $trigger -Settings $settings `
    -Principal $principal -Description 'Starts the SunPower Local solar monitor at sign-in.' -Force | Out-Null
Write-Host "Registered '$taskName'. It starts at your next sign-in."
Write-Host "To start it right now without signing out:  wscript `"$vbs`""
