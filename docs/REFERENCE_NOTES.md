# What the reference HTML contains

Source: `reference/kgp-iot-console-website.html` (the client's file; not in Git, because it lists staff emails and passwords), application script (the `TYPES` registry onward).
Only types, metrics, units, limits, control labels and features are carried over. No logic, no styling.

## Device types (29, of which 15 controllable)

| Key | Label | Primary reading | Control labels (Auto / On / Off) | Alert limit in HTML | Energy field |
|---|---|---|---|---|---|
| street_light | Street Light | load W | Auto Mode / Manual ON / Manual OFF | none | energy (kWh) |
| smart_meter | Smart Meter | load W | Auto Mode / Supply ON / Supply OFF | none | energy (kWh) |
| tank | Tank Level Indicator | level % | not controllable | level < 20 | |
| motor | Motor Controller | rpm RPM | Auto Mode / Force Run / Force Stop | vibration > 4 | |
| traffic | Traffic Signal Monitor | vehicles /hr | Auto Timing / Manual Override / Flashing Mode | health < 80 | |
| parking | Smart Parking System | occupancy % | not controllable | occupancy > 90 | |
| water_quality | Water Quality Tester | ph | not controllable | ph < 6.5 or > 8.5 | |
| air_quality | Air Quality Tester | aqi | not controllable | aqi > 150 | |
| dustbin | Smart Dustbin | fill % | not controllable | fill > 85 | |
| solar | Smart Solar Analyzer | power W | Auto Mode / Inverter ON / Inverter OFF | none | generated (kWh, "today") |
| soil_moisture | Smart Soil Moisture Sensor | moisture % | not controllable | moisture < 25 | |
| weather_station | Weather Monitoring Station | temp °C | not controllable | none | |
| gas_leak | Gas Leak Detector | gasLevel ppm | not controllable | gasLevel > 400 | |
| irrigation_valve | Smart Irrigation Valve | flowRate L/min | Auto Schedule / Valve OPEN / Valve CLOSED | none | |
| ev_charger | EV Charging Station | power kW | Auto Mode / Start Charging / Stop Charging | none | sessionEnergy (kWh, per session) |
| rain_wind | Rain & Wind Monitoring Station | windSpeed km/h | not controllable | windGust > 60 | |
| industrial_machine | Industrial Machine Monitor | vibration mm/s | Auto Mode / Force Run / Force Stop | vibration > 7 | |
| agri_controller | Smart Agriculture Controller | soilMoisture % | Auto Mode / Irrigation ON / Irrigation OFF | soilMoisture < 20 | |
| gps_tracker | GPS Vehicle Tracker | speed km/h | Auto Mode / Engine Enabled / Engine Immobilized | none | |
| building_gateway | Smart Building Gateway | connectedDevices | not controllable | none | |
| cctv_gateway | CCTV Gateway | camerasOnline | Auto Mode / Recording ON / Recording OFF | none | |
| fleet_gateway | Fleet Gateway | vehiclesConnected | not controllable | none | |
| smart_home | Smart Home Controller | devicesConnected | Auto Mode / Home Mode / Away Mode | none | |
| fire_alarm_gateway | Fire Alarm Gateway | activeAlarms | not controllable | activeAlarms > 0 | |
| smoke_detector | Smoke Detector | smokeLevel % | not controllable | smokeLevel > 40 | |
| irrigation_controller | Smart Irrigation Controller | flowRate L/min | Auto Schedule / Manual Irrigation ON / Manual Irrigation OFF | none | |
| machine_monitor_unit | Machine Monitoring Unit | avgHealth % | not controllable | avgHealth < 60 | |
| water_flow_meter | Water Flow Meter | flowRate L/min | Auto Mode / Supply ON / Supply OFF | none | |
| generator_monitor | Generator Monitor | load % | Auto Mode / Start Generator / Stop Generator | fuelLevel < 15 | |

The full metric lists (key, label, unit, decimals, text or number) will be copied verbatim into
`packages/shared/src/device-types.ts` in Phase 1, with a test that checks the 29/15 counts.

Text metrics (values are words, not numbers): phase, pump, lid, status, valveStatus, connector,
windDirection, ignition, location, recording, mode, activeZone, schedule. Their allowed values are
not defined anywhere; the HTML simulator uses e.g. phase Red/Yellow/Green, gas status Safe/Leak Detected.

## Sample fleet

34 devices across 5 sites: Bhimavaram, Palakollu, Tadepalligudem, Undi, Narsapur. Each has a type,
name, site, vendor, Wi-Fi or LTE, and firmware version for controllable types. They become the
**development seed only** (labelled simulated), never production data.

## Problems found beyond the prompt's list

1. **The generated sketch cannot be what is running today.** It uses port 1883 with no TLS and a
   username/password, which AWS IoT Core rejects. So the devices that "already publish to IoT Core"
   run different firmware, and the topic and body in the sketch are not evidence of the real format.
2. **PubSubClient's default packet limit is 256 bytes.** The sketch never calls `setBufferSize`, so
   types with many metrics (Air Quality has 10, Parking 8) would fail to publish silently.
3. **SIM800L is unlikely to reach AWS IoT Core.** The LTE template names SIM800L or SIM7600. AWS IoT Core
   needs TLS 1.2 with client certificates, which SIM800L firmware generally does not handle reliably. Which modem the LTE devices really use matters.
4. **Several energy fields reset.** `generated` is "Generated Today" (daily reset), `sessionEnergy`
   resets per charging session. "Closing minus opening" only works for lifetime registers.
5. **Many counters are "today" values** (entries, exits, revenue, totalFlow, totalRainfall,
   motionEvents, alertsToday, faultsToday, waterUsedToday). Whose midnight they reset at is unknown.
6. **Telemetry has no on/off state.** Nothing in any type's metric list reports whether the relay is
   actually on, so the HTML shows the last *requested* state as if it were real.
7. **Reboot has no command at all.** Legacy firmware understands only `ON` and `OFF`.
8. **Device matching uses `topic.includes(...)`**, so `devices/tank-1` matches `devices/tank-10`.
   It also falls back to the name in the message body, which any device can spoof.
9. **GPS location is free text** ("NH16, Bhimavaram"), with no latitude/longitude.
10. **Fire alarm alert is `activeAlarms > 0`**; it never fires for a gateway that is offline, which is
    the most dangerous case.
11. **Invoice numbers are taken from the device ID** (`INV-` + last 5 characters), so they are not
    sequential and can collide.
12. **Settings text says billing covers "street lights, smart meters, and solar"**, while the code also
    bills EV chargers. Both are wrong per the prompt (solar is generation, EV is sessions).
13. **"Uptime" and the 14-day energy history are random numbers** generated at page load.
14. **Vendors are well-known third-party brands** (Signify, L&T, Kirloskar, Honeywell, Hikvision…),
    while the brief says KGP makes the hardware. Probably KGP's unit is fitted to that equipment.
15. **The logo mark** is a rounded square with a "K" stroke and a dot. It will be redrawn as SVG and
    recoloured to the brand teal.
