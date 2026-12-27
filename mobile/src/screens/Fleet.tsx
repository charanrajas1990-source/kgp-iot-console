import { useIsFocused, useNavigation } from '@react-navigation/native';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { FlatList, Pressable, View } from 'react-native';
import { DEVICE_TYPES, formatAgo, getType, type AlertsPage, type FleetDevice, type FleetResponse, type NoticesDto } from '@kgp/shared';
import { modeWord, rankOf, toneOf, valueText, wordOf } from '../device';
import type { Nav, TabProps } from '../nav';
import { useLoad, useMe } from '../session';
import { t } from '../strings';
import { useColors } from '../theme';
import { Button, Choices, Empty, Field, Note, Page, Sheet, Stale, State, T, Waiting } from '../ui';

export function DeviceRow({ d, now }: { d: FleetDevice; now: Date }) {
  const c = useColors();
  const nav = useNavigation<Nav>();
  const type = getType(d.typeKey);
  const bad = d.outOfRange[0]?.metric;
  const key = bad ?? type?.primary;
  const m = type?.metrics.find((x) => x.key === key);
  const value = key ? valueText(d, key, d.values[key]) : '';
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={`${d.name}, ${d.siteName}, ${wordOf(d)}${m ? `, ${m.label} ${value}` : ''}`} onPress={() => nav.navigate('Device', { id: d.id, name: d.name })}
      style={({ pressed }) => ({ backgroundColor: pressed ? c.surface2 : c.surface, borderWidth: 1, borderColor: c.line, borderRadius: 4, padding: 14, gap: 6 })}>
      <View style={{ flexDirection: 'row', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}><T kind="bold" style={{ flexShrink: 1 }}>{d.name}</T><State tone={toneOf(d)} word={wordOf(d)} /></View>
      <T kind="small">{`${type?.label ?? d.typeKey} · ${d.siteName} · ${d.network}${d.mode ? ` · ${modeWord(d.mode)}` : ''}`}</T>
      <View style={{ flexDirection: 'row', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}><T>{m ? `${m.label}: ${value}` : ''}</T><T kind="small">{formatAgo(d.lastSeenAt, now)}</T></View>
    </Pressable>
  );
}

function Count({ n, word, onPress }: { n: number; word: string; onPress: () => void }) {
  const c = useColors();
  return <Pressable accessibilityRole="button" accessibilityLabel={`${n} ${word}`} onPress={onPress} style={({ pressed }) => ({ flexGrow: 1, flexBasis: '45%', padding: 14, borderWidth: 1, borderRadius: 4, borderColor: c.line, backgroundColor: pressed ? c.surface2 : c.surface })}><T kind="big">{n}</T><T color="muted">{word}</T></Pressable>;
}

export function Overview({ navigation }: TabProps<'Overview'>) {
  const me = useMe();
  const focused = useIsFocused();
  const fleet = useLoad<FleetResponse>('/fleet?attention=1&pageSize=8', 10_000, focused);
  const all = useLoad<FleetResponse>('/fleet?pageSize=1', 10_000, focused);
  const alerts = useLoad<AlertsPage>('/alerts?status=active&pageSize=1', 15_000, focused);
  const notices = useLoad<NoticesDto>('/notices', 15_000, focused);
  const reload = async () => { await Promise.all([fleet.reload(), all.reload(), alerts.reload(), notices.reload()]); };
  const now = all.data ? new Date(all.data.generatedAt) : new Date();
  const n = all.data?.counts;
  return (
    <Page onRefresh={reload} error={all.error} at={all.at}>
      {me.simulated ? <Note>{t('simulated')}</Note> : null}
      {!n ? <Waiting error={all.error} onRetry={() => void reload()} /> : (
        <>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10 }}>
            <Count n={n.online} word={t('online')} onPress={() => navigation.navigate('Devices', { status: 'online' })} />
            <Count n={n.offline} word={t('offline')} onPress={() => navigation.navigate('Devices', { status: 'offline' })} />
            <Count n={n.attention} word={t('attention')} onPress={() => navigation.navigate('Devices', { attention: '1' })} />
            {alerts.data ? <Count n={alerts.data.counts.active} word={t('activeAlerts')} onPress={() => navigation.navigate('Alerts')} /> : null}
          </View>
          <T kind="small">{`${t('countOf', { n: n.online + n.offline + n.never })}. ${t('byNetwork', { w: n.wifi, l: n.lte })}.${n.never ? ` ${n.never} ${t('never').toLowerCase()}.` : ''}`}</T>
          {notices.data?.approvals.length ? <Button label={`${t('waitingApprovals')}: ${notices.data.approvals.length}`} onPress={() => navigation.navigate('Approvals')} /> : null}
          <T kind="h2">{t('attention')}</T>
          {fleet.data ? fleet.data.devices.length ? [...fleet.data.devices].sort((a, b) => rankOf(a) - rankOf(b)).map((d) => <DeviceRow key={d.id} d={d} now={now} />) : <Empty title={t('attentionNone')} /> : <Waiting error={fleet.error} onRetry={() => void fleet.reload()} />}
          {fleet.data && fleet.data.total > fleet.data.devices.length ? <Button label={t('seeAll', { n: fleet.data.total })} onPress={() => navigation.navigate('Devices', { attention: '1' })} /> : null}
        </>
      )}
    </Page>
  );
}

export interface Filters { status?: string; type?: string; site?: string; network?: string; mode?: string; attention?: string }
export function Devices({ route }: TabProps<'Devices'>) {
  const c = useColors();
  const focused = useIsFocused();
  const [f, setF] = useState<Filters>(route.params ?? {});
  useEffect(() => { if (route.params) setF(route.params); }, [route.params]);
  const [text, setText] = useState(''); const [q, setQ] = useState('');
  const [size, setSize] = useState(50);
  const [open, setOpen] = useState(false);
  useEffect(() => { const id = setTimeout(() => setQ(text.trim()), 350); return () => clearTimeout(id); }, [text]);
  const query = useMemo(() => Object.entries({ ...f, q }).filter(([, v]) => v).map(([k, v]) => `&${k}=${encodeURIComponent(v!)}`).join(''), [f, q]);
  useEffect(() => setSize(50), [query]);
  const { data, at, error, reload } = useLoad<FleetResponse>(`/fleet?pageSize=${size}${query}`, 10_000, focused);
  const used = Object.values(f).filter(Boolean).length;
  const set = (k: keyof Filters) => (v: string) => setF((x) => ({ ...x, [k]: v }));
  const now = data ? new Date(data.generatedAt) : new Date();
  const [pulling, setPulling] = useState(false);
  const refresh = useCallback(() => { setPulling(true); void reload().finally(() => setPulling(false)); }, [reload]);
  return (
    <View style={{ flex: 1, backgroundColor: c.bg }}>
      <View style={{ padding: 16, paddingBottom: 8, gap: 10, width: '100%', maxWidth: 760, alignSelf: 'center' }}>
        <Field label={t('search')} value={text} onChangeText={setText} autoCapitalize="none" returnKeyType="search" inputMode="search" />
        <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
          <T accessibilityLiveRegion="polite" color="muted">{data ? t('countOf', { n: data.total }) : ' '}</T>
          <Button label={used ? t('filtersOn', { n: used }) : t('filters')} onPress={() => setOpen(true)} />
        </View>
        <Stale error={error} at={at} />
      </View>
      <FlatList data={data?.devices ?? []} keyExtractor={(d) => d.id} renderItem={({ item }) => <DeviceRow d={item} now={now} />} onRefresh={refresh} refreshing={pulling}
        contentContainerStyle={{ padding: 16, paddingTop: 4, gap: 10, width: '100%', maxWidth: 760, alignSelf: 'center' }}
        ListEmptyComponent={data ? <Empty title={t('noDevices')} hint={t('noDevicesHint')} /> : <Waiting error={error} onRetry={() => void reload()} />}
        ListFooterComponent={data && data.total > data.devices.length && size < 200 ? <Button label={t('loadMore')} onPress={() => setSize((s) => Math.min(200, s + 50))} /> : undefined} />
      <Sheet open={open} title={t('filters')} onClose={() => setOpen(false)} footer={<><Button style={{ flex: 1 }} label={t('clearFilters')} onPress={() => setF({})} /><Button style={{ flex: 1 }} kind="primary" label={data ? t('showDevices', { n: data.total }) : t('loading')} onPress={() => setOpen(false)} /></>}>
        <T kind="bold">{t('fStatus')}</T><Choices label={t('fStatus')} value={f.status ?? ''} onPick={set('status')} options={[['', t('all')], ['online', t('online')], ['offline', t('offline')], ['never', t('never')]]} />
        <Choices label={t('attention')} value={f.attention ?? ''} onPick={set('attention')} options={[['', t('all')], ['1', t('attention')]]} />
        <T kind="bold">{t('fNetwork')}</T><Choices label={t('fNetwork')} value={f.network ?? ''} onPick={set('network')} options={[['', t('all')], ['WiFi', 'WiFi'], ['LTE', 'LTE']]} />
        <T kind="bold">{t('fMode')}</T><Choices label={t('fMode')} value={f.mode ?? ''} onPick={set('mode')} options={[['', t('all')], ['auto', t('modeAuto')], ['on', t('modeOn')], ['off', t('modeOff')]]} />
        <T kind="bold">{t('fSite')}</T><Choices label={t('fSite')} value={f.site ?? ''} onPick={set('site')} options={[['', t('all')], ...(data?.sites ?? []).map((s) => [s.id, s.name] as [string, string])]} />
        <T kind="bold">{t('fType')}</T><Choices label={t('fType')} value={f.type ?? ''} onPick={set('type')} options={[['', t('all')], ...Object.values(DEVICE_TYPES).map((x) => [x.key, x.label] as [string, string])]} />
      </Sheet>
    </View>
  );
}
