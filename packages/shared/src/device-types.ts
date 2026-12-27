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
      n('energy', 'Energy', 'kWh', 2), n('pf', 'Power Factor', '', 2, [0, 1]), n('freq', 'Frequency', 'Hz', 1, [45, 55]),
      n('temp', 'Temperature', '°C', 1, [0, 60]), t('door', 'Door Status')],
  },
  {
    key: 'smart_meter', label: 'Smart Meter', icon: 'meter', primary: 'load', controllable: true, strongWarning: true,
    controlLabels: { auto: 'Auto Mode', on: 'Supply ON', off: 'Supply OFF' }, instrument: 'value',
    energy: { metric: 'energy', role: 'consumption' },
    metrics: [n('voltage', 'Voltage', 'V', 0, [0, 260]), n('current', 'Current', 'A', 1, [0, 20]), n('load', 'Load', 'W', 0, [0, 2000]),
      n('energy', 'Energy', 'kWh', 2), n('pf', 'Power Factor', '', 2, [0, 1]), n('freq', 'Frequency', 'Hz', 1, [49, 51])],
  },
  {
    key: 'tank', label: 'Tank Level Indicator', icon: 'tank', primary: 'level', controllable: true, strongWarning: true,
    controlLabels: { auto: 'Auto Mode', on: 'Motor ON', off: 'Motor OFF' },
    limit: { metric: 'level', low: 20 }, instrument: 'level',
    metrics: [n('level', 'Water Level', '%', 0, [0, 100]), n('volume', 'Volume', 'L'), n('capacity', 'Tank Capacity', 'L'), n('temp', 'Temperature', '°C', 1, [0, 50]), t('pump', 'Pump Status')],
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
      n('entries', 'Entries Today', ''), n('exits', 'Exits Today', ''), n('avgDuration', 'Avg. Stay', 'min'), n('revenue', 'Revenue Today', '₹'), t('peakHours', 'Peak Hours')],
  },
  {
    key: 'water_quality', label: 'Water Quality Tester', icon: 'droplet', primary: 'ph', controllable: false,
    limit: { metric: 'ph', low: 6.5, high: 8.5 }, instrument: 'value',
    metrics: [n('ph', 'pH Level', '', 1, [0, 14]), n('tds', 'TDS', 'ppm', 0, [0, 800]), n('turbidity', 'Turbidity', 'NTU', 1, [0, 10]), n('temp', 'Temperature', '°C', 1, [0, 50]),
      n('dissolvedOxygen', 'Dissolved O₂', 'mg/L', 1, [0, 14]), n('conductivity', 'Conductivity', 'µS/cm', 0, [0, 2000]), t('status', 'Water Status')],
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
    metrics: [n('fill', 'Fill Level', '%', 0, [0, 100]), n('weight', 'Weight', 'kg', 0), t('lid', 'Lid Status'), n('battery', 'Sensor Battery', '%', 0, [0, 100]),
      n('capacity', 'Capacity', 'L'), n('temp', 'Temperature', '°C', 0, [0, 60]), n('humidity', 'Humidity', '%', 0, [0, 100]), n('gasLevel', 'Gas Level', 'ppm', 0, [0, 1000]), t('odorLevel', 'Odor Level')],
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

  // ---------- added from the client's newer prototype (27 December 2026) ----------
  {
    key: 'crop_env', label: 'Crop Environment Monitor', icon: 'device', primary: 'temp', controllable: false, instrument: 'value',
    limit: { metric: 'temp', high: 40 },
    metrics: [n('temp', 'Temperature', '°C', 1, [0, 50]), n('humidity', 'Humidity', '%', 0, [0, 100]), n('soilMoisture', 'Soil Moisture', '%', 0, [0, 100]),
      n('co2', 'CO₂', 'ppm', 0, [300, 2000]), n('lightIntensity', 'Light Intensity', 'lux')],
  },
  {
    key: 'livestock_env', label: 'Livestock Environment Monitor', icon: 'device', primary: 'temp', controllable: false, instrument: 'value',
    limit: { metric: 'ammonia', high: 25 },
    metrics: [n('temp', 'Temperature', '°C', 1, [0, 50]), n('humidity', 'Humidity', '%', 0, [0, 100]), n('ammonia', 'Ammonia (NH₃)', 'ppm', 1, [0, 50]),
      n('co2', 'CO₂', 'ppm', 0, [300, 2000]), n('waterLevel', 'Water Trough Level', '%', 0, [0, 100])],
  },
  {
    key: 'cold_storage', label: 'Cold Storage Monitor', icon: 'device', primary: 'temp', controllable: true, strongWarning: true, instrument: 'value',
    controlLabels: { auto: 'Auto Mode', on: 'Cooling ON', off: 'Cooling OFF' },
    limit: { metric: 'temp', high: 8 },
    metrics: [n('temp', 'Temperature', '°C', 1, [-25, 15]), n('humidity', 'Humidity', '%', 0, [0, 100]), t('door', 'Door Status'),
      t('compressor', 'Compressor')],
  },
  {
    key: 'datacenter_env', label: 'Data Centre Environment Monitor', icon: 'device', primary: 'temp', controllable: true, strongWarning: true, instrument: 'value',
    controlLabels: { auto: 'Auto Mode', on: 'Cooling ON', off: 'Cooling OFF' },
    limit: { metric: 'temp', high: 27 },
    metrics: [n('temp', 'Rack Inlet Temp', '°C', 1, [16, 30]), n('humidity', 'Humidity', '%', 0, [0, 100]), n('airflow', 'Airflow', 'CFM'),
      n('powerLoad', 'Power Load', 'kW', 1)],
  },
  {
    key: 'radiation_monitor', label: 'Radiation Monitoring Interface', icon: 'device', primary: 'radiationLevel', controllable: false, lifeSafety: true, instrument: 'value',
    limit: { metric: 'radiationLevel', high: 1 },
    metrics: [n('radiationLevel', 'Radiation Level', 'µSv/h', 2, [0, 5]), n('doseRate', 'Cumulative Dose', 'mSv', 2), n('battery', 'Battery', '%', 0, [0, 100]),
      t('status', 'Status')],
  },
  {
    key: 'flood_sensor', label: 'Flood Detection Sensor', icon: 'device', primary: 'waterLevel', controllable: false, lifeSafety: true, instrument: 'value',
    limit: { metric: 'waterLevel', high: 100 },
    metrics: [n('waterLevel', 'Water Level', 'cm'), t('floodRisk', 'Flood Risk'), n('battery', 'Battery', '%', 0, [0, 100]),
      n('temp', 'Temperature', '°C', 1, [0, 50])],
  },
  {
    key: 'water_leak', label: 'Water Leakage Sensor', icon: 'device', primary: 'moisture', controllable: false, instrument: 'value',
    limit: { metric: 'moisture', high: 60 },
    metrics: [t('leakStatus', 'Leak Status'), n('moisture', 'Moisture Level', '%', 0, [0, 100]), n('battery', 'Battery', '%', 0, [0, 100]),
      n('temp', 'Temperature', '°C', 1, [0, 50])],
  },
  {
    key: 'industrial_safety', label: 'Industrial Safety Monitor', icon: 'device', primary: 'gasLevel', controllable: false, lifeSafety: true, instrument: 'value',
    limit: { metric: 'gasLevel', high: 300 },
    metrics: [n('gasLevel', 'Gas Concentration', 'ppm', 0, [0, 600]), n('noiseLevel', 'Noise Level', 'dB', 0, [0, 120]), n('temp', 'Temperature', '°C', 1, [0, 50]),
      t('status', 'Safety Status')],
  },
  {
    key: 'asset_tracker', label: 'Equipment Asset Tracker', icon: 'device', primary: 'batteryLevel', controllable: true, instrument: 'value',
    controlLabels: { auto: 'Auto Mode', on: 'Unlocked', off: 'Locked' },
    limit: { metric: 'batteryLevel', low: 15 },
    metrics: [t('location', 'Location'), n('batteryLevel', 'Tracker Battery', '%', 0, [0, 100]), t('movement', 'Movement Status'),
      n('utilizationHours', 'Utilization Hours', 'h')],
  },
  {
    key: 'anpr_camera', label: 'ANPR Camera', icon: 'device', primary: 'vehiclesDetected', controllable: true, instrument: 'value',
    controlLabels: { auto: 'Auto Mode', on: 'Recording ON', off: 'Recording OFF' },
    metrics: [n('vehiclesDetected', 'Vehicles Detected Today', ''), n('storage', 'Storage Used', '%', 1, [0, 100]), n('bandwidth', 'Bandwidth', 'Mbps', 1, [0, 150]),
      n('uptime', 'Uptime', '%', 1, [0, 100])],
  },
  {
    key: 'redlight_camera', label: 'Red-Light Violation Camera', icon: 'device', primary: 'violationsToday', controllable: true, instrument: 'value',
    controlLabels: { auto: 'Auto Mode', on: 'Monitoring ON', off: 'Monitoring OFF' },
    limit: { metric: 'violationsToday', high: 0 },
    metrics: [n('violationsToday', 'Violations Today', ''), n('storage', 'Storage Used', '%', 1, [0, 100]), n('bandwidth', 'Bandwidth', 'Mbps', 1, [0, 150]),
      n('temp', 'Camera Temp', '°C', 1, [0, 50])],
  },
  {
    key: 'speed_camera', label: 'Speed Detection Camera', icon: 'device', primary: 'speedingViolations', controllable: true, instrument: 'value',
    controlLabels: { auto: 'Auto Mode', on: 'Detection ON', off: 'Detection OFF' },
    metrics: [n('speedingViolations', 'Violations Today', ''), n('avgSpeed', 'Avg Speed', 'km/h', 1), n('storage', 'Storage Used', '%', 1, [0, 100]),
      n('bandwidth', 'Bandwidth', 'Mbps', 1, [0, 150])],
  },
  {
    key: 'pa_system', label: 'Public Address System', icon: 'device', primary: 'volume', controllable: true, instrument: 'value',
    controlLabels: { auto: 'Auto Mode', on: 'Broadcast ON', off: 'Silent' },
    metrics: [n('volume', 'Volume', 'dB', 0, [0, 120]), t('status', 'Status'), n('battery', 'Battery Backup', '%', 0, [0, 100]),
      n('speakers', 'Active Speakers', '')],
  },
  {
    key: 'scada_gateway', label: 'SCADA Gateway', icon: 'device', primary: 'connectedPlcs', controllable: false, instrument: 'value',
    metrics: [n('connectedPlcs', 'Connected PLCs', ''), n('dataPoints', 'Data Points', ''), n('uptime', 'Uptime', '%', 1, [0, 100]),
      n('bandwidth', 'Bandwidth', 'Mbps', 1, [0, 150])],
  },
  {
    key: 'smart_toilet', label: 'Smart Toilet Sensor', icon: 'device', primary: 'waterUsage', controllable: true, instrument: 'value',
    controlLabels: { auto: 'Auto Mode', on: 'Manual Flush', off: 'Disabled' },
    metrics: [n('waterUsage', 'Water Usage Today', 'L'), t('occupancy', 'Occupancy'), t('hygienicStatus', 'Hygienic Status'),
      n('battery', 'Battery', '%', 0, [0, 100])],
  },
  {
    key: 'public_wifi', label: 'Public Wi-Fi Access Point', icon: 'device', primary: 'connectedUsers', controllable: true, instrument: 'value',
    controlLabels: { auto: 'Auto Mode', on: 'Broadcast ON', off: 'Broadcast OFF' },
    metrics: [n('connectedUsers', 'Connected Users', '', 0, [0, 150]), n('bandwidth', 'Bandwidth', 'Mbps', 1, [0, 150]), n('signalStrength', 'Signal Strength', 'dBm', 0, [-100, -30]),
      n('uptime', 'Uptime', '%', 1, [0, 100])],
  },
  {
    key: 'digital_display', label: 'Digital Information Display', icon: 'device', primary: 'brightness', controllable: true, instrument: 'value',
    controlLabels: { auto: 'Auto Mode', on: 'Display ON', off: 'Display OFF' },
    metrics: [n('brightness', 'Brightness', '%', 0, [0, 100]), t('status', 'Status'), n('uptimeMs', 'Uptime', 'h'),
      n('temp', 'Internal Temp', '°C', 1, [0, 50])],
  },
  {
    key: 'dist_transformer', label: 'Distribution Transformer Monitor', icon: 'device', primary: 'load', controllable: false, instrument: 'value',
    limit: { metric: 'temp', high: 85 },
    metrics: [n('load', 'Load', '%', 0, [0, 100]), n('temp', 'Oil Temp', '°C', 1, [30, 100]), n('voltage', 'Voltage', 'V', 0, [180, 450]),
      n('current', 'Current', 'A')],
  },
  {
    key: 'transformer_temp', label: 'Transformer Temperature Sensor', icon: 'device', primary: 'temp', controllable: false, instrument: 'value',
    limit: { metric: 'temp', high: 90 },
    metrics: [n('temp', 'Temperature', '°C', 1, [30, 110]), t('coolingStatus', 'Cooling Status'), n('humidity', 'Humidity', '%', 0, [0, 100]),
      n('battery', 'Battery', '%', 0, [0, 100])],
  },
  {
    key: 'power_quality', label: 'Power Quality Meter', icon: 'device', primary: 'thd', controllable: false, instrument: 'value',
    metrics: [n('thd', 'THD', '%', 1, [0, 10]), n('voltage', 'Voltage', 'V', 0, [180, 450]), n('frequency', 'Frequency', 'Hz', 2, [45, 55]),
      n('powerFactor', 'Power Factor', '', 2, [0, 1])],
  },
  {
    key: 'wind_turbine', label: 'Wind Turbine Monitor', icon: 'device', primary: 'power', controllable: true, strongWarning: true, instrument: 'value',
    controlLabels: { auto: 'Auto Mode', on: 'Start Turbine', off: 'Stop Turbine' },
    metrics: [n('power', 'Power Output', 'kW', 1, [0, 1000]), n('windSpeed', 'Wind Speed', 'm/s', 1, [0, 100]), n('rpm', 'Rotor Speed', 'RPM', 0, [0, 3500]),
      n('bladeAngle', 'Blade Angle', '°', 1)],
  },
  {
    key: 'chlorine_sensor', label: 'Chlorine Sensor', icon: 'device', primary: 'chlorineLevel', controllable: false, instrument: 'value',
    limit: { metric: 'chlorineLevel', low: 0.5 },
    metrics: [n('chlorineLevel', 'Chlorine Level', 'ppm', 2, [0, 3]), n('ph', 'pH Level', '', 2, [0, 14]), n('temp', 'Water Temp', '°C', 1, [0, 50]),
      n('battery', 'Battery', '%', 0, [0, 100])],
  },
  {
    key: 'pipeline_monitor', label: 'Pipeline Monitoring Gateway', icon: 'device', primary: 'pressure', controllable: false, instrument: 'value',
    limit: { metric: 'pressure', high: 8 },
    metrics: [n('pressure', 'Pressure', 'bar', 1, [0, 15]), n('flowRate', 'Flow Rate', 'm³/h', 1, [0, 300]), n('temp', 'Temperature', '°C', 1, [0, 50]),
      t('leakDetected', 'Leak Status')],
  },
  {
    key: 'reservoir_monitor', label: 'Reservoir Monitor', icon: 'device', primary: 'waterLevel', controllable: false, instrument: 'value',
    limit: { metric: 'waterLevel', low: 50 },
    metrics: [n('waterLevel', 'Water Level', 'm', 1), n('volume', 'Volume', 'ML', 1), n('turbidity', 'Turbidity', 'NTU', 1, [0, 20]),
      n('temp', 'Water Temp', '°C', 1, [0, 50])],
  },
  {
    key: 'canal_level', label: 'Canal Level Monitor', icon: 'device', primary: 'waterLevel', controllable: false, instrument: 'value',
    limit: { metric: 'waterLevel', high: 200 },
    metrics: [n('waterLevel', 'Water Level', 'cm'), n('flowRate', 'Flow Rate', 'L/s', 1, [0, 300]), n('gatePosition', 'Gate Position', '%', 0, [0, 100]),
      n('temp', 'Water Temp', '°C', 1, [0, 50])],
  },
  {
    key: 'groundwater_sensor', label: 'Groundwater Sensor', icon: 'device', primary: 'waterLevel', controllable: false, instrument: 'value',
    metrics: [n('waterLevel', 'Water Level', 'm', 1), n('ph', 'pH', '', 2, [0, 14]), n('conductivity', 'Conductivity', 'µS/cm', 0, [0, 2000]),
      n('temp', 'Soil Temp', '°C', 1, [0, 50])],
  },
  {
    key: 'passenger_counter', label: 'Passenger Counting Sensor', icon: 'device', primary: 'totalPassengers', controllable: false, instrument: 'value',
    metrics: [n('totalPassengers', 'Total Passengers', ''), t('peakTime', 'Peak Hour'), n('avgInterval', 'Avg Interval', 'min', 1),
      n('temp', 'Ambient Temp', '°C', 1, [0, 50])],
  },
  {
    key: 'road_weather', label: 'Road Weather Sensor', icon: 'device', primary: 'temp', controllable: false, instrument: 'value',
    metrics: [n('temp', 'Temperature', '°C', 1, [-5, 45]), n('humidity', 'Humidity', '%', 0, [0, 100]), n('windSpeed', 'Wind Speed', 'km/h', 1, [0, 100]),
      t('iceWarning', 'Ice Warning')],
  },
  {
    key: 'waste_avl', label: 'Waste Vehicle AVL', icon: 'device', primary: 'capacity', controllable: true, instrument: 'value',
    controlLabels: { auto: 'Auto Route', on: 'Stop Collection', off: 'Continue Route' },
    metrics: [t('location', 'Location'), n('capacity', 'Bin Capacity', '%', 0, [0, 100]), n('speed', 'Speed', 'km/h'),
      t('route', 'Route')],
  },
  {
    key: 'waste_station', label: 'Waste Transfer Station Monitor', icon: 'device', primary: 'inboundVolume', controllable: false, instrument: 'value',
    metrics: [n('inboundVolume', 'Inbound Volume', 't', 1), n('sortingRate', 'Sorting Rate', '%', 0, [0, 100]), n('temp', 'Ambient Temp', '°C', 1, [0, 50]),
      t('operational', 'Status')],
  },
  {
    key: 'smart_compost', label: 'Smart Compost Monitor', icon: 'device', primary: 'temp', controllable: true, instrument: 'value',
    controlLabels: { auto: 'Auto Mode', on: 'Aeration ON', off: 'Aeration OFF' },
    metrics: [n('temp', 'Temperature', '°C', 1, [0, 80]), n('moisture', 'Moisture', '%', 0, [0, 100]), n('co2', 'CO₂ Release', 'ppm', 0, [300, 2000]),
      n('maturity', 'Maturity Level', '%', 0, [0, 100])],
  },
  {
    key: 'video_doorphone', label: 'Video Doorphone', icon: 'device', primary: 'batteryLevel', controllable: true, instrument: 'value',
    controlLabels: { auto: 'Auto Mode', on: 'Unlock Door', off: 'Lock Door' },
    metrics: [n('batteryLevel', 'Battery', '%', 0, [0, 100]), n('signal', 'Signal Strength', 'dBm'), n('temp', 'Device Temp', '°C', 1, [0, 50]),
      t('status', 'Status')],
  },
  {
    key: 'visitor_management', label: 'Visitor Management Device', icon: 'device', primary: 'visitorsToday', controllable: true, instrument: 'value',
    controlLabels: { auto: 'Manual Entry', on: 'Check In', off: 'Check Out' },
    metrics: [n('visitorsToday', 'Visitors Today', ''), n('currentInside', 'Currently Inside', ''), n('avgStay', 'Avg Stay Time', 'min'),
      n('battery', 'Battery', '%', 0, [0, 100])],
  },
  {
    key: 'health_atm', label: 'Health ATM', icon: 'device', primary: 'testsCompletedToday', controllable: false, instrument: 'value',
    metrics: [n('testsCompletedToday', 'Tests Today', ''), n('revenue', 'Revenue', '₹'), n('uptime', 'Uptime', '%', 1, [0, 100]),
      t('consumables', 'Consumables Status')],
  },
  {
    key: 'attendance_device', label: 'Attendance Device', icon: 'device', primary: 'presentToday', controllable: false, instrument: 'value',
    metrics: [n('presentToday', 'Present', ''), n('absentToday', 'Absent', ''), n('avgAttendance', 'Monthly Avg', '%', 0, [0, 100]),
      n('battery', 'Battery', '%', 0, [0, 100])],
  },
  {
    key: 'satellite_iot', label: 'Satellite IoT Gateway', icon: 'device', primary: 'messagesQueued', controllable: false, instrument: 'value',
    metrics: [n('messagesQueued', 'Queued Messages', ''), n('satSignal', 'Sat Signal', 'dBm', 0, [-140, -70]), n('bandwidth', 'Bandwidth', 'kbps', 1, [0, 150]),
      n('uptime', 'Uptime', '%', 1, [0, 100])],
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
