import { useIsFocused } from '@react-navigation/native';
import { useEffect, useState, type ReactNode } from 'react';
import { Pressable, Text, View } from 'react-native';
import {
  compareVersions, formatDateTime, getType, OPEN_STAGES, UPDATE_WAIT,
  type ApprovalDto, type Confirmation, type FirmwareDto, type FleetDevice, type UpdateCandidate, type UpdateDeviceDto, type UpdateJobDto, type UpdateStage,
} from '@kgp/shared';
import { api, messageOf } from '../api';
import type { StackProps } from '../nav';
import { useLoad } from '../session';
import { t, type StringKey } from '../strings';
import { F, useColors } from '../theme';
import { Button, Card, Empty, Errors, Field, Note, Page, Row, Sheet, T, Waiting } from '../ui';

const ver = (v: string | undefined) => (v ? `v${v}` : t('noValue'));
const stageText = (s: UpdateStage) => t(`stage_${s}` as StringKey);
const isRunning = (s: UpdateStage | undefined) => s !== undefined && s !== 'queued' && OPEN_STAGES.includes(s);

/** What the device reports. While it installs there is no percentage, so none is shown. */
function Progress({ name, stage, done }: { name: string; stage: UpdateStage; done: number | undefined }) {
  const c = useColors();
  if (stage === 'installing') return null;
  const n = done ?? 0;
  return (
    <View style={{ gap: 4 }}>
      <View accessible accessibilityRole="progressbar" accessibilityLabel={t('upProgressFor', { name })} accessibilityValue={{ min: 0, max: 100, now: n }} style={{ height: 8, borderRadius: 4, backgroundColor: c.surface2, overflow: 'hidden' }}>
        <View style={{ height: 8, width: `${n}%`, backgroundColor: c.brand }} />
      </View>
      <T kind="small">{`${n} %`}</T>
    </View>
  );
}

function Label({ kind, children }: { kind: 'old' | 'ok'; children: string }) {
  const c = useColors();
  return <View style={{ alignSelf: 'flex-start', paddingHorizontal: 10, paddingVertical: 4, borderRadius: 999, backgroundColor: kind === 'old' ? c.attentionWash : c.brandWash }}><Text style={{ fontFamily: F.bold, fontSize: 15, lineHeight: 20, color: kind === 'old' ? c.attention : c.brand }}>{`${kind === 'old' ? '↑' : '✓'} ${children}`}</Text></View>;
}

function VersionState({ d, uploaded }: { d: FleetDevice; uploaded: boolean }) {
  const i = d.info;
  if (i?.updateStage) return <T kind="bold">{stageText(i.updateStage)}</T>;
  if (d.alert?.kind === 'update') return <T>{d.alert.text}</T>;
  if (i?.updateTo) return <Label kind="old">{t('otaAvailable')}</Label>;
  if (!i?.firmware) return <T color="muted">{t('otaNotReported')}</T>;
  return uploaded ? <Label kind="ok">{t('otaUpToDate')}</Label> : <T color="muted">{t('otaNoFile')}</T>;
}

function VersionCard({ d, latest, onPush, onOpen }: { d: FleetDevice; latest: FirmwareDto | undefined; onPush: (f: FirmwareDto) => void; onOpen: () => void }) {
  const stage = d.info?.updateStage;
  return (
    <Card>
      <Pressable accessibilityRole="button" accessibilityLabel={`${t('openDevice')}: ${d.name}`} onPress={onOpen} style={{ minHeight: 44, justifyContent: 'center' }}>
        <T kind="bold">{d.name}</T><T kind="small">{`${getType(d.typeKey)?.label ?? d.typeKey} · ${d.siteName}`}</T>
      </Pressable>
      <Row label={t('otaNow')} value={ver(d.info?.firmware)} /><Row label={t('otaNewest')} value={ver(latest?.version)} />
      <VersionState d={d} uploaded={Boolean(latest)} />
      {stage && isRunning(stage) ? <Progress name={d.name} stage={stage} done={d.info?.updateProgress} /> : null}
      {latest && d.info?.updateTo && !stage ? <Button kind="primary" label={t('otaPush')} say={t('otaPushFor', { name: d.name, v: latest.version })} onPress={() => onPush(latest)} /> : null}
    </Card>
  );
}

/** Reason and password for anything that changes a device; the server checks both, and the role, again. */
function ConfirmSheet({ title, action, ready = true, children, onClose, onSend }: { title: string; action: string; ready?: boolean; children?: ReactNode; onClose: () => void; onSend: (c: Confirmation) => Promise<void> }) {
  const [reason, setReason] = useState(''); const [password, setPassword] = useState(''); const [errors, setErrors] = useState<string[]>([]); const [busy, setBusy] = useState(false);
  const send = async () => {
    const e = [...(reason.trim().length < 3 ? [t('reasonMissing')] : []), ...(password ? [] : [t('passwordMissing')])];
    setErrors(e);
    if (e.length || busy) return;
    setBusy(true);
    try { await onSend({ reason: reason.trim(), password }); } catch (x) { setErrors(messageOf(x)); setPassword(''); setBusy(false); }
  };
  return (
    <Sheet open title={title} onClose={onClose} footer={<><Button style={{ flex: 1 }} label={t('cancel')} onPress={onClose} /><Button style={{ flex: 1 }} kind="primary" busy={busy} disabled={!ready} label={busy ? t('sending') : action} onPress={() => void send()} /></>}>
      {children}<Errors list={errors} />
      <Field label={t('reason')} hint={t('reasonHint')} value={reason} onChangeText={setReason} maxLength={200} multiline />
      <Field label={t('yourPassword')} secret value={password} onChangeText={setPassword} autoCapitalize="none" autoComplete="current-password" />
    </Sheet>
  );
}

type Sent = { approval?: ApprovalDto; update?: UpdateJobDto };
const push = (f: FirmwareDto, deviceIds: string[], confirm: Confirmation) => api<Sent>('POST', '/updates', { firmwareId: f.id, target: { deviceIds }, waitMin: UPDATE_WAIT.start, confirm });

/** The newest version to every device with an older one. Each type has its own file, so each type is one request. */
function PushAll({ firmware, onClose, onSent }: { firmware: FirmwareDto[]; onClose: () => void; onSent: (text: string) => void }) {
  const [plan, setPlan] = useState<{ f: FirmwareDto; ids: string[] }[] | null>(null);
  const [failed, setFailed] = useState<string[]>([]);
  const [done] = useState(() => new Set<string>()); // after an error only the rest is sent again
  useEffect(() => {
    let live = true;
    Promise.all(firmware.filter((f) => f.latest).map(async (f) => {
      const r = await api<{ devices: UpdateCandidate[] }>('GET', `/firmware/${f.id}/devices`);
      return { f, ids: r.devices.filter((d) => !d.busy && d.version && compareVersions(d.version, f.version) < 0).map((d) => d.id) };
    })).then((l) => { if (live) setPlan(l.filter((x) => x.ids.length)); }, (e: unknown) => { if (live) setFailed(messageOf(e)); });
    return () => { live = false; };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const n = plan?.reduce((s, x) => s + x.ids.length, 0) ?? 0;
  const send = async (confirm: Confirmation) => {
    let waiting = 0;
    for (const { f, ids } of plan ?? []) {
      if (done.has(f.id)) continue;
      const r = await push(f, ids, confirm);
      done.add(f.id);
      if (r.approval) waiting++;
    }
    onSent(waiting ? t('otaSentApproval', { n: waiting }) : t('otaSent', { n }));
  };
  return (
    <ConfirmSheet title={t('otaPushAll')} action={t('otaPushN', { n })} ready={n > 0} onClose={onClose} onSend={send}>
      <T>{t('otaPushAllText')}</T>
      {failed.length ? <Errors list={failed} /> : !plan ? <Waiting error="" onRetry={() => undefined} /> : !plan.length ? <Note>{t('otaNoneWaiting')}</Note>
        : plan.map(({ f, ids }) => <Row key={f.id} label={`${f.typeLabel} ${ver(f.version)}`} value={t('otaDevices', { n: ids.length })} />)}
    </ConfirmSheet>
  );
}

const jobState = (j: UpdateJobDto) => {
  const open = OPEN_STAGES.reduce((n, s) => n + j.counts[s], 0);
  return `${open ? t('upRunning', { n: open }) : j.counts.held ? t('upHeld', { n: j.counts.held }) : t('upEnded')}. ${t('upCounts', { ok: j.counts.updated, all: j.total, bad: j.counts.failed })}`;
};

/** OTA Updates, as on the website: every device with its versions, Push, the firmware library and what was sent. */
export function Updates({ navigation }: StackProps<'Updates'>) {
  const focused = useIsFocused();
  const [fast, setFast] = useState(false);
  const net = useLoad<{ sites: { stops: FleetDevice[] }[] }>('/network', fast ? 3000 : 15_000, focused);
  const fw = useLoad<{ firmware: FirmwareDto[] }>('/firmware', 30_000, focused);
  const jobs = useLoad<{ updates: UpdateJobDto[] }>('/updates', 15_000, focused);
  const [size, setSize] = useState(25); const [jobSize, setJobSize] = useState(5); const [libSize, setLibSize] = useState(5);
  const [one, setOne] = useState<{ d: FleetDevice; f: FirmwareDto } | null>(null);
  const [all, setAll] = useState(false); const [sent, setSent] = useState('');
  const running = Boolean(net.data?.sites.some((s) => s.stops.some((d) => d.info?.updateStage)));
  useEffect(() => setFast(running), [running]);
  const reload = async () => { await Promise.all([net.reload(), fw.reload(), jobs.reload()]); };
  const error = net.error || fw.error || jobs.error;
  if (!net.data || !fw.data) return <Page><Waiting error={error} onRetry={() => void reload()} /></Page>;
  const latest = new Map(fw.data.firmware.filter((f) => f.latest).map((f) => [f.typeKey, f]));
  const rows = net.data.sites.flatMap((s) => s.stops).sort((a, b) => Number(Boolean(b.info?.updateTo)) - Number(Boolean(a.info?.updateTo)) || a.name.localeCompare(b.name));
  const eligible = rows.filter((d) => d.info?.updateTo && !d.info.updateStage).length;
  const sendOne = async (confirm: Confirmation) => {
    const r = await push(one!.f, [one!.d.id], confirm);
    setOne(null); void reload();
    if (r.approval) navigation.navigate('Approval', { id: r.approval.id }); else if (r.update) navigation.navigate('UpdateJob', { id: r.update.id });
  };
  return (
    <Page onRefresh={reload} error={error} at={net.at}>
      {sent ? <Note>{sent}</Note> : null}
      <Button kind="primary" label={t('otaPushAll')} disabled={!eligible} onPress={() => { setSent(''); setAll(true); }} />
      <T kind="small">{eligible ? t('otaEligible', { n: eligible }) : t('otaNoneWaiting')}</T>
      <T kind="h2">{t('otaTitle')}</T>
      {rows.length ? rows.slice(0, size).map((d) => <VersionCard key={d.id} d={d} latest={latest.get(d.typeKey)} onPush={(f) => { setSent(''); setOne({ d, f }); }} onOpen={() => navigation.navigate('Device', { id: d.id, name: d.name })} />) : <Empty title={t('otaNoDevices')} />}
      {rows.length > size ? <Button label={t('loadMore')} onPress={() => setSize((s) => s + 25)} /> : null}

      <T kind="h2">{t('fwLibrary')}</T><T kind="small">{t('fwOnWebsite')}</T>
      {fw.data.firmware.length ? fw.data.firmware.slice(0, libSize).map((f) => <Card key={f.id} style={{ gap: 4 }}><T kind="bold">{`${f.typeLabel} ${ver(f.version)}`}</T>{f.latest ? <T kind="small" color="brand">{t('fwNewest')}</T> : null}<T>{f.notes}</T><T kind="small">{`${f.uploadedByName}, ${formatDateTime(f.uploadedAt)}`}</T></Card>) : <Empty title={t('fwNone')} />}
      {fw.data.firmware.length > libSize ? <Button label={t('loadMore')} say={`${t('loadMore')}: ${t('fwLibrary')}`} onPress={() => setLibSize((s) => s + 10)} /> : null}

      <T kind="h2">{t('upJobs')}</T>
      {!jobs.data ? <Waiting error={jobs.error} onRetry={() => void jobs.reload()} /> : jobs.data.updates.length ? jobs.data.updates.slice(0, jobSize).map((j) => (
        <Card key={j.id} style={{ gap: 4 }}><T kind="bold">{`${j.typeLabel} ${ver(j.version)}`}</T><T>{jobState(j)}</T><T kind="small">{`${formatDateTime(j.createdAt)} · ${j.createdByName} · ${j.reason}`}</T>
          <Button label={t('details')} say={`${t('details')}: ${j.typeLabel} ${ver(j.version)}`} onPress={() => navigation.navigate('UpdateJob', { id: j.id })} /></Card>
      )) : <Empty title={t('upNoJobs')} />}
      {jobs.data && jobs.data.updates.length > jobSize ? <Button label={t('loadMore')} say={`${t('loadMore')}: ${t('upJobs')}`} onPress={() => setJobSize((s) => s + 10)} /> : null}

      {one ? <ConfirmSheet title={t('otaPushFor', { name: one.d.name, v: one.f.version })} action={t('otaPush')} onClose={() => setOne(null)} onSend={sendOne}>
        <Row label={t('otaNow')} value={ver(one.d.info?.firmware)} /><Row label={t('otaNewest')} value={ver(one.f.version)} />
        {one.d.connectivity !== 'online' ? <Note kind="warn">{t('otaOffline')}</Note> : null}<T kind="small">{t('otaNeedsApproval')}</T>
      </ConfirmSheet> : null}
      {all ? <PushAll firmware={fw.data.firmware} onClose={() => setAll(false)} onSent={(text) => { setAll(false); setSent(text); void reload(); }} /> : null}
    </Page>
  );
}

function JobDevice({ d, onRetry }: { d: UpdateDeviceDto; onRetry: () => void }) {
  return (
    <Card style={{ gap: 6 }}>
      <T kind="bold">{d.deviceName}</T><T kind="small">{`${d.siteName}${d.test ? ` · ${t('upTest')}` : ''}`}</T>
      <T kind="bold" color={d.stage === 'failed' ? 'fault' : 'text'}>{stageText(d.stage)}</T>
      {isRunning(d.stage) ? <Progress name={d.deviceName} stage={d.stage} done={d.progress} /> : null}
      {d.detail ? <T>{d.detail}</T> : null}
      <Row label={t('upFrom')} value={ver(d.fromVersion)} />{d.endedAt ? <T kind="small">{formatDateTime(d.endedAt)}</T> : null}
      {d.stage === 'failed' ? <Button label={t('upRetry')} say={t('upRetryFor', { name: d.deviceName })} onPress={onRetry} /> : null}
    </Card>
  );
}

/** One update with the stage of every device, asked again every two seconds while it runs. */
export function UpdateJob({ route }: StackProps<'UpdateJob'>) {
  const [open, setOpen] = useState(true);
  const { data, at, error, reload } = useLoad<{ update: UpdateJobDto }>(`/updates/${encodeURIComponent(route.params.id)}`, open ? 2000 : 15_000, useIsFocused());
  const [ask, setAsk] = useState<{ what: 'release' | 'retry' | 'cancel'; deviceIds?: string[] } | null>(null);
  const u = data?.update;
  const now = u ? OPEN_STAGES.some((s) => u.counts[s] > 0) : true;
  useEffect(() => setOpen(now), [now]);
  if (!u?.devices) return <Page><Waiting error={error} onRetry={() => void reload()} /></Page>;
  const testing = u.devices.some((d) => d.test && OPEN_STAGES.includes(d.stage));
  const act = async (confirm: Confirmation) => {
    await api('POST', `/updates/${encodeURIComponent(u.id)}/${ask!.what}`, { ...(ask!.deviceIds ? { deviceIds: ask!.deviceIds } : {}), confirm });
    setAsk(null); void reload();
  };
  return (
    <Page onRefresh={reload} error={error} at={at}>
      <View><T kind="h1">{`${u.typeLabel} ${ver(u.version)}`}</T><T color="muted">{t('upBy', { name: u.createdByName, time: formatDateTime(u.createdAt), reason: u.reason })}</T></View>
      <Note>{jobState(u)}</Note>
      {u.counts.held ? <Card><T>{testing ? t('upHeldWait') : t('upHeldReady', { n: u.counts.held })}</T>
        <Button kind="primary" disabled={testing} label={t('upRelease', { n: u.counts.held })} onPress={() => setAsk({ what: 'release' })} /><Button label={t('upStop')} onPress={() => setAsk({ what: 'cancel' })} /></Card> : null}
      {u.devices.map((d) => <JobDevice key={d.deviceId} d={d} onRetry={() => setAsk({ what: 'retry', deviceIds: [d.deviceId] })} />)}
      {ask ? <ConfirmSheet title={t(`upAsk_${ask.what}`)} action={t(`upDo_${ask.what}`)} onClose={() => setAsk(null)} onSend={act} /> : null}
    </Page>
  );
}
