/**
 * DEVELOPMENT ONLY. The sample fleet from the client's reference HTML, used by the seed script and
 * the simulator. These devices are marked `simulated` and must never be loaded in production.
 * Not imported by the web app.
 */
import { createHash } from 'node:crypto';
import { slugFromName } from './adapter.ts';

export interface SampleDevice {
  type: string;
  name: string;
  site: string;
  vendor: string;
  network: 'WiFi' | 'LTE';
  startsOffline: boolean;
  outputOn: boolean;
  values: Record<string, number | string>;
}

export const SAMPLE_SITE_NAMES = ['Bhimavaram', 'Palakollu', 'Tadepalligudem', 'Undi', 'Narsapur'];

/** Approximate town centres, from public maps. Simulated devices are placed around them. */
const SAMPLE_SITE_POSITIONS: Record<string, { lat: number; lng: number }> = {
  Bhimavaram: { lat: 16.5449, lng: 81.5212 },
  Palakollu: { lat: 16.5167, lng: 81.7333 },
  Tadepalligudem: { lat: 16.8138, lng: 81.5212 },
  Undi: { lat: 16.5996, lng: 81.4637 },
  Narsapur: { lat: 16.4345, lng: 81.6966 },
};
export const SAMPLE_SITES = SAMPLE_SITE_NAMES.map((name, i) => ({ id: `site_${name.toLowerCase()}`, name, order: i + 1, ...SAMPLE_SITE_POSITIONS[name] }));

export const SAMPLE_RAW: SampleDevice[] = [
  { type: 'street_light', name: 'GUNUPUDI-STREET-LIGHT', site: 'Bhimavaram', vendor: 'Signify', network: 'WiFi', startsOffline: false, outputOn: false, values: {voltage: 269, current: 0, load: 0, energy: 79.04, pf: 0, freq: 50, temp: 39.1, door: 'Closed'} },
  { type: 'street_light', name: 'PALAKOLLU-STREET-LIGHT', site: 'Palakollu', vendor: 'Signify', network: 'LTE', startsOffline: false, outputOn: true, values: {voltage: 231, current: 1.8, load: 412, energy: 154.32, pf: 0.94, freq: 49.9, temp: 34.6, door: 'Closed'} },
  { type: 'smart_meter', name: 'TADEPALLIGUDEM-SMART-METER', site: 'Tadepalligudem', vendor: 'L&T', network: 'LTE', startsOffline: false, outputOn: true, values: {voltage: 238, current: 5.2, load: 1180, energy: 602.8, pf: 0.97, freq: 50.1} },
  { type: 'tank', name: 'OHSS-OVERHEAD-TANK', site: 'Bhimavaram', vendor: 'AquaSense', network: 'WiFi', startsOffline: false, outputOn: true, values: {level: 62, volume: 3100, capacity: 5000, temp: 27.4, pump: 'Running'} },
  { type: 'motor', name: 'BOREWELL-MOTOR-01', site: 'Undi', vendor: 'Kirloskar', network: 'LTE', startsOffline: false, outputOn: true, values: {voltage: 414, current: 8.2, rpm: 1440, vibration: 1.2, temp: 46, runHours: 812} },
  { type: 'traffic', name: 'MAIN-JN-TRAFFIC-SIGNAL', site: 'Bhimavaram', vendor: 'Q-Free', network: 'LTE', startsOffline: false, outputOn: true, values: {phase: 'Green', cycle: 90, vehicles: 128, health: 96} },
  { type: 'parking', name: 'RTC-COMPLEX-PARKING', site: 'Bhimavaram', vendor: 'ParkSmart', network: 'WiFi', startsOffline: false, outputOn: true, values: {total: 120, occupied: 87, available: 33, occupancy: 72.5, entries: 214, exits: 198, avgDuration: 46, revenue: 3860, peakHours: '5 PM to 8 PM'} },
  { type: 'water_quality', name: 'GODAVARI-WATER-QUALITY', site: 'Narsapur', vendor: 'HydroLab', network: 'LTE', startsOffline: false, outputOn: true, values: {ph: 7.2, tds: 310, turbidity: 3.1, temp: 24.5, dissolvedOxygen: 7.8, conductivity: 465, status: 'Good'} },
  { type: 'air_quality', name: 'BHIMAVARAM-AQI-STATION', site: 'Bhimavaram', vendor: 'AirSense', network: 'WiFi', startsOffline: false, outputOn: true, values: {aqi: 118, pm25: 62, pm10: 88, co2: 480, co: 1.2, no2: 34, so2: 12, o3: 28, temp: 33.4, humidity: 58} },
  { type: 'air_quality', name: 'TADEPALLIGUDEM-AQI-STATION', site: 'Tadepalligudem', vendor: 'AirSense', network: 'LTE', startsOffline: false, outputOn: true, values: {aqi: 76, pm25: 38, pm10: 55, co2: 410, co: 0.7, no2: 19, so2: 7, o3: 34, temp: 31.8, humidity: 64} },
  { type: 'dustbin', name: 'MARKET-SMART-DUSTBIN-04', site: 'Palakollu', vendor: 'CleanTech', network: 'LTE', startsOffline: false, outputOn: true, values: {fill: 78, weight: 34, lid: 'Closed', battery: 64, capacity: 120, temp: 32, humidity: 55, gasLevel: 210, odorLevel: 'low'} },
  { type: 'solar', name: 'ROOFTOP-SOLAR-ANALYZER', site: 'Tadepalligudem', vendor: 'Luminous', network: 'WiFi', startsOffline: false, outputOn: true, values: {panelVoltage: 380, panelCurrent: 9.5, power: 3420, generated: 18.6, battery: 82} },
  { type: 'dustbin', name: 'BUSSTAND-SMART-DUSTBIN-01', site: 'Narsapur', vendor: 'CleanTech', network: 'LTE', startsOffline: true, outputOn: false, values: {fill: 12, weight: 5, lid: 'Closed', battery: 8, capacity: 120, temp: 32, humidity: 55, gasLevel: 210, odorLevel: 'low'} },
  { type: 'soil_moisture', name: 'PADDY-FIELD-SOIL-SENSOR-01', site: 'Undi', vendor: 'AgroSense', network: 'LTE', startsOffline: false, outputOn: true, values: {moisture: 38, soilTemp: 26.2, ec: 1.4, battery: 71} },
  { type: 'weather_station', name: 'BHIMAVARAM-WEATHER-STATION', site: 'Bhimavaram', vendor: 'Davis Instruments', network: 'WiFi', startsOffline: false, outputOn: true, values: {temp: 33.6, humidity: 61, rainfall: 2.4, windSpeed: 14.5, pressure: 1008} },
  { type: 'gas_leak', name: 'LPG-GODOWN-GAS-DETECTOR-01', site: 'Palakollu', vendor: 'SafeAir', network: 'LTE', startsOffline: false, outputOn: true, values: {gasLevel: 82, status: 'Safe', temp: 31.2, battery: 90} },
  { type: 'irrigation_valve', name: 'FIELD-B-IRRIGATION-VALVE', site: 'Undi', vendor: 'AgroSense', network: 'LTE', startsOffline: false, outputOn: true, values: {flowRate: 42.5, valveStatus: 'Open', pressure: 2.4, totalFlow: 1860} },
  { type: 'ev_charger', name: 'RTC-COMPLEX-EV-CHARGER-01', site: 'Bhimavaram', vendor: 'Exicom', network: 'WiFi', startsOffline: false, outputOn: true, values: {voltage: 230, current: 16, power: 3.7, sessionEnergy: 9.8, connector: 'Connected'} },
  { type: 'rain_wind', name: 'BHIMAVARAM-RAIN-WIND-STATION', site: 'Bhimavaram', vendor: 'Davis Instruments', network: 'LTE', startsOffline: false, outputOn: true, values: {rainfall: 2.4, totalRainfall: 18.6, windSpeed: 16.5, windGust: 28.2, windDirection: 'SW'} },
  { type: 'rain_wind', name: 'NARSAPUR-COASTAL-WEATHER-BUOY', site: 'Narsapur', vendor: 'Davis Instruments', network: 'LTE', startsOffline: false, outputOn: true, values: {rainfall: 6.8, totalRainfall: 42.1, windSpeed: 34.2, windGust: 52.6, windDirection: 'SE'} },
  { type: 'industrial_machine', name: 'COMPRESSOR-UNIT-01', site: 'Tadepalligudem', vendor: 'Siemens', network: 'WiFi', startsOffline: false, outputOn: true, values: {status: 'Running', rpm: 2950, current: 14.2, vibration: 2.8, temp: 58.4, health: 92, runHours: 4210} },
  { type: 'industrial_machine', name: 'PACKAGING-LINE-CNC-04', site: 'Tadepalligudem', vendor: 'FANUC', network: 'LTE', startsOffline: false, outputOn: true, values: {status: 'Running', rpm: 1800, current: 9.6, vibration: 5.4, temp: 47.1, health: 74, runHours: 9870} },
  { type: 'agri_controller', name: 'GREENHOUSE-AGRI-CONTROLLER-01', site: 'Undi', vendor: 'AgroSense', network: 'WiFi', startsOffline: false, outputOn: true, values: {soilMoisture: 44, soilTemp: 28.1, humidity: 66, lightIntensity: 18500, pump: 'Idle'} },
  { type: 'gps_tracker', name: 'DELIVERY-VAN-GPS-07', site: 'Bhimavaram', vendor: 'Concox', network: 'LTE', startsOffline: false, outputOn: true, values: {speed: 42, fuelLevel: 58, ignition: 'ON', odometer: 48210, location: 'NH16, Bhimavaram'} },
  { type: 'building_gateway', name: 'CIVIC-CENTER-BUILDING-GATEWAY', site: 'Bhimavaram', vendor: 'Honeywell', network: 'WiFi', startsOffline: false, outputOn: true, values: {connectedDevices: 86, temp: 26.5, humidity: 52, energyLoad: 42.6, uptime: 99.4} },
  { type: 'cctv_gateway', name: 'MARKET-JN-CCTV-GATEWAY', site: 'Bhimavaram', vendor: 'Hikvision', network: 'LTE', startsOffline: false, outputOn: true, values: {camerasOnline: 16, storageUsed: 68.4, bandwidth: 24.5, motionEvents: 142, recording: 'Active'} },
  { type: 'fleet_gateway', name: 'MUNICIPAL-FLEET-GATEWAY', site: 'Bhimavaram', vendor: 'Concox', network: 'LTE', startsOffline: false, outputOn: true, values: {vehiclesConnected: 24, avgSpeed: 31.5, activeTrips: 9, alertsToday: 2} },
  { type: 'smart_home', name: 'RESIDENCY-VILLA-12-CONTROLLER', site: 'Bhimavaram', vendor: 'Google Nest', network: 'WiFi', startsOffline: false, outputOn: true, values: {devicesConnected: 18, temp: 24.8, humidity: 55, energyUsage: 6.4, mode: 'Home'} },
  { type: 'fire_alarm_gateway', name: 'IT-PARK-FIRE-ALARM-GATEWAY', site: 'Tadepalligudem', vendor: 'Honeywell', network: 'WiFi', startsOffline: false, outputOn: true, values: {zonesMonitored: 12, activeAlarms: 0, batteryBackup: 96, status: 'Normal'} },
  { type: 'smoke_detector', name: 'WAREHOUSE-SMOKE-DETECTOR-03', site: 'Palakollu', vendor: 'Honeywell', network: 'LTE', startsOffline: false, outputOn: true, values: {smokeLevel: 4, temp: 29.6, battery: 82, status: 'Clear'} },
  { type: 'irrigation_controller', name: 'ORCHARD-IRRIGATION-CONTROLLER', site: 'Undi', vendor: 'AgroSense', network: 'LTE', startsOffline: false, outputOn: true, values: {activeZone: 'Zone 2', flowRate: 38.4, soilMoisture: 41, waterUsedToday: 2140, schedule: 'Active'} },
  { type: 'machine_monitor_unit', name: 'PLANT-FLOOR-MACHINE-MONITOR', site: 'Tadepalligudem', vendor: 'Siemens', network: 'WiFi', startsOffline: false, outputOn: true, values: {machinesMonitored: 8, avgVibration: 3.2, faultsToday: 1, avgHealth: 81} },
  { type: 'water_flow_meter', name: 'MAIN-PIPELINE-FLOW-METER-02', site: 'Bhimavaram', vendor: 'Itron', network: 'LTE', startsOffline: false, outputOn: true, values: {flowRate: 126.4, totalVolume: 48250, pressure: 3.2, temp: 26.1} },
  { type: 'generator_monitor', name: 'HOSPITAL-BACKUP-GENERATOR-01', site: 'Bhimavaram', vendor: 'Cummins', network: 'WiFi', startsOffline: false, outputOn: true, values: {status: 'Standby', fuelLevel: 72, voltage: 415, load: 0, runHours: 312, temp: 34} },
  { type: 'crop_env', name: 'GREENHOUSE-CROP-MONITOR-02', site: 'Undi', vendor: 'AgroSense', network: 'WiFi', startsOffline: false, outputOn: true, values: {temp: 31.4, humidity: 64, soilMoisture: 48, co2: 520, lightIntensity: 22400} },
  { type: 'livestock_env', name: 'POULTRY-FARM-LIVESTOCK-MONITOR', site: 'Palakollu', vendor: 'AgroSense', network: 'LTE', startsOffline: false, outputOn: true, values: {temp: 29.8, humidity: 58, ammonia: 14.2, co2: 480, waterLevel: 76} },
  { type: 'cold_storage', name: 'SEAFOOD-COLD-STORAGE-01', site: 'Bhimavaram', vendor: 'Blue Star', network: 'WiFi', startsOffline: false, outputOn: true, values: {temp: 3.2, humidity: 85, door: 'Closed', compressor: 'Running'} },
  { type: 'datacenter_env', name: 'KGP-DATACENTER-RACK-MONITOR', site: 'Bhimavaram', vendor: 'APC', network: 'WiFi', startsOffline: false, outputOn: true, values: {temp: 22.6, humidity: 45, airflow: 850, powerLoad: 18.4} },
  { type: 'radiation_monitor', name: 'HOSPITAL-RADIOLOGY-RAD-MONITOR', site: 'Bhimavaram', vendor: 'Mirion', network: 'LTE', startsOffline: false, outputOn: true, values: {radiationLevel: 0.18, doseRate: 2.4, battery: 88, status: 'Normal'} },
  { type: 'flood_sensor', name: 'GODAVARI-EMBANKMENT-FLOOD-SENSOR', site: 'Narsapur', vendor: 'HydroLab', network: 'LTE', startsOffline: false, outputOn: true, values: {waterLevel: 62, floodRisk: 'Low', battery: 79, temp: 26.4} },
  { type: 'water_leak', name: 'SERVER-ROOM-WATER-LEAK-SENSOR', site: 'Bhimavaram', vendor: 'Honeywell', network: 'WiFi', startsOffline: false, outputOn: true, values: {leakStatus: 'Dry', moisture: 8, battery: 91, temp: 23.1} },
  { type: 'industrial_safety', name: 'CHEMICAL-PLANT-SAFETY-MONITOR', site: 'Tadepalligudem', vendor: 'SafeAir', network: 'LTE', startsOffline: false, outputOn: true, values: {gasLevel: 56, noiseLevel: 78, temp: 32.5, status: 'Safe'} },
  { type: 'asset_tracker', name: 'EXCAVATOR-ASSET-TRACKER-05', site: 'Tadepalligudem', vendor: 'Concox', network: 'LTE', startsOffline: false, outputOn: true, values: {location: 'Construction Site B', batteryLevel: 64, movement: 'Stationary', utilizationHours: 1240} },
  { type: 'anpr_camera', name: 'RTC-JN-ANPR-CAMERA-01', site: 'Bhimavaram', vendor: 'Hikvision', network: 'LTE', startsOffline: false, outputOn: true, values: {vehiclesDetected: 1240, storage: 54.2, bandwidth: 18.4, uptime: 99.2} },
  { type: 'redlight_camera', name: 'COLLEGE-JN-REDLIGHT-CAMERA', site: 'Tadepalligudem', vendor: 'Hikvision', network: 'LTE', startsOffline: false, outputOn: true, values: {violationsToday: 6, storage: 48.5, bandwidth: 15.2, temp: 38.4} },
  { type: 'speed_camera', name: 'NH16-SPEED-CAMERA-03', site: 'Palakollu', vendor: 'FLIR', network: 'LTE', startsOffline: false, outputOn: true, values: {speedingViolations: 14, avgSpeed: 58.4, storage: 61, bandwidth: 12.6} },
  { type: 'pa_system', name: 'MARKET-JN-PA-SYSTEM', site: 'Bhimavaram', vendor: 'Ahuja', network: 'WiFi', startsOffline: false, outputOn: true, values: {volume: 72, status: 'Idle', battery: 88, speakers: 6} },
  { type: 'scada_gateway', name: 'WATER-TREATMENT-SCADA-GATEWAY', site: 'Bhimavaram', vendor: 'Siemens', network: 'WiFi', startsOffline: false, outputOn: true, values: {connectedPlcs: 12, dataPoints: 864, uptime: 99.6, bandwidth: 22.4} },
  { type: 'smart_toilet', name: 'BUSSTAND-SMART-TOILET-01', site: 'Bhimavaram', vendor: 'Kohler', network: 'LTE', startsOffline: false, outputOn: true, values: {waterUsage: 186, occupancy: 'Vacant', hygienicStatus: 'Clean', battery: 71} },
  { type: 'public_wifi', name: 'RTC-COMPLEX-PUBLIC-WIFI-AP', site: 'Bhimavaram', vendor: 'Cisco', network: 'WiFi', startsOffline: false, outputOn: true, values: {connectedUsers: 42, bandwidth: 68.4, signalStrength: -52, uptime: 99.8} },
  { type: 'digital_display', name: 'CIVIC-CENTER-DIGITAL-DISPLAY', site: 'Bhimavaram', vendor: 'Samsung', network: 'WiFi', startsOffline: false, outputOn: true, values: {brightness: 75, status: 'Playing', uptimeMs: 412, temp: 36.2} },
  { type: 'dist_transformer', name: 'GUNUPUDI-DIST-TRANSFORMER-01', site: 'Bhimavaram', vendor: 'BHEL', network: 'LTE', startsOffline: false, outputOn: true, values: {load: 64, temp: 58.4, voltage: 411, current: 82} },
  { type: 'transformer_temp', name: 'PALAKOLLU-TRANSFORMER-TEMP-SENSOR', site: 'Palakollu', vendor: 'ABB', network: 'LTE', startsOffline: false, outputOn: true, values: {temp: 62.1, coolingStatus: 'Normal', humidity: 48, battery: 84} },
  { type: 'power_quality', name: 'INDUSTRIAL-FEEDER-POWER-QUALITY-METER', site: 'Tadepalligudem', vendor: 'Schneider', network: 'WiFi', startsOffline: false, outputOn: true, values: {thd: 3.2, voltage: 414, frequency: 50.02, powerFactor: 0.94} },
  { type: 'wind_turbine', name: 'COASTAL-WIND-TURBINE-01', site: 'Narsapur', vendor: 'Suzlon', network: 'LTE', startsOffline: false, outputOn: true, values: {power: 840, windSpeed: 9.4, rpm: 16, bladeAngle: 12.5} },
  { type: 'chlorine_sensor', name: 'WTP-CHLORINE-SENSOR-01', site: 'Bhimavaram', vendor: 'Hach', network: 'WiFi', startsOffline: false, outputOn: true, values: {chlorineLevel: 0.82, ph: 7.1, temp: 27.4, battery: 76} },
  { type: 'pipeline_monitor', name: 'MAIN-WATER-PIPELINE-GATEWAY', site: 'Bhimavaram', vendor: 'Itron', network: 'LTE', startsOffline: false, outputOn: true, values: {pressure: 4.2, flowRate: 68.4, temp: 26.8, leakDetected: 'None'} },
  { type: 'reservoir_monitor', name: 'UNDI-RESERVOIR-MONITOR', site: 'Undi', vendor: 'HydroLab', network: 'LTE', startsOffline: false, outputOn: true, values: {waterLevel: 6.4, volume: 2.8, turbidity: 3.2, temp: 27.1} },
  { type: 'canal_level', name: 'GODAVARI-CANAL-LEVEL-MONITOR', site: 'Narsapur', vendor: 'HydroLab', network: 'LTE', startsOffline: false, outputOn: true, values: {waterLevel: 84, flowRate: 22.4, gatePosition: 60, temp: 26.9} },
  { type: 'groundwater_sensor', name: 'PADDY-FIELD-GROUNDWATER-SENSOR', site: 'Undi', vendor: 'AgroSense', network: 'LTE', startsOffline: false, outputOn: true, values: {waterLevel: 12.4, ph: 6.9, conductivity: 640, temp: 25.8} },
  { type: 'passenger_counter', name: 'RTC-BUS-PASSENGER-COUNTER-01', site: 'Bhimavaram', vendor: 'IRIS', network: 'LTE', startsOffline: false, outputOn: true, values: {totalPassengers: 842, peakTime: '9:00 AM', avgInterval: 4.2, temp: 29.6} },
  { type: 'road_weather', name: 'NH16-ROAD-WEATHER-SENSOR', site: 'Tadepalligudem', vendor: 'Vaisala', network: 'LTE', startsOffline: false, outputOn: true, values: {temp: 31.2, humidity: 58, windSpeed: 14.2, iceWarning: 'None'} },
  { type: 'waste_avl', name: 'GARBAGE-TRUCK-AVL-06', site: 'Bhimavaram', vendor: 'Concox', network: 'LTE', startsOffline: false, outputOn: true, values: {location: 'Gunupudi Road', capacity: 64, speed: 28, route: 'Route 4'} },
  { type: 'waste_station', name: 'BHIMAVARAM-WASTE-TRANSFER-STATION', site: 'Bhimavaram', vendor: 'IL&FS', network: 'WiFi', startsOffline: false, outputOn: true, values: {inboundVolume: 38.4, sortingRate: 72, temp: 33.6, operational: 'Running'} },
  { type: 'smart_compost', name: 'MUNICIPAL-COMPOST-YARD-MONITOR', site: 'Tadepalligudem', vendor: 'AgroSense', network: 'LTE', startsOffline: false, outputOn: true, values: {temp: 52.4, moisture: 58, co2: 820, maturity: 64} },
  { type: 'video_doorphone', name: 'RESIDENCY-GATE-VIDEO-DOORPHONE', site: 'Bhimavaram', vendor: 'Hikvision', network: 'WiFi', startsOffline: false, outputOn: true, values: {batteryLevel: 82, signal: -48, temp: 29.1, status: 'Idle'} },
  { type: 'visitor_management', name: 'IT-PARK-VISITOR-MANAGEMENT', site: 'Tadepalligudem', vendor: 'Honeywell', network: 'WiFi', startsOffline: false, outputOn: true, values: {visitorsToday: 38, currentInside: 12, avgStay: 46, battery: 91} },
  { type: 'health_atm', name: 'CIVIC-HOSPITAL-HEALTH-ATM', site: 'Bhimavaram', vendor: 'Wellness', network: 'WiFi', startsOffline: false, outputOn: true, values: {testsCompletedToday: 24, revenue: 2400, uptime: 99.1, consumables: 'OK'} },
  { type: 'attendance_device', name: 'MUNICIPAL-OFFICE-ATTENDANCE-DEVICE', site: 'Bhimavaram', vendor: 'ESSL', network: 'WiFi', startsOffline: false, outputOn: true, values: {presentToday: 86, absentToday: 6, avgAttendance: 93, battery: 78} },
  { type: 'satellite_iot', name: 'REMOTE-FIELD-SATELLITE-GATEWAY', site: 'Undi', vendor: 'Iridium', network: 'LTE', startsOffline: false, outputOn: true, values: {messagesQueued: 2, satSignal: -108, bandwidth: 2.4, uptime: 98.4} },
];

export const sampleDeviceId = (slug: string) => `dev_${createHash('sha1').update(slug).digest('hex').slice(0, 10)}`;

export const SAMPLE_DEVICES = SAMPLE_RAW.map((d) => {
  const slug = slugFromName(d.name);
  return {
    id: sampleDeviceId(slug), slug, name: d.name, typeKey: d.type, siteId: `site_${d.site.toLowerCase()}`,
    network: d.network, vendor: d.vendor,
    // Scattered within about 1.5 km of the town centre, the same place every time.
    ...(SAMPLE_SITE_POSITIONS[d.site] ? {
      lat: Math.round((SAMPLE_SITE_POSITIONS[d.site]!.lat + (hash01(`${slug}#lat`) - 0.5) * 0.028) * 1e5) / 1e5,
      lng: Math.round((SAMPLE_SITE_POSITIONS[d.site]!.lng + (hash01(`${slug}#lng`) - 0.5) * 0.028) * 1e5) / 1e5,
    } : {}),
  };
});

// ---------------------------------------------------------------- simulated energy (development only)
//
// Meter readings of the simulated metered devices follow a fixed curve over time, so the simulator
// and the history backfill agree, and restarting the simulator never makes a meter go backwards.
// Two problems are planted on purpose, so billing's review steps can be seen locally:
// the Tadepalligudem smart meter is "replaced" (reset to 0) on 12 Nov 2026, and the Palakollu
// street light sends nothing from 28 to 30 Nov 2026 (the backfill leaves those days empty).

const IST = 330 * 60_000;
/** Simulated meters start counting here (00:00 IST, 1 Sep 2026). */
export const SIM_ENERGY_EPOCH = Date.parse('2026-08-31T18:30:00Z');
export const SIM_PLANTED = {
  resetSlug: 'tadepalligudem-smart-meter', resetAt: Date.parse('2026-11-12T05:00:00Z'),
  gapSlug: 'palakollu-street-light', gapDays: ['2026-11-28', '2026-11-29', '2026-11-30'],
};

/** Deterministic number in [0, 1) from a string. */
export function hash01(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return ((h >>> 0) % 1_000_000) / 1_000_000;
}

const dayKey = (istMs: number) => new Date(istMs).toISOString().slice(0, 10);

/** kW drawn at an IST hour of the day (0–24, fractional) by a consumption meter. */
function consumptionKw(typeKey: string, slug: string, hour: number, day: string): number {
  const scale = 0.85 + hash01(`${slug}|${day}`) * 0.3;
  if (typeKey === 'street_light') {
    const kw = 0.12 + hash01(slug) * 0.3;
    return hour >= 18 || hour < 6 ? kw * scale : 0;
  }
  const evening = hour >= 18 && hour < 22 ? 1.6 : 0;
  const day_ = hour >= 9 && hour < 18 ? 0.9 : 0;
  return (0.5 + day_ + evening) * (0.8 + hash01(slug) * 0.4) * scale;
}

/** kWh used from 00:00 IST to `hour` on one day, integrated in 15-minute steps. */
function dayCumulative(typeKey: string, slug: string, day: string, hour: number): number {
  let kwh = 0;
  for (let h = 0; h < hour; h += 0.25) kwh += consumptionKw(typeKey, slug, h + 0.125, day) * Math.min(0.25, hour - h);
  return kwh;
}

const cumCache = new Map<string, number>();
/** kWh used since the epoch. */
function consumptionSinceEpoch(typeKey: string, slug: string, at: number): number {
  const istAt = at + IST;
  const dayStart = Math.floor(istAt / 86400_000) * 86400_000;
  const key = `${slug}|${dayStart}`;
  let full = cumCache.get(key);
  if (full === undefined) {
    full = 0;
    for (let d = SIM_ENERGY_EPOCH + IST; d < dayStart; d += 86400_000) full += dayCumulative(typeKey, slug, dayKey(d), 24);
    cumCache.set(key, full);
  }
  return full + dayCumulative(typeKey, slug, dayKey(dayStart), (istAt - dayStart) / 3600_000);
}

/** EV sessions of one day: [startHour, endHour] pairs, 2 to 4 a day. */
function evSessions(slug: string, day: string): [number, number][] {
  const starts = [7, 10, 13, 16, 19];
  const n = 2 + Math.floor(hash01(`${slug}|n|${day}`) * 3);
  return starts.filter((_, i) => hash01(`${slug}|s${i}|${day}`) < n / 5).map((s, i) => [s, s + 1 + hash01(`${slug}|d${i}|${day}`) * 2] as [number, number]);
}

/**
 * The simulated reading of a metered device at a time: `energy` (lifetime register), `sessionEnergy`
 * (EV, falls to 0 after each session) or `generated` (solar, today's total). Undefined for anything else.
 */
let rawBySlug: Map<string, SampleDevice> | undefined;

export function simulatedEnergy(slug: string, metric: string, at: number): number | undefined {
  // Called millions of times when writing simulated history, so look the device up once.
  rawBySlug ??= new Map(SAMPLE_RAW.map((r) => [slugFromName(r.name), r]));
  const raw = rawBySlug.get(slug);
  if (!raw || at < SIM_ENERGY_EPOCH) return undefined;
  const istAt = at + IST;
  const day = dayKey(istAt);
  const hour = (istAt % 86400_000) / 3600_000;
  if (metric === 'energy' && (raw.type === 'street_light' || raw.type === 'smart_meter')) {
    const base = Number(raw.values.energy) || 0;
    const used = consumptionSinceEpoch(raw.type, slug, at);
    if (slug === SIM_PLANTED.resetSlug && at >= SIM_PLANTED.resetAt) {
      return Math.round((used - consumptionSinceEpoch(raw.type, slug, SIM_PLANTED.resetAt)) * 100) / 100;
    }
    return Math.round((base + used) * 100) / 100;
  }
  if (metric === 'sessionEnergy' && raw.type === 'ev_charger') {
    const kw = Number(raw.values.power) || 3.7;
    const s = evSessions(slug, day).find(([a, b]) => hour >= a && hour < b);
    return s ? Math.round((hour - s[0]) * kw * 10) / 10 : 0;
  }
  if (metric === 'generated' && raw.type === 'solar') {
    const peak = ((Number(raw.values.power) || 3000) / 1000) * (0.55 + hash01(`${slug}|sky|${day}`) * 0.45);
    if (hour < 6) return 0;
    const h = Math.min(hour, 18);
    return Math.round(((peak * 12) / Math.PI) * (1 - Math.cos((Math.PI * (h - 6)) / 12)) * 10) / 10;
  }
  return undefined;
}

/** What a simulated device says about itself (firmware, SIM, signal). Development and demo only. */
export function simulatedInfo(slug: string, network: 'WiFi' | 'LTE', now = Date.now(), updatedTo?: string): { fw: string; rssi: number; sim?: string } {
  const h = hash01(`${slug}#info`);
  const wobble = Math.round(Math.sin(now / 600_000 + h * 6) * 4);
  return {
    fw: updatedTo ?? (h < 0.7 ? '1.0.0' : '0.9.4'),
    rssi: Math.round(-58 - h * 30) + wobble,
    ...(network === 'LTE' ? { sim: h < 0.5 ? 'Simulated SIM A' : 'Simulated SIM B' } : {}),
  };
}
