import type { ReactNode } from 'react';

/**
 * One drawn landmark per kind of device, all standing on the same ground line (y = 120). Together they
 * make the town on the sign-in page and the live skyline of the overview. `body` is filled, `detail` is lines.
 */
interface Drawing { w: number; top: number; body: string; detail: string }

/** What a landmark can show of the real readings. Left out, it stands still and unlit. */
export interface LandmarkLife { level?: number; lit?: boolean; turning?: boolean; phase?: string }

/** The order is the order in the skyline: tall and low pieces take turns. */
const D: Record<string, Drawing> = {
  solar: { w: 62, top: 66, body: 'M4 102 17 68h43l-13 34z', detail: 'M18.5 102l13-34M33 102l13-34M10 85h43M27 102v18M19 120h16' },
  tank: { w: 60, top: 14, body: 'M7 34h46v26q0 7-7 7H14q-7 0-7-7zM4 34q26-28 52 0z', detail: 'M15 67v53M45 67v53M30 67v53M15 92h30M15 92l15-25 15 25' },
  street_light: { w: 46, top: 10, body: 'M30 16h15l-2 7H32z', detail: 'M12 120V34q0-15 15-15h4M7 120h10' },
  motor: { w: 48, top: 72, body: 'M10 96h24v18H10zM6 114h36v6H6z', detail: 'M16 96v18M22 96v18M28 96v18M34 102h7v-24h7M14 96v-8h16v8' },
  building_gateway: { w: 52, top: 32, body: 'M6 120V40h28v80zM34 120V62h14v58z', detail: 'M12 52h5M23 52h5M12 66h5M23 66h5M12 80h5M23 80h5M12 94h5M23 94h5M39 74h4M39 88h4M39 102h4M20 40v-8' },
  dustbin: { w: 38, top: 68, body: 'M8 84h22l-2.5 36h-17zM5 77h28v7H5z', detail: 'M15 77v-4h8v4M15 92v20M23 92v20' },
  rain_wind: { w: 74, top: 8, body: 'M34.5 120l1.5-70h2l1.5 70z', detail: 'M28 120h18' },
  soil_moisture: { w: 36, top: 82, body: 'M18 106q-13 1-14-14 14-1 14 14zM18 100q0-14 14-14 0 14-14 14z', detail: 'M18 120v-20' },
  industrial_machine: { w: 76, top: 48, body: 'M4 120V84l17 11V84l17 11V84l17 11V54h13v66z', detail: 'M12 106h8M28 106h8M44 106h8M55 64h13' },
  traffic: { w: 34, top: 18, body: 'M7 24h20v45H7z', detail: 'M17 69v51M11 120h12' },
  gps_tracker: { w: 56, top: 74, body: 'M5 112V92q0-9 9-9h17l12 15h7q3 0 3 3v11z', detail: 'M14 98v-8h14l7 8zM33 98v14' },
  weather_station: { w: 44, top: 44, body: 'M14 78h16v18H14z', detail: 'M22 120V52M9 60h26M9 60v-7M35 60v-7M14 84h16M14 90h16M16 120l6-10 6 10' },
  ev_charger: { w: 46, top: 48, body: 'M7 120V60q0-6 6-6h14q6 0 6 6v60z', detail: 'M12 62h16v11H12zM22 80l-6 11h8l-5 11M33 86h3q4 0 4 5v14q0 4 4 4' },
  smart_meter: { w: 40, top: 58, body: 'M8 120V66h24v54z', detail: 'M13 73h14v11H13zM13 92h14M13 99h14M13 106h8' },
  fire_alarm_gateway: { w: 38, top: 48, body: 'M19 82a13 13 0 1 0 0-26 13 13 0 0 0 0 26z', detail: 'M19 82v38M13 120h12M19 63v8M19 75v.500' },
  agri_controller: { w: 62, top: 72, body: 'M4 120V98q27-34 54 0v22z', detail: 'M31 81v39M4 104h54M17 87v33M45 87v33' },
  cctv_gateway: { w: 40, top: 40, body: 'M12 50l24-7 3 11-24 7z', detail: 'M9 120V48M9 56h5M4 120h10M37 48l3-1' },
  smart_home: { w: 58, top: 60, body: 'M7 120V92L29 70l22 22v28z', detail: 'M3 95l26-26 26 26M24 120v-16h10v16M14 100h5M39 100h5' },
  water_flow_meter: { w: 52, top: 72, body: 'M2 106h48v10H2zM26 104a12 12 0 1 0 0-24 12 12 0 0 0 0 24z', detail: 'M26 92l5-6M10 116v4M42 116v4' },
  parking: { w: 40, top: 26, body: 'M6 34h28v32H6z', detail: 'M20 66v54M14 120h12M16 60V41h6a5.5 5.5 0 0 1 0 11h-6' },
  fleet_gateway: { w: 74, top: 68, body: 'M4 112V78h40v34zM44 112V88h13l11 12v12z', detail: 'M50 100v-6h6l6 6zM12 86h24' },
  air_quality: { w: 38, top: 38, body: 'M9 46h20v28H9z', detail: 'M19 74v46M13 120h12M13 53h12M13 60h12M13 67h12' },
  generator_monitor: { w: 62, top: 66, body: 'M4 114V86h54v28z', detail: 'M10 114v6M52 114v6M50 86V74h-7M11 93h16M11 100h16M11 107h16M38 93h13v11H38z' },
  irrigation_controller: { w: 56, top: 70, body: 'M22 104h12v16H22z', detail: 'M28 104v-6M26 96Q14 78 4 96M24 94Q18 74 10 80M30 96q12-18 22 0M32 94q6-20 14-14' },
  gas_leak: { w: 38, top: 58, body: 'M9 120V86q0-10 10-10t10 10v34z', detail: 'M19 76v-9M13 67h12M9 98h20M9 104h20' },
  irrigation_valve: { w: 50, top: 78, body: 'M2 104h46v10H2zM17 98h16v22H17z', detail: 'M25 98V86M15 86h20' },
  smoke_detector: { w: 44, top: 62, body: 'M6 120V94h32v26zM11 94q11-14 22 0z', detail: 'M14 120v-14h16v14M22 80q-5-4 0-8' },
  machine_monitor_unit: { w: 52, top: 72, body: 'M4 120V94h44v26zM10 94V80h16v14z', detail: 'M36 114a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM10 104h12M10 111h12' },
  water_quality: { w: 46, top: 58, body: 'M11 112l5-20h14l5 20z', detail: 'M23 92V68M16 74h14M2 118q5.25-6 10.5 0t10.5 0 10.5 0 10.5 0' },
};
export const LANDMARK_ORDER = Object.keys(D);
const OTHER: Drawing = { w: 40, top: 66, body: 'M8 76h24v44H8z', detail: 'M14 86h12M14 94h12' };

/** Kinds added later stand in the town with the drawing of their nearest relative. */
const LIKE: Record<string, string> = {
  crop_env: 'agri_controller', livestock_env: 'agri_controller', cold_storage: 'building_gateway', datacenter_env: 'building_gateway', radiation_monitor: 'gas_leak', flood_sensor: 'water_quality',
  water_leak: 'water_flow_meter', industrial_safety: 'industrial_machine', asset_tracker: 'gps_tracker', anpr_camera: 'cctv_gateway', redlight_camera: 'cctv_gateway', speed_camera: 'cctv_gateway',
  pa_system: 'fire_alarm_gateway', scada_gateway: 'machine_monitor_unit', smart_toilet: 'smart_home', public_wifi: 'weather_station', digital_display: 'parking', dist_transformer: 'generator_monitor',
  transformer_temp: 'generator_monitor', power_quality: 'smart_meter', wind_turbine: 'rain_wind', chlorine_sensor: 'water_quality', pipeline_monitor: 'water_flow_meter', reservoir_monitor: 'tank', canal_level: 'irrigation_valve',
  groundwater_sensor: 'soil_moisture', passenger_counter: 'smart_meter', road_weather: 'weather_station', waste_avl: 'fleet_gateway', waste_station: 'industrial_machine', smart_compost: 'soil_moisture',
  video_doorphone: 'smart_home', visitor_management: 'building_gateway', health_atm: 'ev_charger', attendance_device: 'smart_meter', satellite_iot: 'weather_station',
};

const PHASES = ['red', 'yellow', 'green'] as const;

export function Landmark({ kind: own, scale = 1, life = {} }: { kind: string; scale?: number; life?: LandmarkLife }) {
  const kind = LIKE[own] ?? own;
  const d = D[kind] ?? OTHER;
  const extra: ReactNode[] = [];
  const level = life.level === undefined ? undefined : Math.min(1, Math.max(0, life.level));
  if (kind === 'tank' && level) extra.push(<rect key="l" className="lm-level" x="9" y={65 - 29 * level} width="42" height={29 * level} rx="3" />);
  if (kind === 'dustbin' && level) extra.push(<path key="l" className="lm-level" d={`M${(12.5 - 2.3 * level).toFixed(1)} ${118 - 32 * level}h${(13 + 4.6 * level).toFixed(1)}L25.5 118h-13z`} />);
  if (kind === 'traffic') extra.push(...PHASES.map((p, i) => <circle key={p} className={`lm-phase${life.phase?.toLowerCase().startsWith(p) ? ` lm-${p}` : ''}`} cx="17" cy={32.5 + i * 14} r="4.5" />));
  if (kind === 'rain_wind') extra.push(
    <g key="r" transform="translate(37 48)"><g className={`lm-rotor${life.turning ? ' is-turning' : ''}`}>
      {[0, 120, 240].map((a) => <path key={a} className="lm-blade" transform={`rotate(${a})`} d="M-1.5 0Q-5-16 0-37 3-16 1.5 0z" />)}<circle r="3.5" className="lm-body" />
    </g></g>);
  const wheels = kind === 'gps_tracker' ? [16, 42] : kind === 'fleet_gateway' ? [16, 56] : [];
  return (
    <svg className="lm" width={d.w * scale} height={122 * scale} viewBox={`0 0 ${d.w} 122`} preserveAspectRatio="xMidYMax meet" aria-hidden>
      {kind === 'street_light' && life.lit && <path className="lm-light" d="M32 24h11l3 96H18z" />}
      <path className="lm-body" d={d.body} />
      {extra}
      <path className="lm-detail" d={d.detail} />
      {wheels.map((x) => <circle key={x} className="lm-body" cx={x} cy="113" r="6.5" />)}
    </svg>
  );
}

/** The far bank: low hills, coconut palms and an arched river bridge. Decoration only. */
export function FarBank() {
  const palm = (x: number, h: number) => `M${x} 120q3-${h / 2} 1-${h}h3q3 ${h / 2} 0 ${h}zM${x + 2} ${120 - h}q-9-10-19-3 10-1 19 3zM${x + 2} ${120 - h}q9-11 20-4-11-1-20 4zM${x + 2} ${120 - h}q-10-1-15 9 7-7 15-9zM${x + 2} ${120 - h}q11-1 16 9-8-7-16-9zM${x + 2} ${120 - h}q-3-11-10-13 7 5 10 13z`;
  const arches = Array.from({ length: 9 }, (_, i) => `M${640 + i * 76} 104q38-52 76 0h-5q-33-43-66 0z`).join('');
  const posts = Array.from({ length: 10 }, (_, i) => `M${637 + i * 76} 102h6v18h-6z`).join('');
  return (
    <svg className="far-bank" viewBox="0 0 1440 120" preserveAspectRatio="xMaxYMax slice" aria-hidden>
      <path d="M0 120V96q90-26 190-8t190 2 190 6 70 24z" />
      <path d={`${arches}${posts}M634 102h696v5H634z`} />
      <path d={[palm(60, 62), palm(96, 46), palm(330, 54), palm(560, 66), palm(590, 48), palm(1352, 64), palm(1392, 50)].join('')} />
    </svg>
  );
}
