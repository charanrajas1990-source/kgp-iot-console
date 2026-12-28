import { useState, type ReactNode } from 'react';
import { ActivityIndicator, KeyboardAvoidingView, Modal, Platform, Pressable, RefreshControl, ScrollView, StyleSheet, Text, TextInput, View, type StyleProp, type TextInputProps, type TextProps, type TextStyle, type ViewStyle } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import Svg, { Path, Rect } from 'react-native-svg';
import { formatTime } from '@kgp/shared';
import { MARK, type Tone } from './device';
import { t } from './strings';
import { F, useColors, type Colors } from './theme';

export function T({ kind = 'body', color, style, ...p }: TextProps & { kind?: 'body' | 'small' | 'bold' | 'h1' | 'h2' | 'big'; color?: keyof Colors; style?: StyleProp<TextStyle> }) {
  const c = useColors();
  const head = kind === 'h1' || kind === 'h2';
  return <Text {...(head ? { accessibilityRole: 'header' as const } : {})} {...p} style={[text[kind], { color: c[color ?? (kind === 'small' ? 'muted' : 'text')] }, style]} />;
}
const text = StyleSheet.create({
  body: { fontFamily: F.body, fontSize: 16, lineHeight: 23 }, small: { fontFamily: F.body, fontSize: 14, lineHeight: 20 }, bold: { fontFamily: F.bold, fontSize: 16, lineHeight: 23 },
  h1: { fontFamily: F.display, fontSize: 28, lineHeight: 34 }, h2: { fontFamily: F.display, fontSize: 20, lineHeight: 26 }, big: { fontFamily: F.display, fontSize: 30, lineHeight: 36 },
});

export function Card({ children, style, title }: { children: ReactNode; style?: StyleProp<ViewStyle>; title?: string }) {
  const c = useColors();
  return <View style={[{ backgroundColor: c.surface, borderColor: c.line, borderWidth: 1, borderRadius: 4, padding: 16, gap: 10 }, style]}>{title ? <T kind="h2">{title}</T> : null}{children}</View>;
}

export function Button({ label, onPress, kind = 'plain', disabled, busy, style, hint, say }: { label: string; /** What a screen reader says when the label alone is not clear. */ say?: string; onPress: () => void; kind?: 'plain' | 'primary' | 'danger'; disabled?: boolean; busy?: boolean; style?: StyleProp<ViewStyle>; hint?: string }) {
  const c = useColors();
  const off = Boolean(disabled || busy);
  const bg = kind === 'primary' ? c.brand : c.surface;
  const ink = kind === 'primary' ? c.brandInk : kind === 'danger' ? c.fault : c.text;
  return (
    <Pressable accessibilityRole="button" accessibilityState={{ disabled: off, busy: Boolean(busy) }} accessibilityHint={hint} {...(say ? { accessibilityLabel: say } : {})} disabled={off} onPress={onPress}
      style={({ pressed }) => [{ minHeight: 48, borderRadius: 4, borderWidth: 1, borderColor: kind === 'primary' ? c.brand : kind === 'danger' ? c.fault : c.lineStrong, backgroundColor: pressed && kind !== 'primary' ? c.surface2 : bg, paddingHorizontal: 16, paddingVertical: 8, alignItems: 'center', justifyContent: 'center', flexDirection: 'row', gap: 8, opacity: off ? 0.5 : pressed ? 0.85 : 1 }, style]}>
      {busy ? <ActivityIndicator color={ink} /> : null}
      <Text style={[text.bold, { color: ink, textAlign: 'center' }]}>{label}</Text>
    </Pressable>
  );
}

export function Field({ label, hint, secret, ...p }: TextInputProps & { label: string; hint?: string; secret?: boolean }) {
  const c = useColors();
  const [show, setShow] = useState(false);
  const [focus, setFocus] = useState(false);
  return (
    <View style={{ gap: 6 }}>
      <T kind="bold">{label}</T>
      <View style={{ flexDirection: 'row', alignItems: 'center', borderWidth: focus ? 2 : 1, padding: focus ? 0 : 1, borderColor: focus ? c.brand : c.lineStrong, borderRadius: 4, backgroundColor: c.surface }}>
        <TextInput {...p} accessibilityLabel={label} accessibilityHint={hint} placeholderTextColor={c.muted} secureTextEntry={Boolean(secret) && !show} autoCorrect={false} onFocus={() => setFocus(true)} onBlur={() => setFocus(false)}
          style={[{ flex: 1, minWidth: 0, minHeight: p.multiline ? 72 : 46, paddingHorizontal: 12, paddingVertical: 10, color: c.text, fontFamily: F.body, fontSize: 17, textAlignVertical: p.multiline ? 'top' : 'center' }, Platform.OS === 'web' ? { outlineWidth: 0 } as TextStyle : null]} />
        {secret ? <Pressable accessibilityRole="button" accessibilityLabel={t(show ? 'hidePassword' : 'showPassword')} onPress={() => setShow(!show)} style={{ width: 48, height: 46, alignItems: 'center', justifyContent: 'center' }}><Icon name={show ? 'eyeOff' : 'eye'} color={c.muted} /></Pressable> : null}
      </View>
      {hint ? <T kind="small">{hint}</T> : null}
    </View>
  );
}

export function Note({ kind = 'info', children }: { kind?: 'info' | 'warn' | 'error'; children: ReactNode }) {
  const c = useColors();
  const [bg, edge] = kind === 'error' ? [c.faultWash, c.fault] : kind === 'warn' ? [c.attentionWash, c.attention] : [c.brandWash, c.brand];
  return <View accessibilityRole={kind === 'info' ? undefined : 'alert'} accessibilityLiveRegion="polite" style={{ backgroundColor: bg, borderColor: edge, borderWidth: 1, borderRadius: 4, padding: 12, gap: 6 }}>{typeof children === 'string' ? <T>{children}</T> : children}</View>;
}
export const Errors = ({ list }: { list: string[] }) => (list.length ? <Note kind="error">{list.join('\n')}</Note> : null);

export function State({ tone, word }: { tone: Tone; word: string }) {
  const c = useColors();
  const col = { online: c.normal, attention: c.attention, fault: c.fault, never: c.offline }[tone];
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
      <View style={{ width: 18, height: 18, borderRadius: tone === 'online' ? 9 : 3, backgroundColor: tone === 'never' ? 'transparent' : col, borderWidth: 2, borderColor: col, alignItems: 'center', justifyContent: 'center' }}>
        {MARK[tone] ? <Text allowFontScaling={false} style={{ color: tone === 'never' ? col : c.surface, fontFamily: F.bold, fontSize: 12, lineHeight: 14 }}>{MARK[tone]}</Text> : null}
      </View>
      <Text style={[text.bold, { color: col }]}>{word}</Text>
    </View>
  );
}

export function Row({ label, value }: { label: string; value: string }) {
  const long = value.length > 60;
  return <View accessible style={long ? { gap: 2 } : { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', columnGap: 16 }}><T color="muted">{label}</T><T style={long ? null : { flexShrink: 1, textAlign: 'right' }}>{value}</T></View>;
}

export function Choices<K extends string>({ label, value, options, onPick }: { label: string; value: K; options: [K, string][]; onPick: (k: K) => void }) {
  const c = useColors();
  return (
    <View accessibilityLabel={label} style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
      {options.map(([k, l]) => {
        const on = k === value;
        return <Pressable key={k || '-'} accessibilityRole="button" accessibilityState={{ selected: on }} aria-pressed={on} onPress={() => onPick(k)} style={{ minHeight: 44, paddingHorizontal: 14, paddingVertical: 8, borderRadius: 4, borderWidth: 1, borderColor: on ? c.brand : c.lineStrong, backgroundColor: on ? c.brand : c.surface, justifyContent: 'center' }}><Text style={[text.bold, { color: on ? c.brandInk : c.text }]}>{l}</Text></Pressable>;
      })}
    </View>
  );
}

/** A panel from the bottom for a question or a form. */
export function Sheet({ open, title, onClose, children, footer }: { open: boolean; title: string; onClose: () => void; children: ReactNode; footer?: ReactNode }) {
  const c = useColors();
  return (
    <Modal visible={open} transparent animationType="fade" onRequestClose={onClose} supportedOrientations={['portrait', 'landscape']}>
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : 'height'} style={{ flex: 1, justifyContent: 'flex-end', backgroundColor: 'rgba(5,15,14,0.55)' }}>
        <Pressable accessibilityLabel={t('close')} style={{ flex: 1 }} onPress={onClose} />
        <SafeAreaView edges={['bottom']} accessibilityViewIsModal style={{ backgroundColor: c.surface, maxHeight: '88%', width: '100%', maxWidth: 640, alignSelf: 'center', borderTopLeftRadius: 8, borderTopRightRadius: 8 }}>
          <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ padding: 20, gap: 14 }}><T kind="h2">{title}</T>{children}</ScrollView>
          {footer ? <View style={{ flexDirection: 'row', gap: 10, padding: 16, borderTopWidth: 1, borderColor: c.line }}>{footer}</View> : null}
        </SafeAreaView>
      </KeyboardAvoidingView>
    </Modal>
  );
}

export function Page({ children, onRefresh, error, at }: { children: ReactNode; onRefresh?: () => Promise<void>; error?: string; at?: Date | null }) {
  const c = useColors();
  const [busy, setBusy] = useState(false);
  return (
    <ScrollView style={{ backgroundColor: c.bg }} keyboardShouldPersistTaps="handled" contentContainerStyle={{ padding: 16, gap: 14, width: '100%', maxWidth: 760, alignSelf: 'center' }}
      {...(onRefresh ? { refreshControl: <RefreshControl refreshing={busy} tintColor={c.brand} colors={[c.brand]} onRefresh={() => { setBusy(true); void onRefresh().finally(() => setBusy(false)); }} /> } : {})}>
      <Stale error={error} at={at} />{children}
    </ScrollView>
  );
}
/** Old values are never shown as if they were new. */
export const Stale = ({ error, at }: { error?: string | undefined; at?: Date | null | undefined }) => (error && at ? <Note kind="warn">{`${t('staleSince', { time: formatTime(at) })} ${error}`}</Note> : null);
export function Waiting({ error, onRetry }: { error: string; onRetry: () => void }) {
  const c = useColors();
  return error ? <View style={{ gap: 12 }}><Note kind="error">{error}</Note><Button label={t('retry')} onPress={onRetry} /></View> : <View style={{ padding: 40 }}><ActivityIndicator accessibilityLabel={t('loading')} size="large" color={c.brand} /></View>;
}
export const Empty = ({ title, hint }: { title: string; hint?: string }) => <View style={{ paddingVertical: 28, alignItems: 'center', gap: 4 }}><T kind="bold" style={{ textAlign: 'center' }}>{title}</T>{hint ? <T kind="small" style={{ textAlign: 'center' }}>{hint}</T> : null}</View>;

const PATHS = {
  home: 'M4 11 12 4l8 7M6 9.5V20h12V9.5', devices: 'M4 5h16v5H4zM4 14h16v5H4zM7.5 7.5h.01M7.5 16.5h.01', map: 'M12 21s7-6.2 7-11.5A7 7 0 0 0 5 9.500C5 14.800 12 21 12 21zM12 12a2.500 2.500 0 1 0 0-5 2.500 2.500 0 0 0 0 5z', bell: 'M6 10a6 6 0 0 1 12 0c0 6 2 7 2 7H4s2-1 2-7M10 20.500h4', more: 'M4 7h16M4 12h16M4 17h16',
  eye: 'M2.500 12S6 5.500 12 5.500 21.500 12 21.500 12 18 18.500 12 18.500 2.500 12 2.500 12zM12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z', eyeOff: 'M2.500 12S6 5.500 12 5.500 21.500 12 21.500 12 18 18.500 12 18.500 2.500 12 2.500 12zM4 4l16 16', next: 'M9 5l7 7-7 7',
} as const;
export type IconName = keyof typeof PATHS;
export const Icon = ({ name, color, size = 24 }: { name: IconName; color: string; size?: number }) => <Svg width={size} height={size} viewBox="0 0 24 24"><Path d={PATHS[name]} fill="none" stroke={color} strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" /></Svg>;
/** The client's logo mark, the same paths as on the website (apps/web/src/components/logo-paths.mjs). */
export const Logo = ({ size = 48 }: { size?: number }) => (
  <Svg width={size} height={size} viewBox="0 0 32 32"><Rect width={32} height={32} rx={7} fill="#FFFFFF" /><Path transform="translate(-22.187 2.24) scale(0.046174)" d="M915 67A249.5 249.5 0 0 1 1066 253L1035 255A218.5 218.5 0 0 0 906 96ZM1031 345A50 50 0 1 1 1075 345V307L1053 289 1031 307ZM574 341A249.5 249.5 0 0 0 739 534L748 504A218.5 218.5 0 0 1 606 341V320H574ZM545 292H633V301A44 44 0 0 1 545 301ZM541 282.5H637A7.5 7.5 0 0 1 637 297.5H541A7.5 7.5 0 0 1 541 282.5ZM559.5 290V244A7.5 7.5 0 0 1 574.5 244V290ZM603.5 290V244A7.5 7.5 0 0 1 618.5 244V290Z" fill="#1F3B6E" /><Path transform="translate(-22.187 2.24) scale(0.046174)" d="M873 54A249.5 249.5 0 0 0 592 197A15.5 15.5 0 0 0 620 209A218.5 218.5 0 0 1 853 82ZM1056 381A249.5 249.5 0 0 1 781 545L802 516A218.5 218.5 0 0 0 1027 371A15.5 15.5 0 0 1 1056 381ZM907 35 835 271 960 269 749 560 816 339H697Z" fill="#3B7DEB" /></Svg>
);
