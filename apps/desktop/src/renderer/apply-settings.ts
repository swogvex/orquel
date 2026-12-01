import type { Settings } from '../shared/settings';

const prefersDay = matchMedia('(prefers-color-scheme: light)');

/** Mirrors settings onto <html> attributes; all visual effects live in CSS. */
export function applySettings(s: Settings) {
  const html = document.documentElement;
  const day = s.theme === 'day' || (s.theme === 'system' && prefersDay.matches);
  html.dataset['theme'] = day ? 'day' : 'night';
  html.dataset['density'] = s.density;
  html.dataset['motion'] = s.motion;
  html.dataset['tint'] = s.providerTint ? 'on' : 'off';
  // Tokens are rem-based around a 13 px body size, so the root scales every text token at once.
  html.style.fontSize = `${(s.textSize / 13) * 100}%`;
  html.lang = s.language;
}

/** Re-applies when the OS theme changes while the setting is "system". */
export function onSystemThemeChange(cb: () => void) {
  prefersDay.addEventListener('change', cb);
  return () => prefersDay.removeEventListener('change', cb);
}
