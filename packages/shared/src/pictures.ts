/**
 * The small pictures of the client's prototype: one for each device type and one for each reading. They only help
 * the eye. The name is always written beside them, and the state never depends on them.
 */
export const TYPE_PICTURE: Readonly<Record<string, string>> = {
  street_light: '💡', smart_meter: '🔢', tank: '🛢️', motor: '⚙️', traffic: '🚦', parking: '🅿️',
  water_quality: '💧', air_quality: '🌫️', dustbin: '🗑️', solar: '☀️', soil_moisture: '🌱', weather_station: '⛅',
  gas_leak: '🧯', irrigation_valve: '🚿', ev_charger: '🔌', rain_wind: '🌬️', industrial_machine: '🏭', agri_controller: '🌾',
  gps_tracker: '🛰️', building_gateway: '🏢', cctv_gateway: '📹', fleet_gateway: '🚚', smart_home: '🏠', fire_alarm_gateway: '🚨',
  smoke_detector: '🔥', irrigation_controller: '💦', machine_monitor_unit: '🧰', water_flow_meter: '🚰', generator_monitor: '🔋', crop_env: '🌿',
  livestock_env: '🐄', cold_storage: '🧊', datacenter_env: '🖥️', radiation_monitor: '☢️', flood_sensor: '🌊', water_leak: '💧',
  industrial_safety: '🦺', asset_tracker: '📦', anpr_camera: '📷', redlight_camera: '🚨', speed_camera: '💨', pa_system: '📢',
  scada_gateway: '🖥️', smart_toilet: '🚽', public_wifi: '📡', digital_display: '📺', dist_transformer: '⚡', transformer_temp: '🌡️',
  power_quality: '📈', wind_turbine: '💨', chlorine_sensor: '🧪', pipeline_monitor: '🛢️', reservoir_monitor: '🏞️', canal_level: '🌊',
  groundwater_sensor: '⛰️', passenger_counter: '👥', road_weather: '🛣️', waste_avl: '🚛', waste_station: '♻️', smart_compost: '🌱',
  video_doorphone: '📞', visitor_management: '🔐', health_atm: '⚕️', attendance_device: '✏️', satellite_iot: '🛰️',
};

const READING: Readonly<Record<string, string>> = {
  voltage: '🔌', freq: '〰️', current: '⚡', energy: '🔋', pf: '✖️', load: '📊', temp: '🌡️', door: '🚪',
  level: '🌊', volume: '🪣', capacity: '🛢️', pump: '🔧', rpm: '🌀', vibration: '📈', runHours: '⏱️', phase: '🚦',
  cycle: '⏲️', vehicles: '🚗', health: '❤️', total: '🅿️', occupied: '🚙', available: '✅', occupancy: '📊', avgDuration: '⏱️',
  peakHours: '📈', ph: '💧', tds: '🧪', turbidity: '🌫️', dissolvedOxygen: '💧', conductivity: '🔌', status: '🛡️', aqi: '🌫️',
  pm25: '🟤', pm10: '⬛', co2: '💨', co: '☁️', no2: '🟠', so2: '🟡', o3: '🔵', humidity: '💦',
  fill: '🗑️', gasLevel: '🧯', odorLevel: '👃', panelVoltage: '🔌', panelCurrent: '⚡', power: '☀️', generated: '🔋', battery: '🔋',
  moisture: '🌱', soilTemp: '🌡️', ec: '🧪', rainfall: '🌧️', windSpeed: '💨', pressure: '📟', flowRate: '💧', valveStatus: '🔧',
  totalFlow: '💧', sessionEnergy: '🔋', connector: '🔌', totalRainfall: '☔', windGust: '💨', windDirection: '🧭', soilMoisture: '🌱', lightIntensity: '☀️',
  speed: '🚗', fuelLevel: '⛽', ignition: '🔑', odometer: '🛣️', location: '📍', connectedDevices: '🏢', energyLoad: '⚡', uptime: '⏱️',
  camerasOnline: '📹', storageUsed: '💾', bandwidth: '📶', motionEvents: '🚶', recording: '⏺️', vehiclesConnected: '🚚', avgSpeed: '🚗', activeTrips: '🗺️',
  alertsToday: '⚠️', devicesConnected: '🏠', energyUsage: '🔋', mode: '🎛️', zonesMonitored: '🗺️', activeAlarms: '🚨', batteryBackup: '🔋', smokeLevel: '🔥',
  activeZone: '🗺️', waterUsedToday: '🪣', schedule: '⏱️', machinesMonitored: '🧰', avgVibration: '📈', faultsToday: '⚠️', avgHealth: '❤️', totalVolume: '🪣',
  ammonia: '🧪', waterLevel: '🌊', compressor: '🧊', airflow: '💨', powerLoad: '⚡', radiationLevel: '☢️', doseRate: '📟', floodRisk: '⚠️',
  leakStatus: '💧', noiseLevel: '🔊', batteryLevel: '🔋', movement: '🚚', utilizationHours: '⏱️', vehiclesDetected: '🚗', storage: '💾', violationsToday: '🚨',
  speedingViolations: '💨', speakers: '📻', connectedPlcs: '🖥️', dataPoints: '📊', waterUsage: '💧', hygienicStatus: '✨', connectedUsers: '👥', signalStrength: '📡',
  brightness: '💡', uptimeMs: '⏱️', coolingStatus: '❄️', thd: '📈', frequency: '⚡', powerFactor: '📊', bladeAngle: '📐', chlorineLevel: '🧪',
  leakDetected: '⚠️', gatePosition: '🚪', totalPassengers: '👥', peakTime: '🕐', avgInterval: '⏱️', iceWarning: '❄️', route: '🗺️', inboundVolume: '♻️',
  sortingRate: '📊', operational: '⚙️', maturity: '🌿', signal: '📡', visitorsToday: '👤', currentInside: '👥', avgStay: '⏱️', testsCompletedToday: '⚕️',
  revenue: '💰', consumables: '📦', presentToday: '✅', absentToday: '❌', avgAttendance: '📊', messagesQueued: '📨', satSignal: '🛰️', weight: '⚖️',
  lid: '🗑️', entries: '⬅️', exits: '➡️',
};

/** Where one type uses another picture for the same reading. */
const READING_OF: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  street_light: { load: '💡' },
  smart_meter: { load: '📟' },
  water_quality: { ph: '💧', status: '✅' },
  dustbin: { capacity: '🪣', gasLevel: '💨' },
  gas_leak: { status: '🚨' },
  irrigation_valve: { flowRate: '🚿' },
  ev_charger: { power: '🔋' },
  rain_wind: { windSpeed: '🌬️' },
  industrial_machine: { status: '🏭' },
  agri_controller: { soilMoisture: '🌾' },
  building_gateway: { uptime: '📶' },
  smoke_detector: { status: '🛑' },
  irrigation_controller: { flowRate: '💦' },
  water_flow_meter: { flowRate: '🚰' },
  generator_monitor: { status: '🔋' },
  livestock_env: { waterLevel: '🪣' },
  water_leak: { moisture: '💦' },
  industrial_safety: { status: '🦺' },
  pa_system: { volume: '🔊', status: '📢' },
  smart_toilet: { occupancy: '🚶' },
  digital_display: { status: '📺' },
  wind_turbine: { power: '⚡' },
  pipeline_monitor: { pressure: '🛢️' },
  reservoir_monitor: { waterLevel: '🏞️', turbidity: '💧' },
  groundwater_sensor: { waterLevel: '⛰️', conductivity: '⚡' },
  waste_avl: { capacity: '🗑️', speed: '🚛' },
  smart_compost: { moisture: '💧' },
  video_doorphone: { status: '📞' },
};

export const typePicture = (typeKey: string): string => TYPE_PICTURE[typeKey] ?? '📟';
export const readingPicture = (typeKey: string, metric: string): string => READING_OF[typeKey]?.[metric] ?? READING[metric] ?? '📊';

/** Usual ranges for the small "min to max" bar, where the type itself gives none. Not limits. */
const RANGE: Readonly<Record<string, [number, number]>> = { '%': [0, 100], '°C': [0, 50] };
const RANGE_KEY: Readonly<Record<string, [number, number]>> = { ph: [0, 14], pf: [0, 1], ec: [0, 5], co2: [300, 2000], pressure: [0, 15] };
export function readingRange(m: { key: string; unit: string; kind: string; scale?: [number, number] }): [number, number] | undefined {
  if (m.kind !== 'number') return undefined;
  return m.scale ?? (m.unit === 'hPa' ? undefined : RANGE_KEY[m.key]) ?? RANGE[m.unit];
}
