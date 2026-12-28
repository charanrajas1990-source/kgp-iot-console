import { useIsFocused } from '@react-navigation/native';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Image, PanResponder, Pressable, ScrollView, Text, View } from 'react-native';
import Svg, { Circle, Path } from 'react-native-svg';
import type { FleetDevice } from '@kgp/shared';
import { MARK, rankOf, toneOf, wordOf } from '../device';
import { useLoad } from '../session';
import { t } from '../strings';
import { F, useColors } from '../theme';
import { Button, Stale, T, Waiting } from '../ui';
import { DeviceRow } from './Fleet';

/** Pixel position in the world at a zoom, as used by map tiles (Web Mercator). */
const SIZE = 256;
const px = (lat: number, lng: number, z: number) => {
  const n = SIZE * 2 ** z, s = Math.sin((lat * Math.PI) / 180);
  return { x: ((lng + 180) / 360) * n, y: (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * n };
};
const MIN = 5, MAX = 18, GROUP = 46;
interface View0 { x: number; y: number; z: number }
const HEADERS = { 'User-Agent': 'KGP-Console-App/1.0 (+https://kgp-iot-console.vercel.app)' };

/** A still picture of the map with one pin in the middle. */
export function PlacePicture({ lat, lng, label }: { lat: number; lng: number; label: string }) {
  const c = useColors();
  const [w, setW] = useState(0);
  const h = 220, z = 17, p = px(lat, lng, z), left = p.x - w / 2, top = p.y - h / 2, n = 2 ** z;
  const tiles: { x: number; y: number }[] = [];
  if (w) for (let x = Math.floor(left / SIZE); x * SIZE < left + w; x++) for (let y = Math.floor(top / SIZE); y * SIZE < top + h; y++) if (y >= 0 && y < n) tiles.push({ x, y });
  return (
    <View accessible accessibilityRole="image" accessibilityLabel={label} style={{ height: h, borderRadius: 8, overflow: 'hidden', backgroundColor: c.surface2 }} onLayout={(e) => setW(e.nativeEvent.layout.width)}>
      {tiles.map((q) => <Image key={`${q.x}/${q.y}`} accessible={false} source={{ uri: `https://tile.openstreetmap.org/${z}/${((q.x % n) + n) % n}/${q.y}.png`, headers: HEADERS }} style={{ position: 'absolute', left: q.x * SIZE - left, top: q.y * SIZE - top, width: SIZE, height: SIZE }} />)}
      <View style={{ position: 'absolute', left: w / 2 - 16, top: h / 2 - 41 }}>
        <Svg width={32} height={42} viewBox="0 0 32 42"><Path d="M16 41S30 26 30 15.500A14 14 0 0 0 2 15.500C2 26 16 41 16 41z" fill="#235FD0" stroke="#FFFFFF" strokeWidth={2} /><Circle cx={16} cy={15.5} r={5.5} fill="#FFFFFF" /></Svg>
      </View>
      <View style={{ position: 'absolute', right: 0, bottom: 0, backgroundColor: 'rgba(255,255,255,0.85)', paddingHorizontal: 6 }}><Text style={{ fontSize: 12, color: '#0A1311' }}>{t('mapCredit')}</Text></View>
    </View>
  );
}

/** The same OpenStreetMap picture as on the website, so no map account or key is needed. */
export function MapScreen() {
  const c = useColors();
  const focused = useIsFocused();
  const { data, at, error, reload } = useLoad<{ generatedAt: string; sites: { id: string; name: string; stops: FleetDevice[] }[] }>('/network', 15_000, focused);
  const [box, setBox] = useState({ w: 0, h: 0 });
  const [view, setView] = useState<View0 | null>(null);
  const [picked, setPicked] = useState<string[]>([]);
  const all = useMemo(() => (data?.sites ?? []).flatMap((s) => s.stops), [data]);
  const placed = useMemo(() => all.filter((d) => d.lat !== undefined && d.lng !== undefined), [all]);

  const fit = (list: FleetDevice[]) => {
    if (!list.length || !box.w) return;
    let z = 15;
    for (; z > MIN; z--) {
      const p = list.map((d) => px(d.lat!, d.lng!, z));
      if (Math.max(...p.map((q) => q.x)) - Math.min(...p.map((q) => q.x)) < box.w - 80 && Math.max(...p.map((q) => q.y)) - Math.min(...p.map((q) => q.y)) < box.h - 100) break;
    }
    const p = list.map((d) => px(d.lat!, d.lng!, z));
    setView({ z, x: (Math.max(...p.map((q) => q.x)) + Math.min(...p.map((q) => q.x))) / 2, y: (Math.max(...p.map((q) => q.y)) + Math.min(...p.map((q) => q.y))) / 2 });
  };
  useEffect(() => { if (!view) fit(placed); }, [placed, box.w]); // eslint-disable-line react-hooks/exhaustive-deps
  const zoom = (by: number) => setView((v) => { if (!v) return v; const z = Math.min(MAX, Math.max(MIN, v.z + by)); const k = 2 ** (z - v.z); return { z, x: v.x * k, y: v.y * k }; });

  const start = useRef<View0 | null>(null); const now = useRef(view); now.current = view;
  const pinch = useRef(0);
  const pan = useRef(PanResponder.create({
    onMoveShouldSetPanResponder: (e, g) => e.nativeEvent.touches?.length === 2 || Math.abs(g.dx) + Math.abs(g.dy) > 6,
    onPanResponderGrant: () => { start.current = now.current; pinch.current = 0; },
    onPanResponderMove: (e, g) => {
      const tt = e.nativeEvent.touches;
      if (tt && tt.length === 2) {
        const dist = Math.hypot(tt[0]!.pageX - tt[1]!.pageX, tt[0]!.pageY - tt[1]!.pageY);
        if (!pinch.current) pinch.current = dist;
        const by = dist / pinch.current > 1.5 ? 1 : dist / pinch.current < 0.67 ? -1 : 0;
        if (by) { zoom(by); pinch.current = dist; }
        start.current = null;
        return;
      }
      if (start.current) setView({ ...start.current, x: start.current.x - g.dx, y: start.current.y - g.dy });
    },
  })).current;

  const tiles = useMemo(() => {
    if (!view || !box.w) return [];
    const left = view.x - box.w / 2, top = view.y - box.h / 2, n = 2 ** view.z, out: { key: string; uri: string; l: number; t: number }[] = [];
    for (let x = Math.floor(left / SIZE); x * SIZE < left + box.w; x++) for (let y = Math.max(0, Math.floor(top / SIZE)); y * SIZE < top + box.h && y < n; y++) {
      out.push({ key: `${view.z}/${x}/${y}`, uri: `https://tile.openstreetmap.org/${view.z}/${((x % n) + n) % n}/${y}.png`, l: x * SIZE - left, t: y * SIZE - top });
    }
    return out;
  }, [view, box]);
  const pins = useMemo(() => {
    const out: { x: number; y: number; items: FleetDevice[] }[] = [];
    if (!view) return out;
    for (const d of placed) {
      const p = px(d.lat!, d.lng!, view.z); const x = p.x - view.x + box.w / 2, y = p.y - view.y + box.h / 2;
      if (x < -30 || y < -30 || x > box.w + 30 || y > box.h + 30) continue;
      const near = out.find((q) => Math.hypot(q.x - x, q.y - y) < GROUP);
      if (near) near.items.push(d); else out.push({ x, y, items: [d] });
    }
    return out;
  }, [placed, view, box]);
  const touch = (items: FleetDevice[]) => {
    const spread = new Set(items.map((d) => `${d.lat!.toFixed(5)},${d.lng!.toFixed(5)}`)).size > 1;
    if (spread && view && view.z < MAX) { const z = Math.min(MAX, view.z + 2); const p = items.map((d) => px(d.lat!, d.lng!, z)); setView({ z, x: p.reduce((a, b) => a + b.x, 0) / p.length, y: p.reduce((a, b) => a + b.y, 0) / p.length }); }
    setPicked(items.map((d) => d.id));
  };
  const chosen = placed.filter((d) => picked.includes(d.id)).sort((a, b) => rankOf(a) - rankOf(b));
  if (!data) return <View style={{ flex: 1, padding: 16, backgroundColor: c.bg }}><Waiting error={error} onRetry={() => void reload()} /></View>;
  const missing = all.length - placed.length;
  return (
    <View style={{ flex: 1, backgroundColor: c.bg }}>
      {error ? <View style={{ padding: 12 }}><Stale error={error} at={at} /></View> : null}
      <View style={{ flex: 3, overflow: 'hidden', backgroundColor: c.surface2 }} onLayout={(e) => setBox({ w: e.nativeEvent.layout.width, h: e.nativeEvent.layout.height })} {...pan.panHandlers}>
        {tiles.map((x) => <Image key={x.key} accessible={false} source={{ uri: x.uri, headers: HEADERS }} style={{ position: 'absolute', left: x.l, top: x.t, width: SIZE, height: SIZE }} />)}
        {pins.map((p) => {
          const worst = [...p.items].sort((a, b) => rankOf(a) - rankOf(b))[0]!; const tone = toneOf(worst); const many = p.items.length > 1; const on = p.items.some((d) => picked.includes(d.id));
          return (
            <Pressable key={p.items[0]!.id} accessibilityRole="button" accessibilityLabel={many ? `${t('mapGroup', { n: p.items.length })}, ${wordOf(worst)}` : `${worst.name}, ${worst.siteName}, ${wordOf(worst)}`} onPress={() => touch(p.items)} style={{ position: 'absolute', left: p.x - 22, top: p.y - 22, width: 44, height: 44, alignItems: 'center', justifyContent: 'center' }}>
              <View style={{ minWidth: many ? 34 : 26, height: many ? 34 : 26, borderRadius: 17, borderWidth: on ? 4 : 2, borderColor: on ? '#0A1311' : '#FFFFFF', backgroundColor: { online: '#2F7D4A', attention: '#9A6200', fault: '#B93227', never: '#4A5653' }[tone], alignItems: 'center', justifyContent: 'center' }}>
                <Text allowFontScaling={false} style={{ color: '#FFFFFF', fontFamily: F.bold, fontSize: 14 }}>{many ? p.items.length : MARK[tone]}</Text>
              </View>
            </Pressable>
          );
        })}
        <View style={{ position: 'absolute', right: 10, top: 10, gap: 8 }}>
          {([['+', 'zoomIn', 1], ['−', 'zoomOut', -1]] as const).map(([s, k, by]) => <Pressable key={k} accessibilityRole="button" accessibilityLabel={t(k)} onPress={() => zoom(by)} style={{ width: 46, height: 46, borderRadius: 4, borderWidth: 1, borderColor: c.lineStrong, backgroundColor: c.surface, alignItems: 'center', justifyContent: 'center' }}><Text allowFontScaling={false} style={{ fontSize: 24, color: c.text }}>{s}</Text></Pressable>)}
        </View>
        <View pointerEvents="none" style={{ position: 'absolute', right: 0, bottom: 0, backgroundColor: 'rgba(255,255,255,0.85)', paddingHorizontal: 6 }}><Text style={{ fontSize: 12, color: '#0A1311' }}>{t('mapCredit')}</Text></View>
      </View>
      <ScrollView style={{ flex: 2, borderTopWidth: 1, borderColor: c.line }} contentContainerStyle={{ padding: 14, gap: 10 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}><T style={{ flexShrink: 1 }}>{chosen.length ? t('mapGroup', { n: chosen.length }) : t('mapOnly', { n: placed.length })}</T><Button label={t('mapFit')} onPress={() => { setPicked([]); fit(placed); }} /></View>
        {chosen.length ? chosen.map((d) => <DeviceRow key={d.id} d={d} now={new Date(data.generatedAt)} />) : <T kind="small">{t('mapPick')}</T>}
        {missing ? <T kind="small">{t('mapNoPlace', { n: missing })}</T> : null}
      </ScrollView>
    </View>
  );
}
