import { useIsFocused } from '@react-navigation/native';
import Constants from 'expo-constants';
import { useEffect, useState } from 'react';
import { Pressable, View } from 'react-native';
import { formatDateTime, formatNumber, getMetric, getType, istMonthKey, monthLabel, nextMonthKey, prevMonthKey, roleAllows, type AlertDto, type AlertsPage, type ApprovalDto, type ApprovalStatus, type AuditPage } from '@kgp/shared';
import { api, messageOf, SERVER } from '../api';
import type { StackProps, TabProps } from '../nav';
import { useLoad, useMe, useSession } from '../session';
import { t, type StringKey } from '../strings';
import { useColors } from '../theme';
import { Button, Card, Choices, Empty, Errors, Field, Note, Page, Row, Sheet, State, T, Waiting } from '../ui';
import { askPhone, canLock, lockSetting } from './Access';
import { Check } from './Device';

function problem(a: AlertDto): string {
  if (a.kind === 'offline') return t('stoppedReporting');
  if (a.kind !== 'limit') return a.message ?? a.kind;
  const type = getType(a.typeKey); const m = type && a.metric ? getMetric(type, a.metric) : undefined;
  const f = (v?: number) => (v === undefined ? '?' : `${formatNumber(v, m?.decimals ?? 1)}${m?.unit ? ` ${m.unit}` : ''}`);
  return t('valueWas', { m: m?.label ?? a.metric ?? '', d: t(a.direction ?? 'high').toLowerCase(), v: f(a.value), l: f(a.limit) });
}
export function Alerts({ navigation }: TabProps<'Alerts'>) {
  const me = useMe();
  const [status, setStatus] = useState<'active' | 'unacknowledged' | 'all'>('active');
  const [size, setSize] = useState(30);
  const { data, at, error, reload } = useLoad<AlertsPage>(`/alerts?status=${status}&pageSize=${size}`, 10_000, useIsFocused());
  const [ack, setAck] = useState<AlertDto | null>(null); const [note, setNote] = useState(''); const [errors, setErrors] = useState<string[]>([]); const [busy, setBusy] = useState(false);
  const send = async () => {
    if (note.trim().length < 3) { setErrors([t('ackMissing')]); return; }
    setBusy(true); setErrors([]);
    try { await api('POST', `/alerts/${ack!.id}/ack`, { note: note.trim() }); setAck(null); void reload(); } catch (e) { setErrors(messageOf(e)); } finally { setBusy(false); }
  };
  return (
    <Page onRefresh={reload} error={error} at={at}>
      <Choices label={t('tabAlerts')} value={status} onPick={(s) => { setStatus(s); setSize(30); }} options={[['active', t('alActive')], ['unacknowledged', t('alUnack')], ['all', t('alAll')]]} />
      {!data ? <Waiting error={error} onRetry={() => void reload()} /> : !data.alerts.length ? <Empty title={t('alNone')} /> : data.alerts.map((a) => (
        <Card key={a.id}>
          {a.resolvedAt ? <T color="muted">{t('alResolved', { time: formatDateTime(a.resolvedAt) })}</T> : <State tone={a.lifeSafety || a.kind === 'offline' ? 'fault' : 'attention'} word={t('alActive')} />}
          <T kind="bold">{problem(a)}</T><T>{`${a.deviceName} · ${a.siteName}`}</T><T kind="small">{t('alOpened', { time: formatDateTime(a.openedAt) })}</T>
          {a.ackAt ? <T kind="small">{`${t('alAckBy', { name: a.ackByName ?? '' })}${a.ackNote ? `: ${a.ackNote}` : ''}`}</T> : null}
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10 }}>
            <Button style={{ flexGrow: 1 }} label={t('openDevice')} onPress={() => navigation.navigate('Device', { id: a.deviceId, name: a.deviceName })} />
            {!a.ackAt && roleAllows(me.role, 'acknowledgeAlerts') ? <Button style={{ flexGrow: 1 }} kind="primary" label={t('acknowledge')} onPress={() => { setNote(''); setErrors([]); setAck(a); }} /> : null}
          </View>
        </Card>
      ))}
      {data && data.total > data.alerts.length && size < 100 ? <Button label={t('loadMore')} onPress={() => setSize((s) => Math.min(100, s + 35))} /> : null}
      <Sheet open={ack !== null} title={t('ackTitle')} onClose={() => setAck(null)} footer={<><Button style={{ flex: 1 }} label={t('cancel')} onPress={() => setAck(null)} /><Button style={{ flex: 1 }} kind="primary" busy={busy} label={t('acknowledge')} onPress={() => void send()} /></>}>
        {ack ? <T>{`${problem(ack)} · ${ack.deviceName}`}</T> : null}<Errors list={errors} />
        <Field label={t('ackNote')} value={note} onChangeText={setNote} multiline maxLength={500} />
      </Sheet>
    </Page>
  );
}

const TABS: ApprovalStatus[] = ['pending', 'approved', 'rejected', 'expired'];
export function Approvals({ navigation }: StackProps<'Approvals'>) {
  const c = useColors();
  const [status, setStatus] = useState<ApprovalStatus>('pending');
  const { data, at, error, reload } = useLoad<{ approvals: ApprovalDto[] }>(`/approvals?status=${status}`, 15_000, useIsFocused());
  return (
    <Page onRefresh={reload} error={error} at={at}>
      <Choices label={t('approvals')} value={status} onPick={setStatus} options={TABS.map((s) => [s, t(`ap_${s}` as StringKey)])} />
      {!data ? <Waiting error={error} onRetry={() => void reload()} /> : !data.approvals.length ? <Empty title={t('apNone')} /> : data.approvals.map((a) => (
        <Pressable key={a.id} accessibilityRole="button" onPress={() => navigation.navigate('Approval', { id: a.id })} style={({ pressed }) => ({ backgroundColor: pressed ? c.surface2 : c.surface, borderWidth: 1, borderColor: c.line, borderRadius: 4, padding: 14, gap: 4 })}>
          <T kind="bold">{a.title}</T><T kind="small">{t('apBy', { name: a.requestedByName, time: formatDateTime(a.requestedAt) })}</T>{a.mayDecide ? <T kind="bold" color="brand">{t('yourTurn')}</T> : null}
        </Pressable>
      ))}
    </Page>
  );
}
export function Approval({ route }: StackProps<'Approval'>) {
  const { data, at, error, reload } = useLoad<{ approval: ApprovalDto }>(`/approvals/${encodeURIComponent(route.params.id)}`, 15_000, useIsFocused());
  const [ask, setAsk] = useState<'approve' | 'reject' | null>(null); const [text, setText] = useState(''); const [errors, setErrors] = useState<string[]>([]); const [busy, setBusy] = useState(false);
  if (!data) return <Page><Waiting error={error} onRetry={() => void reload()} /></Page>;
  const a = data.approval;
  const open = (w: 'approve' | 'reject') => { setText(''); setErrors([]); setAsk(w); };
  const send = async () => {
    if (ask === 'approve' ? !text : text.trim().length < 3) { setErrors([t(ask === 'approve' ? 'passwordMissing' : 'reasonMissing')]); return; }
    setBusy(true); setErrors([]);
    try { await api('POST', `/approvals/${encodeURIComponent(a.id)}/${ask}`, ask === 'approve' ? { password: text } : { reason: text.trim() }); setAsk(null); }
    catch (e) { setErrors(messageOf(e)); if (ask === 'approve') setText(''); } finally { setBusy(false); void reload(); }
  };
  const word = t(`ap_${a.status}` as StringKey);
  return (
    <Page onRefresh={reload} error={error} at={at}>
      <View><T kind="h1">{a.title}</T><T color="muted">{a.kindLabel}</T></View>
      <Note kind={a.status === 'pending' || (a.status === 'approved' && a.outcome !== 'failed') ? 'info' : a.outcome === 'failed' ? 'error' : 'warn'}>
        {a.status === 'pending' ? `${t('apUntil', { time: formatDateTime(a.expiresAt) })}${a.whyNot ? `. ${a.whyNot}` : ''}` : a.status === 'expired' ? t('apExpiredText') : `${t('apDecided', { word, name: a.decidedByName ?? '', time: a.decidedAt ? formatDateTime(a.decidedAt) : '' })}. ${a.outcomeText ?? a.decisionNote ?? ''}`}
      </Note>
      <Card title={t('details')}>{a.details.map((x) => <Row key={x.label} label={x.label} value={x.value} />)}<Row label={t('reason')} value={a.reason} /><T kind="small">{t('apBy', { name: a.requestedByName, time: formatDateTime(a.requestedAt) })}</T></Card>
      {a.mayDecide ? <View style={{ flexDirection: 'row', gap: 10 }}><Button style={{ flex: 1 }} kind="danger" label={t('reject')} onPress={() => open('reject')} /><Button style={{ flex: 1 }} kind="primary" label={t('approve')} onPress={() => open('approve')} /></View> : null}
      <Sheet open={ask !== null} title={`${t(ask ?? 'approve')}: ${a.title}`} onClose={() => setAsk(null)} footer={<><Button style={{ flex: 1 }} label={t('cancel')} onPress={() => setAsk(null)} /><Button style={{ flex: 1 }} kind={ask === 'reject' ? 'danger' : 'primary'} busy={busy} label={t(ask ?? 'approve')} onPress={() => void send()} /></>}>
        <Errors list={errors} />
        {ask === 'approve' ? <Field label={t('yourPassword')} secret value={text} onChangeText={setText} autoCapitalize="none" /> : <Field label={t('rejectWhy')} value={text} onChangeText={setText} maxLength={200} multiline />}
      </Sheet>
    </Page>
  );
}

export function Audit() {
  const thisMonth = istMonthKey(new Date());
  const [month, setMonth] = useState(thisMonth); const [text, setText] = useState(''); const [q, setQ] = useState(''); const [size, setSize] = useState(50);
  useEffect(() => { const id = setTimeout(() => setQ(text.trim()), 350); return () => clearTimeout(id); }, [text]);
  const { data, at, error, reload } = useLoad<AuditPage>(`/manage/audit?month=${month}&pageSize=${size}${q ? `&q=${encodeURIComponent(q)}` : ''}`, 0, useIsFocused());
  return (
    <Page onRefresh={reload} error={error} at={at}>
      <T kind="h2">{monthLabel(month)}</T>
      <View style={{ flexDirection: 'row', gap: 10 }}><Button style={{ flex: 1 }} label={t('older')} onPress={() => setMonth(prevMonthKey(month))} /><Button style={{ flex: 1 }} label={t('newer')} disabled={month >= thisMonth} onPress={() => setMonth(nextMonthKey(month))} /></View>
      <Field label={t('auSearch')} value={text} onChangeText={setText} autoCapitalize="none" />
      {data?.truncated ? <Note kind="warn">{t('auTruncated')}</Note> : null}
      {!data ? <Waiting error={error} onRetry={() => void reload()} /> : !data.entries.length ? <Empty title={t('auNone')} /> : data.entries.map((e) => (
        <Card key={e.id} style={{ gap: 2, padding: 12 }}><T kind="bold">{`${e.action} · ${t(`r_${e.result}` as StringKey)}`}</T><T>{[e.userName, e.deviceName].filter(Boolean).join(' · ')}</T>{e.reason ? <T>{e.reason}</T> : null}{e.detail ? <T kind="small">{e.detail}</T> : null}<T kind="small">{formatDateTime(e.at)}</T></Card>
      ))}
      {data && data.total > data.entries.length && size < 200 ? <Button label={t('loadMore')} onPress={() => setSize((s) => s + 50)} /> : null}
    </Page>
  );
}

export function More({ navigation }: TabProps<'More'>) {
  const me = useMe(); const { signOut } = useSession();
  const [lock, setLock] = useState<boolean | null>(null); const [able, setAble] = useState(false); const [errors, setErrors] = useState<string[]>([]); const [busy, setBusy] = useState(false);
  useEffect(() => { void canLock().then(setAble); void lockSetting.get(me.id).then((v) => setLock(v === 'on')); }, [me.id]);
  // Turning it on or off both need the phone's owner.
  const change = async () => { if (await askPhone()) { await lockSetting.set(me.id, !lock); setLock(!lock); } };
  return (
    <Page>
      <Card><T kind="small">{t('signedInAs')}</T><T kind="h2">{me.name}</T><T>{me.email}</T><Row label={t('role')} value={me.role} /></Card>
      <Button label={t('approvals')} onPress={() => navigation.navigate('Approvals')} />
      {me.features.ota && roleAllows(me.role, 'ota') ? <Button label={t('otaMenu')} onPress={() => navigation.navigate('Updates')} /> : null}
      {roleAllows(me.role, 'viewAudit') ? <Button label={t('audit')} onPress={() => navigation.navigate('Audit')} /> : null}
      {able && lock !== null ? <Card><Check on={lock} label={t('lockSetting')} onPress={() => void change()} /><T kind="small">{t('lockAskText')}</T></Card> : null}
      <T kind="small">{t('website')}</T><Errors list={errors} />
      <Button kind="danger" label={t('signOut')} busy={busy} onPress={() => { setBusy(true); void signOut().catch((e: unknown) => { setErrors(messageOf(e)); setBusy(false); }); }} />
      <T kind="small">{`${t('version')} ${Constants.expoConfig?.version ?? ''}${SERVER ? ` · ${SERVER.replace('https://', '')}` : ''}`}</T>
    </Page>
  );
}
