/**
 * Device type registry.
 *
 * Metrics, units, labels, decimals, control labels and alert limits are copied from the client's
 * reference HTML (`TYPES`). Display scales (`scale`) are only for drawing instruments; they come from
 * the bounds the HTML simulator used and are not limits. Nothing here is a confirmed client fact
 * beyond what the HTML shows; see OPEN_QUESTIONS.md.
 */

export type MetricKind = 'number' | 'text';

export interface MetricDef {
  key: string;
  label: string;
  unit: string;
  kind: MetricKind;
  decimals: number;
  /** Drawing range for instruments and charts. Not an alert limit. */
  scale?: [number, number];
}

export interface Limit {
  metric: string;
  low?: number;
  high?: number;
}

export type InstrumentKind = 'level' | 'dial' | 'compass' | 'signal' | 'slots' | 'value';

export type EnergyRole = 'consumption' | 'sessions' | 'generation';

export interface ControlLabels {
  auto: string;
  on: string;
  off: string;
}

export interface DeviceTypeDef {
  key: string;
  label: string;
  icon: string;
  primary: string;
  controllable: boolean;
  controlLabels?: ControlLabels;
  /** Default limit from the reference HTML. Becomes an editable alert rule in Phase 3. */
  limit?: Limit;
  instrument: InstrumentKind;
  /** For `level`: whether a high value is the bad direction (dustbin) or a low one (tank). */
  energy?: { metric: string; role: EnergyRole };
  /** Show the stronger warning before control (motors, generators, machines, signals, meters, EV). */
  strongWarning?: boolean;
  /** Fire, smoke, gas: shown with the "not a certified alarm system" notice. */
  lifeSafety?: boolean;
  metrics: MetricDef[];
}

const n = (key: string, label: string, unit: string, decimals = 0, scale?: [number, number]): MetricDef => ({
  key, label, unit, kind: 'number', decimals, ...(scale ? { scale } : {}),
});
const t = (key: string, label: string): MetricDef => ({ key, label, unit: '', kind: 'text', decimals: 0 });

const list: DeviceTypeDef[] = [
  {
    key: 'street_light', label: 'Street Light', icon: 'bulb', primary: 'load', controllable: true,
    controlLabels: { auto: 'Auto Mode', on: 'Manual ON', off: 'Manual OFF' }, instrument: 'value',
    energy: { metric: 'energy', role: 'consumption' },
    metrics: [n('voltage', 'Voltage', 'V', 0, [0, 260]), n('current', 'Current', 'A', 1, [0, 20]), n('load', 'Power Load', 'W', 0, [0, 2000]),
      n('energy', 'Energy', 'kWh', 2), n('pf', 'Power Factor', '', 2, [0, 1]), n('temp', 'Temperature', '°C', 1, [0, 60])],
  },
  {
    key: 'smart_meter', label: 'Smart Meter', icon: 'meter', primary: 'load', controllable: true, strongWarning: true,
    controlLabels: { auto: 'Auto Mode', on: 'Supply ON', off: 'Supply OFF' }, instrument: 'value',
    energy: { metric: 'energy', role: 'consumption' },
    metrics: [n('voltage', 'Voltage', 'V', 0, [0, 260]), n('current', 'Current', 'A', 1, [0, 20]), n('load', 'Load', 'W', 0, [0, 2000]),
      n('energy', 'Energy', 'kWh', 2), n('pf', 'Power Factor', '', 2, [0, 1]), n('freq', 'Frequency', 'Hz', 1, [49, 51])],
  },
  {
    key: 'tank', label: 'Tank Level Indicator', icon: 'tank', primary: 'level', controllable: false,
    limit: { metric: 'level', low: 20 }, instrument: 'level',
    metrics: [n('level', 'Water Level', '%', 0, [0, 100]), n('volume', 'Volume', 'L'), n('temp', 'Temperature', '°C', 1, [0, 50]), t('pump', 'Pump Status')],
  },
  {
    key: 'motor', label: 'Motor Controller', icon: 'cog', primary: 'rpm', controllable: true, strongWarning: true,
    controlLabels: { auto: 'Auto Mode', on: 'Force Run', off: 'Force Stop' },
    limit: { metric: 'vibration', high: 4 }, instrument: 'dial',
    metrics: [n('voltage', 'Voltage', 'V', 0, [0, 460]), n('current', 'Current', 'A', 1, [0, 15]), n('rpm', 'Speed', 'RPM', 0, [0, 1800]),
      n('vibration', 'Vibration', 'mm/s', 1, [0, 8]), n('temp', 'Winding Temp', '°C', 0, [0, 100]), n('runHours', 'Run Hours', 'h')],
  },
  {
    key: 'traffic', label: 'Traffic Signal Monitor', icon: 'traffic', primary: 'vehicles', controllable: true, strongWarning: true,
    controlLabels: { auto: 'Auto Timing', on: 'Manual Override', off: 'Flashing Mode' },
    limit: { metric: 'health', low: 80 }, instrument: 'signal',
    metrics: [t('phase', 'Current Phase'), n('cycle', 'Cycle Time', 's'), n('vehicles', 'Vehicle Count', '/hr', 0, [0, 300]), n('health', 'Signal Health', '%', 0, [0, 100])],
  },
  {
    key: 'parking', label: 'Smart Parking System', icon: 'parking', primary: 'occupancy', controllable: false,
    limit: { metric: 'occupancy', high: 90 }, instrument: 'slots',
    metrics: [n('total', 'Total Slots', ''), n('occupied', 'Occupied', ''), n('available', 'Available', ''), n('occupancy', 'Occupancy', '%', 1, [0, 100]),
      n('entries', 'Entries Today', ''), n('exits', 'Exits Today', ''), n('avgDuration', 'Avg. Stay', 'min'), n('revenue', 'Revenue Today', '₹')],
  },
  {
    key: 'water_quality', label: 'Water Quality Tester', icon: 'droplet', primary: 'ph', controllable: false,
    limit: { metric: 'ph', low: 6.5, high: 8.5 }, instrument: 'value',
    metrics: [n('ph', 'pH Level', '', 1, [0, 14]), n('tds', 'TDS', 'ppm', 0, [0, 800]), n('turbidity', 'Turbidity', 'NTU', 1, [0, 10]), n('temp', 'Temperature', '°C', 1, [0, 50])],
  },
  {
    key: 'air_quality', label: 'Air Quality Tester', icon: 'lungs', primary: 'aqi', controllable: false,
    limit: { metric: 'aqi', high: 150 }, instrument: 'value',
    metrics: [n('aqi', 'AQI', '', 0, [0, 400]), n('pm25', 'PM2.5', 'µg/m³'), n('pm10', 'PM10', 'µg/m³'), n('co2', 'CO₂', 'ppm'),
      n('co', 'CO', 'ppm', 1), n('no2', 'NO₂', 'ppb'), n('so2', 'SO₂', 'ppb'), n('o3', 'Ozone (O₃)', 'ppb'),
      n('temp', 'Temperature', '°C', 1), n('humidity', 'Humidity', '%')],
  },
  {
    key: 'dustbin', label: 'Smart Dustbin', icon: 'trash', primary: 'fill', controllable: false,
    limit: { metric: 'fill', high: 85 }, instrument: 'level',
    metrics: [n('fill', 'Fill Level', '%', 0, [0, 100]), n('weight', 'Weight', 'kg', 0), t('lid', 'Lid Status'), n('battery', 'Sensor Battery', '%', 0, [0, 100])],
  },
  {
    key: 'solar', label: 'Smart Solar Analyzer', icon: 'sun', primary: 'power', controllable: true,
    controlLabels: { auto: 'Auto Mode', on: 'Inverter ON', off: 'Inverter OFF' }, instrument: 'value',
    energy: { metric: 'generated', role: 'generation' },
    metrics: [n('panelVoltage', 'Panel Voltage', 'V'), n('panelCurrent', 'Panel Current', 'A', 1), n('power', 'Output Power', 'W', 0, [0, 6000]),
      n('generated', 'Generated Today', 'kWh', 1), n('battery', 'Battery', '%', 0, [0, 100])],
  },
  {
    key: 'soil_moisture', label: 'Smart Soil Moisture Sensor', icon: 'sprout', primary: 'moisture', controllable: false,
    limit: { metric: 'moisture', low: 25 }, instrument: 'value',
    metrics: [n('moisture', 'Soil Moisture', '%', 0, [0, 100]), n('soilTemp', 'Soil Temp', '°C', 1), n('ec', 'Conductivity (EC)', 'mS/cm', 2), n('battery', 'Battery', '%')],
  },
  {
    key: 'weather_station', label: 'Weather Monitoring Station', icon: 'cloud-sun', primary: 'temp', controllable: false, instrument: 'value',
    metrics: [n('temp', 'Temperature', '°C', 1, [0, 50]), n('humidity', 'Humidity', '%'), n('rainfall', 'Rainfall', 'mm', 1), n('windSpeed', 'Wind Speed', 'km/h', 1), n('pressure', 'Pressure', 'hPa')],
  },
  {
    key: 'gas_leak', label: 'Gas Leak Detector', icon: 'gas', primary: 'gasLevel', controllable: false, lifeSafety: true,
    limit: { metric: 'gasLevel', high: 400 }, instrument: 'value',
    metrics: [n('gasLevel', 'Gas Concentration', 'ppm', 0, [0, 1000]), t('status', 'Status'), n('temp', 'Temperature', '°C', 1), n('battery', 'Battery', '%')],
  },
  {
    key: 'irrigation_valve', label: 'Smart Irrigation Valve', icon: 'valve', primary: 'flowRate', controllable: true,
    controlLabels: { auto: 'Auto Schedule', on: 'Valve OPEN', off: 'Valve CLOSED' }, instrument: 'value',
    metrics: [n('flowRate', 'Flow Rate', 'L/min', 1, [0, 120]), t('valveStatus', 'Valve Status'), n('pressure', 'Line Pressure', 'bar', 1), n('totalFlow', 'Total Flow Today', 'L')],
  },
  {
    key: 'ev_charger', label: 'EV Charging Station', icon: 'ev', primary: 'power', controllable: true, strongWarning: true,
    controlLabels: { auto: 'Auto Mode', on: 'Start Charging', off: 'Stop Charging' }, instrument: 'value',
    energy: { metric: 'sessionEnergy', role: 'sessions' },
    metrics: [n('voltage', 'Voltage', 'V'), n('current', 'Current', 'A', 1), n('power', 'Charging Power', 'kW', 1, [0, 8]),
      n('sessionEnergy', 'Session Energy', 'kWh', 1), t('connector', 'Connector Status')],
  },
  {
    key: 'rain_wind', label: 'Rain & Wind Monitoring Station', icon: 'wind', primary: 'windSpeed', controllable: false,
    limit: { metric: 'windGust', high: 60 }, instrument: 'compass',
    metrics: [n('rainfall', 'Rainfall Intensity', 'mm/hr', 1), n('totalRainfall', 'Total Rainfall Today', 'mm', 1), n('windSpeed', 'Wind Speed', 'km/h', 1, [0, 100]),
      n('windGust', 'Wind Gust', 'km/h', 1, [0, 120]), t('windDirection', 'Wind Direction')],
  },
  {
    key: 'industrial_machine', label: 'Industrial Machine Monitor', icon: 'factory', primary: 'vibration', controllable: true, strongWarning: true,
    controlLabels: { auto: 'Auto Mode', on: 'Force Run', off: 'Force Stop' },
    limit: { metric: 'vibration', high: 7 }, instrument: 'dial',
    metrics: [t('status', 'Machine Status'), n('rpm', 'Speed', 'RPM'), n('current', 'Current Draw', 'A', 1), n('vibration', 'Vibration', 'mm/s', 1, [0, 10]),
      n('temp', 'Machine Temp', '°C', 1), n('health', 'Health Score', '%'), n('runHours', 'Run Hours', 'h')],
  },
  {
    key: 'agri_controller', label: 'Smart Agriculture Controller', icon: 'leaf', primary: 'soilMoisture', controllable: true,
    controlLabels: { auto: 'Auto Mode', on: 'Irrigation ON', off: 'Irrigation OFF' },
    limit: { metric: 'soilMoisture', low: 20 }, instrument: 'value',
    metrics: [n('soilMoisture', 'Soil Moisture', '%', 0, [0, 100]), n('soilTemp', 'Soil Temp', '°C', 1), n('humidity', 'Humidity', '%'), n('lightIntensity', 'Light Intensity', 'lux'), t('pump', 'Pump Status')],
  },
  {
    key: 'gps_tracker', label: 'GPS Vehicle Tracker', icon: 'navigation', primary: 'speed', controllable: true,
    controlLabels: { auto: 'Auto Mode', on: 'Engine Enabled', off: 'Engine Immobilized' }, instrument: 'value',
    metrics: [n('speed', 'Speed', 'km/h', 0, [0, 100]), n('fuelLevel', 'Fuel Level', '%'), t('ignition', 'Ignition'), n('odometer', 'Odometer', 'km', 1), t('location', 'Location')],
  },
  {
    key: 'building_gateway', label: 'Smart Building Gateway', icon: 'building', primary: 'connectedDevices', controllable: false, instrument: 'value',
    metrics: [n('connectedDevices', 'Connected Devices', ''), n('temp', 'Avg Temperature', '°C', 1), n('humidity', 'Avg Humidity', '%'), n('energyLoad', 'Energy Load', 'kW', 1), n('uptime', 'Gateway Uptime', '%', 1)],
  },
  {
    key: 'cctv_gateway', label: 'CCTV Gateway', icon: 'camera', primary: 'camerasOnline', controllable: true,
    controlLabels: { auto: 'Auto Mode', on: 'Recording ON', off: 'Recording OFF' }, instrument: 'value',
    metrics: [n('camerasOnline', 'Cameras Online', ''), n('storageUsed', 'Storage Used', '%', 1), n('bandwidth', 'Bandwidth', 'Mbps', 1), n('motionEvents', 'Motion Events Today', ''), t('recording', 'Recording Status')],
  },
  {
    key: 'fleet_gateway', label: 'Fleet Gateway', icon: 'truck', primary: 'vehiclesConnected', controllable: false, instrument: 'value',
    metrics: [n('vehiclesConnected', 'Vehicles Connected', ''), n('avgSpeed', 'Avg Fleet Speed', 'km/h', 1), n('activeTrips', 'Active Trips', ''), n('alertsToday', 'Alerts Today', '')],
  },
  {
    key: 'smart_home', label: 'Smart Home Controller', icon: 'home', primary: 'devicesConnected', controllable: true,
    controlLabels: { auto: 'Auto Mode', on: 'Home Mode', off: 'Away Mode' }, instrument: 'value',
    metrics: [n('devicesConnected', 'Connected Devices', ''), n('temp', 'Temperature', '°C', 1), n('humidity', 'Humidity', '%'), n('energyUsage', 'Energy Usage', 'kWh', 1), t('mode', 'Mode')],
  },
  {
    key: 'fire_alarm_gateway', label: 'Fire Alarm Gateway', icon: 'siren', primary: 'activeAlarms', controllable: false, lifeSafety: true,
    limit: { metric: 'activeAlarms', high: 0 }, instrument: 'value',
    metrics: [n('zonesMonitored', 'Zones Monitored', ''), n('activeAlarms', 'Active Alarms', ''), n('batteryBackup', 'Battery Backup', '%', 1), t('status', 'System Status')],
  },
  {
    key: 'smoke_detector', label: 'Smoke Detector', icon: 'flame', primary: 'smokeLevel', controllable: false, lifeSafety: true,
    limit: { metric: 'smokeLevel', high: 40 }, instrument: 'value',
    metrics: [n('smokeLevel', 'Smoke Level', '%', 0, [0, 100]), n('temp', 'Temperature', '°C', 1), n('battery', 'Battery', '%'), t('status', 'Status')],
  },
  {
    key: 'irrigation_controller', label: 'Smart Irrigation Controller', icon: 'droplets', primary: 'flowRate', controllable: true,
    controlLabels: { auto: 'Auto Schedule', on: 'Manual Irrigation ON', off: 'Manual Irrigation OFF' }, instrument: 'value',
    metrics: [t('activeZone', 'Active Zone'), n('flowRate', 'Flow Rate', 'L/min', 1, [0, 150]), n('soilMoisture', 'Soil Moisture', '%'), n('waterUsedToday', 'Water Used Today', 'L'), t('schedule', 'Schedule Status')],
  },
  {
    key: 'machine_monitor_unit', label: 'Machine Monitoring Unit', icon: 'toolbox', primary: 'avgHealth', controllable: false,
    limit: { metric: 'avgHealth', low: 60 }, instrument: 'value',
    metrics: [n('machinesMonitored', 'Machines Monitored', ''), n('avgVibration', 'Avg Vibration', 'mm/s', 1), n('faultsToday', 'Faults Today', ''), n('avgHealth', 'Avg Machine Health', '%', 0, [0, 100])],
  },
  {
    key: 'water_flow_meter', label: 'Water Flow Meter', icon: 'faucet', primary: 'flowRate', controllable: true,
    controlLabels: { auto: 'Auto Mode', on: 'Supply ON', off: 'Supply OFF' }, instrument: 'value',
    metrics: [n('flowRate', 'Flow Rate', 'L/min', 1, [0, 300]), n('totalVolume', 'Total Volume', 'L'), n('pressure', 'Line Pressure', 'bar', 1), n('temp', 'Water Temp', '°C', 1)],
  },
  {
    key: 'generator_monitor', label: 'Generator Monitor', icon: 'generator', primary: 'load', controllable: true, strongWarning: true,
    controlLabels: { auto: 'Auto Mode', on: 'Start Generator', off: 'Stop Generator' },
    limit: { metric: 'fuelLevel', low: 15 }, instrument: 'dial',
    metrics: [t('status', 'Status'), n('fuelLevel', 'Fuel Level', '%', 0, [0, 100]), n('voltage', 'Output Voltage', 'V'), n('load', 'Load', '%', 0, [0, 100]),
      n('runHours', 'Run Hours', 'h'), n('temp', 'Engine Temp', '°C', 0, [0, 120])],
  },
];

export const DEVICE_TYPES: Readonly<Record<string, DeviceTypeDef>> = Object.freeze(
  Object.fromEntries(list.map((d) => [d.key, d])),
);
export const DEVICE_TYPE_KEYS = list.map((d) => d.key);

export function getType(key: string): DeviceTypeDef | undefined {
  return DEVICE_TYPES[key];
}

export function getMetric(type: DeviceTypeDef, key: string): MetricDef | undefined {
  return type.metrics.find((m) => m.key === key);
}

/** Which way a limit is breached, or null if the value is within it (or not a number). */
export function limitBreach(limit: Limit | undefined, value: unknown): 'low' | 'high' | null {
  if (!limit || typeof value !== 'number' || !Number.isFinite(value)) return null;
  if (limit.low !== undefined && value < limit.low) return 'low';
  if (limit.high !== undefined && value > limit.high) return 'high';
  return null;
}
