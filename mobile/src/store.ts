import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';
/** Small settings of this phone. Never a password or a session. */
export async function remember(key: string, value: string): Promise<void> {
  if (Platform.OS === 'web') { try { localStorage.setItem(key, value); } catch { /* private window */ } return; }
  await SecureStore.setItemAsync(key, value);
}
export async function recall(key: string): Promise<string | null> {
  if (Platform.OS === 'web') { try { return localStorage.getItem(key); } catch { return null; } }
  return SecureStore.getItemAsync(key).catch(() => null);
}
