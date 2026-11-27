# SunPower Local

Your SunPower solar data, on your own computer. No cloud, no account, no
subscription, no Home Assistant.

SunPower went bankrupt in 2024. If you have a SunPower system with a **PVS6**
gateway and want to keep seeing what your panels are doing, without depending
on anyone's app or servers, this reads the numbers straight from the gateway
on your home network and keeps them on your PC.

![Dashboard on a desktop browser](docs/dashboard-desktop.png)

It has three parts. You only need the first one; the other two are extras.

| Part | What it is |
|------|------------|
| [`server/`](server) | Reads the gateway every 5 minutes, saves each reading in a small database file on your PC, and serves a dashboard you can open in any browser on your home network, phone included. |
| [`desktop-widget/`](desktop-widget) | A small always-visible window in the corner of your Windows desktop showing solar, home and grid power right now. |
| [`win11-widget/`](win11-widget) | An optional card for the Windows 11 Widgets board (Win+W). Also available ready-made from the Microsoft Store. |

<p>
  <img src="docs/dashboard-phone.png" alt="Panels heat map on a phone" width="260">
  <img src="docs/desktop-widget.png" alt="Desktop widget" width="340">
</p>

*(Screenshots show the built-in demo with made-up numbers.)*

What you get on the dashboard:

- **Live flow:** how much the panels are making, what the house is using, and whether you're buying from or selling to the grid.
- **History:** daily, monthly and yearly production and use, with a "compare to last year" switch once you have a year of data.
- **Panels:** a heat map of every panel's output (most SunPower panels have their own micro-inverter that the gateway reports on, so you can spot a shaded or failing one), with the serial number and lifetime energy of each.
- **Weather and sunrise/sunset** (optional).

## What you need

- A SunPower system with a **PVS6** gateway, on firmware new enough to have the
  local data service that uses the `ssm_owner` login. Older firmware can try
  the [experimental read-only legacy mode](docs/legacy-pvs6-support.md).
- The gateway connected to your home network (Wi-Fi or Ethernet), and a PC on
  the same network that stays on. The server runs anywhere Node.js runs; the
  start-at-sign-in helper and the widgets are Windows-only.
- [Node.js](https://nodejs.org) 18 or newer (the LTS download is fine).
- Your gateway's **IP address** (look in your router's list of connected
  devices) and its **serial number** (on the label on the gateway). The
  password is the **last 5 characters of the serial number**.

## Set up the server

1. Download this repository (green **Code** button → **Download ZIP**, then
   unzip it), or `git clone` it.
2. Open PowerShell in the `server` folder and install:

   ```powershell
   npm install
   ```

3. Make your settings file and open it:

   ```powershell
   Copy-Item .env.example .env
   notepad .env
   ```

   Fill in `PVS_HOST` (the gateway's IP) and `PVS_PASSWORD` (last 5
   characters of its serial). Optionally add `LATITUDE` / `LONGITUDE` for the
   weather. Everything is explained in the file. `.env` never leaves your PC.

4. Check that it can talk to your gateway:

   ```powershell
   npm run poll-once
   ```

   You should see `Authenticated` and a line starting `Stored reading: pv=...`.
   If you see `Auth failed: HTTP 401`, the password is wrong; if it times out,
   check the IP address.

5. Start it:

   ```powershell
   npm start
   ```

   Open **http://localhost:3457** on this PC, or **http://&lt;this PC's IP&gt;:3457**
   from your phone on the same Wi-Fi (your phone's browser can add it to the
   home screen like an app). Stop it with Ctrl+C.

   The first day of charts fills in as readings arrive. The software only
   records while it's running, so it can't show history from before you
   installed it.

6. Optional: start it automatically, hidden, whenever you sign in to Windows:

   ```powershell
   powershell -ExecutionPolicy Bypass -File scripts\install-startup.ps1
   ```

   Undo with the same command plus `-Remove`.

### Try it without a gateway

```powershell
npm run demo
```

This starts a pretend gateway with made-up numbers and a separate demo
database, so you can look around before setting anything up. If your real
server is already running on port 3457, stop it first or run the demo on
another port: `$env:PORT=3557; npm run demo`.

## Desktop widget (Windows)

Shows live solar / home / grid power in the bottom-right corner of your
screen, with buttons to open the dashboard and restart the server.

```powershell
cd desktop-widget
npm install
npm start
```

Right-click the sun icon in the system tray for options:

- **Start with Windows:** tick it to have the widget start when you sign in.
- **Settings (server address)...:** opens `settings.json`. Change
  `serverUrl` if the server runs on a different PC (for example
  `http://192.168.1.20:3457`). Changes apply within a few seconds.

`npm run build` makes a stand-alone installer in `desktop-widget\dist`.

## Windows 11 Widgets board card

**Easiest:** install [Sunpath from the Microsoft Store](https://apps.microsoft.com/detail/9n4hfrtlqk7p).
Open Sunpath from the Start menu to enter your server's address (version
1.0.2.0 or later), choose **Test connection**, then **Save address**. Then press
Win+W → **Add widgets** → **Sunpath Solar**.

**Build it yourself (experimental):** the `win11-widget/` folder is the same
idea as a sideloaded app you build from source. It needs more setup:

1. Windows 11, with **Developer Mode** on (Settings → System → For
   developers).
2. The [.NET SDK](https://dotnet.microsoft.com/download) 8 or newer, and the
   [Windows App SDK 2.x runtime](https://learn.microsoft.com/windows/apps/windows-app-sdk/downloads).
3. In an **Administrator** PowerShell window, in the `win11-widget` folder:

   ```powershell
   powershell -ExecutionPolicy Bypass -File scripts\install-widget.ps1 -Build
   ```

   This builds the card, installs it for your account, and allows it to
   reach the server on this PC (Windows blocks that for packaged apps by
   default).
4. Run **Sunpath** once from the Start menu, then press Win+W → **Add widgets**
   → **Sunpath Solar**.

It reads the server at `http://127.0.0.1:3457`. To use another address,
create `%USERPROFILE%\.sunpower-local\widget-settings.json` containing
`{ "serverUrl": "http://192.168.1.20:3457" }`, or set a `SUNPOWER_LOCAL_URL`
environment variable.

## Privacy and security

- Your gateway password and readings stay on your PC (`server\.env` and
  `server\data\solar.db`).
- The only requests that leave your home network: the weather lookup to
  [Open-Meteo](https://open-meteo.com) (free, no account), sent only if you set
  `LATITUDE` / `LONGITUDE`, and the dashboard's web font from Google Fonts.
- The dashboard has **no login**: anyone on your home network can view it.
  Don't forward its port to the internet. The restart buttons only work from
  the PC the server runs on.

## For tinkerers

The server has a small JSON API the dashboard and widgets use:

| Endpoint | Returns |
|----------|---------|
| `GET /api/live` | Latest reading: `pv_p` (solar kW), `site_load_p` (home kW), `net_p` (grid kW, positive = buying), `pv_en` (lifetime kWh), `timestamp` |
| `GET /api/history?days=N` | Daily `solar_kwh`, `home_kwh`, `grid_kwh`, `peak_solar_kw` |
| `GET /api/inverters` | Latest reading per panel inverter: serial, kW, lifetime kWh, temperature, offline flag |
| `GET /api/inverters/history?days=N` | Daily average output per inverter |
| `GET /api/peak` | Today's highest solar output and when |
| `GET /api/lifetime` | Lifetime production |
| `GET /api/weather` | Condition, temperature (°F), humidity, sunrise, sunset |
| `GET /api/health` | Server status |

Readings are stored in SQLite at `server\data\solar.db` (tables `readings`
and `inverter_readings`), so you can also open it with any SQLite tool.

How the gateway is read: `GET https://<gateway>/auth?login` with basic auth
`ssm_owner:<password>` gives a session cookie, then
`/vars?match=livedata&fmt=obj` and `/vars?match=inverter&fmt=obj` return the
data. The gateway uses a self-signed certificate, which the poller accepts
for these requests only.

## Known limitations

- Only records while the server is running; there's no import of older data.
- The Panels map starts with all panels in one grid in the gateway's order.
  You can rename it, split it into roof sections and change the shape with
  **Edit layout**; tap a panel to see its serial number and match it to your
  roof.
- Temperatures are in °F.
- The build-it-yourself Windows 11 widget is experimental and has been tested on one machine.

## Not affiliated

This is an independent project. It isn't made, endorsed or supported by
SunPower, SunStrong or any installer. Use it at your own risk; it only reads
from the gateway and never changes its settings.

## License

MIT, © 2026 Sivants LLC. See [LICENSE](LICENSE).
