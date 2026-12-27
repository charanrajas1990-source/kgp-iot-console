import { useColorScheme } from 'react-native';
/** The website's colours (apps/web/src/styles.css). State colours are used only for device state, always with a word. */
const light = { bg: '#F4F7F5', surface: '#FFFFFF', surface2: '#F0F4F2', text: '#0A1311', muted: '#3E4A47', line: '#D3DAD6', lineStrong: '#7E8B86', brand: '#0B5C5A', brandInk: '#FFFFFF', brandWash: '#E2EEEC', normal: '#2F7D4A', attention: '#9A6200', fault: '#B93227', offline: '#4A5653', attentionWash: '#F6EEDC', faultWash: '#F6E3E0' };
const dark: typeof light = { bg: '#0E1716', surface: '#15211F', surface2: '#1B2927', text: '#E6ECE9', muted: '#9AA6A2', line: '#2A3A37', lineStrong: '#6F827D', brand: '#4FB3AB', brandInk: '#0E1716', brandWash: '#17302D', normal: '#5CBF7E', attention: '#F0B23E', fault: '#F07A6E', offline: '#9AA6A2', attentionWash: '#2E2614', faultWash: '#34201D' };
export type Colors = typeof light;
export const useColors = (): Colors => (useColorScheme() === 'dark' ? dark : light);
export const useIsDark = () => useColorScheme() === 'dark';
export const F = { body: 'Barlow_400Regular', medium: 'Barlow_500Medium', bold: 'Barlow_600SemiBold', display: 'BarlowSemiCondensed_600SemiBold' } as const;
