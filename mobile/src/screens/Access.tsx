import * as Local from 'expo-local-authentication';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { AppState, KeyboardAvoidingView, Platform, ScrollView, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import type { Me } from '@kgp/shared';
import { api, messageOf } from '../api';
import { useSession } from '../session';
import { recall, remember } from '../store';
import { t } from '../strings';
import { useColors } from '../theme';
import { Button, Errors, Field, Logo, Note, T } from '../ui';

export function Plain({ children }: { children: ReactNode }) {
  const c = useColors();
  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: c.bg }}>
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={{ flex: 1 }}>
        <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ flexGrow: 1, justifyContent: 'center', padding: 24, gap: 18, width: '100%', maxWidth: 460, alignSelf: 'center' }}>
          <View style={{ flexDirection: 'row', gap: 12, alignItems: 'center' }}><Logo /><View><T kind="h2">{t('appName')}</T><T kind="small">{t('appSub')}</T></View></View>
          {children}
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

export function SignIn() {
  const { signedIn } = useSession();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [challenge, setChallenge] = useState('');
  const [code, setCode] = useState('');
  const [errors, setErrors] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const run = async (f: () => Promise<void>, after: () => void) => {
    if (busy) return;
    setBusy(true); setErrors([]);
    try { await f(); } catch (e) { setErrors(messageOf(e)); after(); } finally { setBusy(false); }
  };
  const login = () => {
    if (!email.trim() || !password) { setErrors([t('loginMissing')]); return; }
    void run(async () => {
      const r = await api<Me | { code: 'SECOND_STEP'; challenge: string }>('POST', '/auth/login', { email: email.trim(), password });
      setPassword('');
      if ('challenge' in r) setChallenge(r.challenge); else signedIn(r);
    }, () => setPassword(''));
  };
  const check = () => {
    const digits = code.replace(/\s/g, '');
    if (!/^\d{6}$/.test(digits)) { setErrors([t('codeMissing')]); return; }
    void run(async () => signedIn(await api<Me>('POST', '/auth/login/second-step', { challenge, code: digits })), () => setCode(''));
  };
  if (challenge) return (
    <Plain>
      <T kind="h1">{t('codeTitle')}</T><T>{t('codeIntro')}</T><Errors list={errors} />
      <Field label={t('codeLabel')} value={code} onChangeText={setCode} keyboardType="number-pad" autoComplete="one-time-code" textContentType="oneTimeCode" maxLength={7} autoFocus onSubmitEditing={check} />
      <Button kind="primary" label={t('codeCheck')} busy={busy} onPress={check} />
      <Button label={t('startAgain')} onPress={() => { setChallenge(''); setCode(''); setErrors([]); }} />
    </Plain>
  );
  return (
    <Plain>
      <T kind="h1">{t('signIn')}</T><Errors list={errors} />
      <Field label={t('email')} value={email} onChangeText={setEmail} keyboardType="email-address" autoCapitalize="none" autoComplete="username" textContentType="username" />
      <Field label={t('password')} secret value={password} onChangeText={setPassword} autoCapitalize="none" autoComplete="current-password" textContentType="password" onSubmitEditing={login} />
      <Button kind="primary" label={busy ? t('signingIn') : t('signIn')} busy={busy} onPress={login} />
    </Plain>
  );
}

export function ChangePassword() {
  const { signedIn, signOut } = useSession();
  const [cur, setCur] = useState(''); const [a, setA] = useState(''); const [b, setB] = useState('');
  const [errors, setErrors] = useState<string[]>([]); const [busy, setBusy] = useState(false);
  const save = async () => {
    if (!cur || !a) { setErrors([t('passwordMissing')]); return; }
    if (a !== b) { setErrors([t('passwordsDiffer')]); return; }
    setBusy(true); setErrors([]);
    try { signedIn(await api<Me>('POST', '/auth/change-password', { currentPassword: cur, newPassword: a })); } catch (e) { setErrors(messageOf(e)); } finally { setBusy(false); }
  };
  return (
    <Plain>
      <T kind="h1">{t('changeTitle')}</T><T>{t('changeIntro')}</T><Errors list={errors} />
      <Field label={t('currentPassword')} secret value={cur} onChangeText={setCur} autoCapitalize="none" />
      <Field label={t('newPassword')} secret value={a} onChangeText={setA} autoCapitalize="none" autoComplete="new-password" />
      <Field label={t('newPasswordAgain')} secret value={b} onChangeText={setB} autoCapitalize="none" autoComplete="new-password" />
      <Button kind="primary" label={t('savePassword')} busy={busy} onPress={() => void save()} />
      <Button label={t('signOut')} onPress={() => void signOut().catch((e: unknown) => setErrors(messageOf(e)))} />
    </Plain>
  );
}
export function NeedsTwoStep() {
  const { check, signOut } = useSession();
  return <Plain><T kind="h1">{t('twoStepTitle')}</T><Note>{t('twoStepText')}</Note><Button kind="primary" label={t('retry')} onPress={check} /><Button label={t('signOut')} onPress={() => void signOut().catch(() => undefined)} /></Plain>;
}

// ---------- Fingerprint or face unlock (MOB-11) ----------
const keyFor = (id: string) => `kgp.lock.${id.replace(/[^\w.-]/g, '_')}`;
export const lockSetting = { get: async (id: string) => recall(keyFor(id)), set: (id: string, on: boolean) => remember(keyFor(id), on ? 'on' : 'off') };
export const canLock = async () => Platform.OS !== 'web' && (await Local.getEnrolledLevelAsync()) !== Local.SecurityLevel.NONE;
export const askPhone = async () => (await Local.authenticateAsync({ promptMessage: t('lockReason'), cancelLabel: t('cancel') })).success;
/** Left for longer than this, the app asks again. */
const AWAY_MS = 60_000;

/** Hides everything until the phone has recognised its owner. A new sign-in with the password counts as recognised. */
export function Lock({ children }: { children: ReactNode }) {
  const { me, fresh, signOut } = useSession();
  const c = useColors();
  const id = me!.id;
  const [state, setState] = useState<'checking' | 'locked' | 'open'>(fresh ? 'open' : 'checking');
  const [offer, setOffer] = useState(false);
  const [errors, setErrors] = useState<string[]>([]);
  const left = useRef<number | null>(null);
  const asking = useRef(false);
  const unlock = async () => {
    if (asking.current) return;
    asking.current = true;
    try { if (await askPhone()) setState('open'); } finally { asking.current = false; }
  };
  useEffect(() => {
    void (async () => {
      const set = await lockSetting.get(id);
      if (set === 'on') { if (!fresh) { setState('locked'); void unlock(); } return; }
      setState('open');
      if (set === null && await canLock()) setOffer(true);
    })();
  }, [id]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const sub = AppState.addEventListener('change', (a) => {
      if (a === 'background') left.current = Date.now();
      if (a === 'active' && left.current !== null) {
        const away = Date.now() - left.current;
        left.current = null;
        if (away > AWAY_MS) void lockSetting.get(id).then((v) => { if (v === 'on') { setState('locked'); void unlock(); } });
      }
    });
    return () => sub.remove();
  }, [id]); // eslint-disable-line react-hooks/exhaustive-deps
  if (state === 'checking') return <View style={{ flex: 1, backgroundColor: c.bg }} />;
  if (state === 'locked') return (
    <Plain><T kind="h1">{t('lockTitle')}</T><T>{t('lockText')}</T><Errors list={errors} />
      <Button kind="primary" label={t('unlock')} onPress={() => void unlock()} /><Button label={t('lockOther')} onPress={() => void signOut().catch((e: unknown) => setErrors(messageOf(e)))} /></Plain>
  );
  if (offer) return (
    <Plain><T kind="h1">{t('lockAskTitle')}</T><T>{t('lockAskText')}</T>
      <Button kind="primary" label={t('lockYes')} onPress={() => void askPhone().then(async (ok) => { if (ok) { await lockSetting.set(id, true); setOffer(false); } })} />
      <Button label={t('lockNo')} onPress={() => void lockSetting.set(id, false).then(() => setOffer(false))} /></Plain>
  );
  return children;
}
