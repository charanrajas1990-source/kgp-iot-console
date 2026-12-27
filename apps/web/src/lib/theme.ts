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
  // The header is the same deep teal in both themes, and so is the browser's own bar.
  document.querySelectorAll('meta[name="theme-color"]').forEach((m) => { m.removeAttribute('media'); m.setAttribute('content', '#07292A'); });
}

export function saveTheme(choice: ThemeChoice) {
  if (choice === 'system') localStorage.removeItem(KEY);
  else localStorage.setItem(KEY, choice);
  applyTheme(choice);
}
