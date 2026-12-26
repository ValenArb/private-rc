import { load, save } from './storage';

export type ThemeChoice = 'system' | 'light' | 'dark';

const systemDark = () => matchMedia('(prefers-color-scheme: dark)');

export function getTheme(): ThemeChoice {
  const value = load('theme');
  return value === 'light' || value === 'dark' ? value : 'system';
}

function apply(): void {
  const choice = getTheme();
  const dark = choice === 'dark' || (choice === 'system' && systemDark().matches);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', dark ? '#0e1514' : '#eef1f0');
}

export function setTheme(choice: ThemeChoice): void {
  save('theme', choice === 'system' ? null : choice);
  apply();
}

export function watchSystemTheme(): void {
  systemDark().addEventListener('change', apply);
}
