import { resources, type Language } from '@orquel/i18n';
import { IntlMessageFormat } from 'intl-messageformat';

/** Text for what main draws itself (tray menu, Windows notifications), from the same locale files. */
export function translate(lang: Language, key: string, values?: Record<string, string | number>) {
  const message = key
    .split('.')
    .reduce<unknown>(
      (node, part) =>
        node && typeof node === 'object' ? (node as Record<string, unknown>)[part] : undefined,
      resources[lang].translation,
    );
  if (typeof message !== 'string') return key;
  return String(new IntlMessageFormat(message, lang).format(values));
}
