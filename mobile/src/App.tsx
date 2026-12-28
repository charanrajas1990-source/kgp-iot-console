import { Barlow_400Regular, Barlow_500Medium, Barlow_600SemiBold, useFonts } from '@expo-google-fonts/barlow';
import { BarlowSemiCondensed_600SemiBold } from '@expo-google-fonts/barlow-semi-condensed';
import { createBottomTabNavigator } from '@react-navigation/bottom-tabs';
import { DarkTheme, DefaultTheme, NavigationContainer, type Theme } from '@react-navigation/native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import * as Splash from 'expo-splash-screen';
import { StatusBar } from 'expo-status-bar';
import { useEffect } from 'react';
import { SafeAreaProvider, useSafeAreaInsets } from 'react-native-safe-area-context';
import type { NoticesDto } from '@kgp/shared';
import type { Stack as StackMap, Tabs as TabMap } from './nav';
import { ChangePassword, Lock, NeedsTwoStep, Plain, SignIn } from './screens/Access';
import { Device } from './screens/Device';
import { Devices, Overview } from './screens/Fleet';
import { MapScreen } from './screens/Map';
import { Alerts, Approval, Approvals, Audit, More } from './screens/Office';
import { UpdateJob, Updates } from './screens/Updates';
import { SessionProvider, useLoad, useSession } from './session';
import { t } from './strings';
import { F, useColors, useIsDark } from './theme';
import { Icon, Waiting, type IconName } from './ui';

void Splash.preventAutoHideAsync().catch(() => undefined);
const Stack = createNativeStackNavigator<StackMap>();
const Tab = createBottomTabNavigator<TabMap>();

function TabsScreen() {
  const c = useColors();
  const { data } = useLoad<NoticesDto>('/notices', 20_000, true);
  const icon = (name: IconName) => ({ color }: { color: string }) => <Icon name={name} color={color} />;
  const { bottom } = useSafeAreaInsets();
  const badge = { maxWidth: 44, backgroundColor: c.fault, color: c.surface };
  return (
    <Tab.Navigator screenOptions={{ tabBarActiveTintColor: c.brand, tabBarInactiveTintColor: c.muted, tabBarStyle: { height: 60 + bottom, paddingTop: 4 }, tabBarLabelStyle: { fontFamily: F.medium, fontSize: 13, lineHeight: 18 }, headerTitleStyle: { fontFamily: F.display, fontSize: 22 }, tabBarBadgeStyle: badge }}>
      <Tab.Screen name="Overview" component={Overview} options={{ title: t('tabHome'), tabBarIcon: icon('home') }} />
      <Tab.Screen name="Devices" component={Devices} options={{ title: t('tabDevices'), tabBarIcon: icon('devices') }} />
      <Tab.Screen name="Map" component={MapScreen} options={{ title: t('tabMap'), tabBarIcon: icon('map') }} />
      <Tab.Screen name="Alerts" component={Alerts} options={{ title: t('tabAlerts'), tabBarIcon: icon('bell'), ...(data?.alertCount ? { tabBarBadge: data.alertCount > 99 ? '99+' : data.alertCount } : {}) }} />
      <Tab.Screen name="More" component={More} options={{ title: t('tabMore'), tabBarIcon: icon('more'), ...(data?.approvals.length ? { tabBarBadge: data.approvals.length } : {}) }} />
    </Tab.Navigator>
  );
}

function Root() {
  const { status, me, check } = useSession();
  const c = useColors();
  const dark = useIsDark();
  useEffect(() => { if (status !== 'loading') void Splash.hideAsync().catch(() => undefined); }, [status]);
  if (status === 'loading') return <Plain><Waiting error="" onRetry={check} /></Plain>;
  if (status === 'unreachable') return <Plain><Waiting error={t('noServer')} onRetry={check} /></Plain>;
  if (!me) return <SignIn />;
  if (me.mustChangePassword) return <ChangePassword />;
  if (me.mustSetUpTwoStep) return <NeedsTwoStep />;
  const base = dark ? DarkTheme : DefaultTheme;
  const theme: Theme = { ...base, colors: { ...base.colors, primary: c.brand, background: c.bg, card: c.surface, text: c.text, border: c.line, notification: c.fault } };
  return (
    <Lock key={me.id}>
      <NavigationContainer theme={theme} documentTitle={{ formatter: (o) => `${o?.title ?? t('appSub')} · ${t('appName')}` }}>
        <Stack.Navigator screenOptions={{ headerTitleStyle: { fontFamily: F.display, fontSize: 20 }, headerBackTitle: t('back') }}>
          <Stack.Screen name="Tabs" component={TabsScreen} options={{ headerShown: false }} />
          <Stack.Screen name="Device" component={Device} options={({ route }) => ({ title: route.params.name })} />
          <Stack.Screen name="Approvals" component={Approvals} options={{ title: t('approvals') }} />
          <Stack.Screen name="Approval" component={Approval} options={{ title: t('details') }} />
          <Stack.Screen name="Audit" component={Audit} options={{ title: t('audit') }} />
          <Stack.Screen name="Updates" component={Updates} options={{ title: t('otaMenu') }} />
          <Stack.Screen name="UpdateJob" component={UpdateJob} options={{ title: t('details') }} />
        </Stack.Navigator>
      </NavigationContainer>
    </Lock>
  );
}

export function App() {
  const [ready, failed] = useFonts({ Barlow_400Regular, Barlow_500Medium, Barlow_600SemiBold, BarlowSemiCondensed_600SemiBold });
  if (!ready && !failed) return null;
  return <SafeAreaProvider><StatusBar style="auto" /><SessionProvider><Root /></SessionProvider></SafeAreaProvider>;
}
