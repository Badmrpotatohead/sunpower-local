# Legacy PVS6 compatibility

The default `PVS_API=varserver` mode uses the newer authenticated SunStrong API.
It never silently falls back after an authentication failure.

## Experimental older-firmware mode

Older PVS6 gateways, including candidates running build 61707, may expose the
read-only `GET /cgi-bin/dl_cgi?Command=DeviceList` endpoint on their installer LAN.
This adapter is tested against synthetic gateway responses. It has NOT been
verified on a physical gateway running build 61707. It changes no gateway
settings, firmware or passwords.

On the Linux PC or Pi connected to PVS6 LAN1, install Node.js 24 LTS. Extract the
server to a writable folder, run `npm ci` in `server/`, copy `.env.example` to
`.env`, then set:

```dotenv
PVS_HOST=172.27.153.1
PVS_API=legacy
PVS_LEGACY_METER_MODE=auto
```

Legacy mode does not require `PVS_PASSWORD` and sends no authentication header.
It uses HTTPS by default. `PVS_URL` can explicitly select the gateway protocol;
the adapter never silently switches to HTTP. Existing self-signed TLS handling
is confined to requests to the configured PVS gateway.

First run `npm run diagnose-legacy`. The diagnostic makes one DeviceList GET and
reports device counts, a recognized consumption subtype and compatibility. It
prints no serial numbers, passwords, cookies, raw payload or gateway IP, and
creates no database readings. A 401/403 remains a failure; no alternate login,
commissioning or control endpoints are tried.

If `compatible` is true, run `npm run poll-once`, then `npm start`. Readings use
the existing SQLite schema, dashboard and widget. History fills as readings
arrive; old gateway history is not imported.

## Meter interpretation

Exactly one working production meter (`PVS5-METER-P`) and one working consumption
meter (`PVS5-METER-C`) are required. Values are already kW and kWh.

- `NET_CONSUMPTION_*`: consumption is grid import/export; home = solar + grid.
- `TOTAL_CONSUMPTION_*` or `GROSS_CONSUMPTION_*`: consumption is home demand;
  grid = home - solar.
- Unknown/missing subtype: no reading is stored. Confirm actual meter/CT wiring
  before explicitly setting `PVS_LEGACY_METER_MODE=net` or `total`. Do not guess
  from whether the current value is positive or negative.

Missing/error meters, malformed data, multiple meters and negative derived home
usage fail clearly instead of becoming zeros. Known battery/SunVault/ESS devices
are rejected: PV + grid is insufficient for home usage with storage. A battery
not described in the device list cannot be detected; legacy mode is for PV-only
systems. Per-panel data includes only working inverters with valid metrics.

## Connect the Windows widget

The Linux PC/Pi needs access to PVS6 LAN1 and your home network, for example
Ethernet to LAN1 plus Wi-Fi to the router. In the [Microsoft Store version of Sunpath](https://apps.microsoft.com/detail/9n4hfrtlqk7p) (1.0.2.0 or later), open
Sunpath from Start and enter the SERVER's home-network address, such as
`http://192.168.1.20:3457`. Choose Test connection, then Save address, then Refresh
on the card. Do not enter the gateway's `172.27.153.1` address in the widget.

The dashboard has no login. Keep access on your home network and do not forward
its port to the internet. Its restart action remains limited to server loopback.

## Evidence and checks

- [Original DeviceList route and field documentation](https://github.com/ginoledesma/sunpower-pvs-exporter/blob/master/sunpower_pvs_notes.md)
- [Observed meter subtypes and legacy payloads](https://github.com/nicktimko/sunpower-stats#power-meter)
- [SunStrong's newer authenticated API](https://github.com/SunStrong-Management/pypvs/blob/main/doc/LocalAPI.md)

Run `npm test` in `server/`. Coverage includes units/signs, both wiring modes,
malformed data, explicit protocol selection, real poller-to-SQLite writes,
unchanged modern authentication, denied legacy access and diagnostic redaction.
All gateway fixtures and serial numbers used by tests are synthetic.
