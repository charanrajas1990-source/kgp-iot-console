import { useIsFocused } from '@react-navigation/native';
import { useEffect, useMemo, useState } from 'react';
import { Image, Linking, Pressable, View } from 'react-native';
import Svg, { Line, Path, Rect, Text as SvgText } from 'react-native-svg';
import { distanceText, formatDateTime, formatNumber, getType, mapsLink, metresBetween, photoPath, type CommandDto, type ControlActionInfo, type ControlInfo, type FleetDevice, type ReadingsResponse } from '@kgp/shared';
import { api, messageOf, picture } from '../api';
import { modeWord, rangeOf, toneOf, valueText, wordOf } from '../device';
import type { StackProps } from '../nav';
import { useLoad } from '../session';
import { t, type StringKey } from '../strings';
import { F, useColors } from '../theme';
import { PlacePicture } from './Map';
import { Button, Card, Choices, Empty, Errors, Field, Note, Page, Row, Sheet, State, T, Waiting } from '../ui';

export function Device({ route }: StackProps<'Device'>) {
  const c = useColors();
  const focused = useIsFocused();
  const { data, at, error, reload } = useLoad<{ device: FleetDevice }>(`/devices/${encodeURIComponent(route.params.id)}`, 5000, focused);
  if (!data) return <Page><Waiting error={error} onRetry={() => void reload()} /></Page>;
  const d = data.device;
  const type = getType(d.typeKey);
  const numbers = (type?.metrics ?? []).filter((m) => m.kind === 'number');
  return (
    <Page onRefresh={reload} error={error} at={at}>
      <View style={{ gap: 4 }}><T kind="h1">{d.name}</T><T color="muted">{`${type?.label ?? d.typeKey} · ${d.siteName}`}</T><State tone={toneOf(d)} word={wordOf(d)} /></View>
      <Photo d={d} />
      {type?.lifeSafety ? <Note kind="warn">{t('lifeSafety')}</Note> : null}
      <Card title={t('readings')}>
        <T kind="small">{`${t('lastReading')}: ${d.lastSeenAt ? formatDateTime(d.lastSeenAt) : t('never').toLowerCase()}`}</T>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10 }}>
          {(type?.metrics ?? []).map((m) => {
            const out = d.outOfRange.find((x) => x.metric === m.key);
            const range = rangeOf(d, m.key);
            return (
              <View key={m.key} accessible style={{ flexGrow: 1, flexBasis: '45%', padding: 10, borderRadius: 4, borderWidth: 1, borderColor: out ? c.attention : c.line }}>
                <T kind="small">{m.label}</T><T kind="h2" accessibilityRole="text">{valueText(d, m.key, d.values[m.key])}</T>
                {out ? <T kind="small" color="attention">{t(out.direction)}</T> : null}{range ? <T kind="small">{t('normalRange', { r: range })}</T> : null}
              </View>
            );
          })}
        </View>
      </Card>
      <Where d={d} />
      <Control d={d} label={type?.label ?? d.typeKey} focused={focused} />
      {numbers.length ? <History d={d} metrics={numbers.map((m) => [m.key, m.label])} first={numbers.find((m) => m.key === type?.primary)?.key ?? numbers[0]!.key} focused={focused} /> : null}
      <Card title={t('about')}>
        <Row label={t('location')} value={d.siteName} /><Row label={t('network')} value={d.network} />
        {d.mode ? <Row label={t('mode')} value={modeWord(d.mode)} /> : null}{d.scheduleText ? <Row label={t('schedule')} value={d.scheduleText} /> : null}
        {d.info?.firmware ? <Row label={t('firmware')} value={d.info.firmware} /> : null}{d.info?.simOperator ? <Row label={t('simOperator')} value={d.info.simOperator} /> : null}{d.info?.signal !== undefined ? <Row label={t('signal')} value={`${d.info.signal} dBm`} /> : null}
      </Card>
    </Page>
  );
}

/** Its photo, if one was added on the website. */
function Photo({ d }: { d: FleetDevice }) {
  const path = photoPath(d, 'full');
  const [uri, setUri] = useState<string>();
  useEffect(() => {
    let live = true;
    setUri(undefined);
    if (path) void picture(path).then((u) => { if (live) setUri(u); });
    return () => { live = false; };
  }, [path]);
  return uri ? <Image source={{ uri }} accessible accessibilityRole="image" accessibilityLabel={t('photoOf', { name: d.name })} resizeMode="cover" style={{ width: '100%', height: 220, borderRadius: 8 }} /> : null;
}

/** Where it stands: from its own GPS, or as chosen by an Admin. */
function Where({ d }: { d: FleetDevice }) {
  const [bad, setBad] = useState(false);
  if (!d.place || d.place === 'site' || d.lat === undefined || d.lng === undefined) return <Card title={t('whTitle')}><T>{t('whNone', { site: d.siteName })}</T></Card>;
  const at = { lat: d.lat, lng: d.lng }, away = d.chosen ? metresBetween(at, d.chosen) : 0;
  return (
    <Card title={t('whTitle')}>
      <T kind="small">{d.place === 'gps' ? t('whGps', { at: formatDateTime(d.gpsAt!) }) : t('whChosen')}</T>
      <PlacePicture lat={at.lat} lng={at.lng} label={t('whMap', { name: d.name })} />
      <T kind="bold">{`${at.lat.toFixed(6)}, ${at.lng.toFixed(6)}`}</T>
      {away > 100 ? <Note>{t('whAway', { m: distanceText(away) })}</Note> : null}
      <Button label={t('whOpen')} onPress={() => { setBad(false); Linking.openURL(mapsLink(at)).catch(() => setBad(true)); }} />
      {bad ? <T color="fault">{t('whBad')}</T> : null}
    </Card>
  );
}

// ---------- Control ----------
const isOpen = (x: CommandDto) => x.status === 'sending' || x.status === 'waiting';
function StatusLine({ x, now }: { x: CommandDto; now: number }) {
  const good = x.status === 'confirmed';
  const bad = x.status === 'failed' || x.status === 'no_reply';
  return <T kind="bold" color={good ? 'normal' : bad ? 'fault' : 'text'}>{t(`c_${x.status}` as StringKey, { s: Math.max(0, Math.ceil((Date.parse(x.deadline) - now) / 1000)) })}</T>;
}
function Control({ d, label, focused }: { d: FleetDevice; label: string; focused: boolean }) {
  const { data, error, reload } = useLoad<ControlInfo>(`/devices/${encodeURIComponent(d.id)}/control`, 15_000, focused);
  const [current, setCurrent] = useState<CommandDto | null>(null);
  const [picked, setPicked] = useState<ControlActionInfo | null>(null);
  const [now, setNow] = useState(Date.now());
  const shown = current ?? data?.pending ?? null;
  const openId = shown && isOpen(shown) ? shown.id : null;
  // Only the server knows whether the device answered: ask it until the command has ended.
  useEffect(() => {
    if (!openId || !focused) return;
    let live = true;
    const tick = setInterval(() => setNow(Date.now()), 1000);
    const id = setInterval(() => {
      api<{ command: CommandDto }>('GET', `/commands/${openId}`).then((r) => { if (!live) return; setCurrent(r.command); if (!isOpen(r.command)) void reload(); }).catch(() => undefined);
    }, 2000);
    return () => { live = false; clearInterval(id); clearInterval(tick); };
  }, [openId, focused, reload]);
  if (!data) return error ? <Card title={t('control')}><Waiting error={error} onRetry={() => void reload()} /></Card> : null;
  if (!data.controllable && !data.actions.length) return null;
  const blocked = error || data.blocked;
  return (
    <Card title={t('control')}>
      {!data.mayControl ? <T color="muted">{t('viewOnly')}</T> : (
        <>
          {blocked ? <Note kind="warn">{blocked}</Note> : null}
          {data.mode === 'legacy' && data.controllable ? <Note>{t('legacyNote')}</Note> : null}
          {data.actions.map((a) => <View key={a.action} style={{ gap: 4 }}><Button label={a.label} disabled={!a.allowed || Boolean(blocked) || Boolean(openId)} onPress={() => setPicked(a)} />{a.why ? <T kind="small">{a.why}</T> : null}</View>)}
        </>
      )}
      {shown ? <View accessibilityLiveRegion="polite" style={{ gap: 2 }}><T kind="bold">{shown.actionLabel}</T><StatusLine x={shown} now={now} />{shown.detail ? <T kind="small">{shown.detail}</T> : null}{openId ? <T kind="small">{t('wait')}</T> : null}</View> : null}
      <T kind="bold">{t('lastCommands')}</T>
      {data.recent.length ? data.recent.slice(0, 5).map((x) => <View key={x.id} style={{ gap: 1 }}><View style={{ flexDirection: 'row', flexWrap: 'wrap', columnGap: 10 }}><T>{x.actionLabel}</T><StatusLine x={x} now={now} /></View><T kind="small">{`${formatDateTime(x.createdAt)} · ${x.userName} · ${x.reason}`}</T></View>) : <T color="muted">{t('noCommands')}</T>}
      {picked ? <Send d={d} label={label} action={picked} strong={data.strongWarning && picked.action !== 'reboot'} onClose={() => setPicked(null)} onSent={(x) => { setNow(Date.now()); setCurrent(x); setPicked(null); }} /> : null}
    </Card>
  );
}
function Send({ d, label, action, strong, onClose, onSent }: { d: FleetDevice; label: string; action: ControlActionInfo; strong: boolean; onClose: () => void; onSent: (c: CommandDto) => void }) {
  const [reason, setReason] = useState(''); const [password, setPassword] = useState('');
  const [safe, setSafe] = useState(false); const [errors, setErrors] = useState<string[]>([]); const [busy, setBusy] = useState(false);
  const send = async () => {
    const e = [...(reason.trim().length < 3 ? [t('reasonMissing')] : []), ...(password ? [] : [t('passwordMissing')]), ...(strong && !safe ? [t('strongMissing')] : [])];
    setErrors(e);
    if (e.length || busy) return;
    setBusy(true);
    try { onSent((await api<{ command: CommandDto }>('POST', `/devices/${encodeURIComponent(d.id)}/commands`, { action: action.action, reason, password, ...(strong ? { acceptWarning: true } : {}) })).command); }
    catch (x) { setErrors(messageOf(x)); setPassword(''); setBusy(false); }
  };
  return (
    <Sheet open title={t('sendTitle', { label: action.label, name: d.name })} onClose={onClose} footer={<><Button style={{ flex: 1 }} label={t('cancel')} onPress={onClose} /><Button style={{ flex: 1 }} kind="primary" busy={busy} label={busy ? t('sending') : t('send', { label: action.label })} onPress={() => void send()} /></>}>
      <Errors list={errors} />
      {strong ? <Note kind="warn"><T>{t('strongWarning', { type: label })}</T><Check on={safe} label={t('strongAccept')} onPress={() => setSafe(!safe)} /></Note> : null}
      <Field label={t('reason')} hint={t('reasonHint')} value={reason} onChangeText={setReason} maxLength={200} multiline />
      <Field label={t('yourPassword')} secret value={password} onChangeText={setPassword} autoCapitalize="none" autoComplete="current-password" />
      <T kind="small">{t('noQueue')}</T>
    </Sheet>
  );
}
export function Check({ on, label, onPress, disabled }: { on: boolean; label: string; onPress: () => void; disabled?: boolean }) {
  const c = useColors();
  return <Pressable accessibilityRole="checkbox" accessibilityState={{ checked: on, disabled: Boolean(disabled) }} aria-checked={on} disabled={disabled} onPress={onPress} style={{ minHeight: 44, flexDirection: 'row', gap: 12, alignItems: 'center', opacity: disabled ? 0.5 : 1 }}>
    <View style={{ width: 24, height: 24, borderRadius: 4, borderWidth: 2, borderColor: on ? c.brand : c.lineStrong, backgroundColor: on ? c.brand : c.surface, alignItems: 'center', justifyContent: 'center' }}>{on ? <Svg width={16} height={16} viewBox="0 0 16 16"><Path d="M3 8.500 6.500 12 13 4.500" stroke={c.brandInk} strokeWidth={2.4} fill="none" /></Svg> : null}</View>
    <T style={{ flexShrink: 1 }}>{label}</T></Pressable>;
}

// ---------- History ----------
const SPAN = { h24: 24, d7: 24 * 7, d30: 24 * 30 } as const;
type Span = keyof typeof SPAN;
function History({ d, metrics, first, focused }: { d: FleetDevice; metrics: [string, string][]; first: string; focused: boolean }) {
  const [metric, setMetric] = useState(first);
  const [span, setSpan] = useState<Span>('h24');
  const [tick, setTick] = useState(0);
  useEffect(() => { if (!focused) return; const id = setInterval(() => setTick((x) => x + 1), 60_000); return () => clearInterval(id); }, [focused]);
  const path = useMemo(() => { const to = new Date(); return `/devices/${encodeURIComponent(d.id)}/readings?metric=${metric}&from=${new Date(to.getTime() - SPAN[span] * 3600_000).toISOString()}&to=${to.toISOString()}`; }, [d.id, metric, span, tick]); // eslint-disable-line react-hooks/exhaustive-deps
  const { data, error, reload } = useLoad<ReadingsResponse>(path, 0, focused);
  const [kept, setKept] = useState<{ key: string; r: ReadingsResponse } | null>(null);
  const key = `${metric}|${span}`;
  useEffect(() => { if (data) setKept({ key, r: data }); }, [data]); // eslint-disable-line react-hooks/exhaustive-deps
  const r = data ?? (kept?.key === key ? kept.r : null);
  return (
    <Card title={t('history')}>
      <Choices label={t('history')} value={span} onPick={setSpan} options={[['h24', t('h24')], ['d7', t('d7')], ['d30', t('d30')]]} />
      <Choices label={t('readings')} value={metric} onPick={setMetric} options={metrics} />
      {!r ? <Waiting error={error} onRetry={() => void reload()} /> : <Chart d={d} r={r} label={metrics.find(([k]) => k === metric)![1]} short={span === 'h24'} />}
    </Card>
  );
}
function Chart({ d, r, label, short }: { d: FleetDevice; r: ReadingsResponse; label: string; short: boolean }) {
  const c = useColors();
  const [w, setW] = useState(320);
  const H = 200, L = 46, B = 24, T0 = 10;
  const pts = r.points.filter((p): p is typeof p & { v: number } => p.v !== null);
  if (!pts.length) return <Empty title={t('noPoints')} />;
  const lo = Math.min(...pts.map((p) => p.min ?? p.v)), hi = Math.max(...pts.map((p) => p.max ?? p.v));
  const pad = (hi - lo || Math.abs(hi) || 1) * 0.08, y0 = lo - pad, y1 = hi + pad;
  const from = Date.parse(r.from), to = Date.parse(r.to);
  const x = (iso: string) => L + ((Date.parse(iso) - from) / (to - from)) * (w - L - 8);
  const y = (v: number) => T0 + (1 - (v - y0) / (y1 - y0)) * (H - B - T0);
  let line = '', gap = true;
  for (const p of r.points) { if (p.v === null) { gap = true; continue; } line += `${gap ? 'M' : 'L'}${x(p.t).toFixed(1)} ${y(p.v).toFixed(1)}`; gap = false; }
  const decimals = hi - lo < 5 ? 1 : 0;
  const when = (ms: number) => new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', ...(short ? { hour: '2-digit', minute: '2-digit', hour12: false } : { day: '2-digit', month: 'short' }) }).format(ms);
  const say = (v: number) => valueText(d, r.metric, v);
  return (
    <View onLayout={(e) => setW(Math.max(200, e.nativeEvent.layout.width))} style={{ gap: 6 }}>
      <Svg width={w} height={H} accessibilityRole="image" accessibilityLabel={t('chartText', { m: label, lo: say(lo), hi: say(hi), last: say(pts[pts.length - 1]!.v) })}>
        <Rect x={0} y={0} width={w} height={H} fill="none" />
        {[y0 + pad, (y0 + y1) / 2, y1 - pad].map((v, i) => [<Line key={`l${i}`} x1={L} x2={w - 8} y1={y(v)} y2={y(v)} stroke={c.line} />, <SvgText key={`t${i}`} x={L - 6} y={y(v) + 4} textAnchor="end" fontSize={12} fontFamily={F.body} fill={c.muted}>{formatNumber(v, decimals)}</SvgText>])}
        <Path d={line} stroke={c.brand} strokeWidth={2} fill="none" strokeLinejoin="round" />
        {pts.length === 1 ? <Rect x={x(pts[0]!.t) - 3} y={y(pts[0]!.v) - 3} width={6} height={6} fill={c.brand} /> : null}
        {[0, 0.5, 1].map((k) => <SvgText key={k} x={L + k * (w - L - 8)} y={H - 6} textAnchor={k === 0 ? 'start' : k === 1 ? 'end' : 'middle'} fontSize={12} fontFamily={F.body} fill={c.muted}>{when(from + k * (to - from))}</SvgText>)}
      </Svg>
      <T kind="small">{t('chartText', { m: label, lo: say(lo), hi: say(hi), last: say(pts[pts.length - 1]!.v) })}</T>
    </View>
  );
}
