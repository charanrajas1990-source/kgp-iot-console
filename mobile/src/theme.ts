import { useColorScheme } from 'react-native';
/** The website's colours (apps/web/src/styles.css). State colours are used only for device state, always with a word. */
const light = { bg: '#F5F8FE', surface: '#FFFFFF', surface2: '#E9F0FC', text: '#0F1C34', muted: '#43526E', line: '#D5DFEF', lineStrong: '#8093B3', brand: '#235FD0', brandInk: '#FFFFFF', brandWash: '#E3ECFD', normal: '#2F7D4A', attention: '#9A6200', fault: '#B93227', offline: '#4A5670', attentionWash: '#F6EEDC', faultWash: '#F6E3E0' };
const dark: typeof light = { bg: '#0B1426', surface: '#12203A', surface2: '#1A2B4B', text: '#E8EEFA', muted: '#A2B4D2', line: '#263A5E', lineStrong: '#6E86B0', brand: '#7FB0FF', brandInk: '#0B1426', brandWash: '#1A3157', normal: '#5CBF7E', attention: '#F0B23E', fault: '#F07A6E', offline: '#A2B4D2', attentionWash: '#2E2614', faultWash: '#34201D' };
export type Colors = typeof light;
export const useColors = (): Colors => (useColorScheme() === 'dark' ? dark : light);
export const useIsDark = () => useColorScheme() === 'dark';
export const F = { body: 'Barlow_400Regular', medium: 'Barlow_500Medium', bold: 'Barlow_600SemiBold', display: 'BarlowSemiCondensed_600SemiBold' } as const;
