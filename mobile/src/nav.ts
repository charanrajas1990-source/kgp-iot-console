import type { BottomTabScreenProps } from '@react-navigation/bottom-tabs';
import type { CompositeScreenProps, NavigatorScreenParams } from '@react-navigation/native';
import type { NativeStackNavigationProp, NativeStackScreenProps } from '@react-navigation/native-stack';
import type { Filters } from './screens/Fleet';
export type Tabs = { Overview: undefined; Devices: Filters | undefined; Map: undefined; Alerts: undefined; More: undefined };
export type Stack = { Tabs: NavigatorScreenParams<Tabs> | undefined; Device: { id: string; name: string }; Approvals: undefined; Approval: { id: string }; Audit: undefined; Updates: undefined; UpdateJob: { id: string } };
export type Nav = NativeStackNavigationProp<Stack>;
export type StackProps<K extends keyof Stack> = NativeStackScreenProps<Stack, K>;
export type TabProps<K extends keyof Tabs> = CompositeScreenProps<BottomTabScreenProps<Tabs, K>, NativeStackScreenProps<Stack>>;
