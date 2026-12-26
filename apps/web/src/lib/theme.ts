export type ThemeChoice = 'system' | 'light' | 'dark';
const KEY = 'kgp-theme';

/** White (light) unless the person has chosen dark with the theme button; the device's setting is not followed. */
export function storedTheme(): ThemeChoice {
  const v = localStorage.getItem(KEY);
  return v === 'dark' ? 'dark' : 'light';
}

export function effectiveTheme(choice: ThemeChoice): 'light' | 'dark' {
  if (choice !== 'system') return choice;
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

export function applyTheme(choice: ThemeChoice) {
  const eff = effectiveTheme(choice);
  document.documentElement.dataset.theme = eff;
  // The page sets one colour per system theme for the first paint; after that the chosen theme wins.
  document.querySelectorAll('meta[name="theme-color"]').forEach((m) => { m.removeAttribute('media'); m.setAttribute('content', eff === 'dark' ? '#0E1716' : '#FFFFFF'); });
}

export function saveTheme(choice: ThemeChoice) {
  if (choice === 'system') localStorage.removeItem(KEY);
  else localStorage.setItem(KEY, choice);
  applyTheme(choice);
}
