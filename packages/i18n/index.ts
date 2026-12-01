import en from './locales/en.json';
import es from './locales/es.json';

export const resources = { en: { translation: en }, es: { translation: es } } as const;
export type Language = keyof typeof resources;

/** System locale → UI language: any Spanish locale gets Spanish, everything else English. */
export const pickLanguage = (locale: string): Language =>
  locale.toLowerCase().startsWith('es') ? 'es' : 'en';
