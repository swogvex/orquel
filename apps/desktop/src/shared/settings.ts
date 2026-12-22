// User settings shared by main (storage + validation) and renderer (types + defaults).
// shortcut: hand-written validation, move to zod in packages/ipc-contract when that package lands.

export const SECTIONS = [
  'conversations',
  'projects',
  'tasks',
  'browser',
  'files',
  'skills',
  'usage',
  'approvals',
  'settings',
] as const;

const CHOICES = {
  theme: ['night', 'day', 'system'],
  density: ['compact', 'comfortable'],
  textSize: [12, 13, 14, 16],
  motion: ['system', 'reduce', 'full'],
  providerTint: [true, false],
  priceHints: [true, false],
  notifyDone: [true, false],
  notifyApproval: [true, false],
  notifyFailed: [true, false],
  notifyCap: [true, false],
  notifySound: [true, false],
  lock: [false, true],
  lockMinutes: [5, 15, 30, 60],
  autoUpdate: [true, false],
  language: ['en', 'es'],
  section: SECTIONS,
} as const;

type Choices = typeof CHOICES;
export type Settings = { -readonly [K in keyof Choices]: Choices[K][number] };
export type SettingsPatch = Partial<Settings>;
export type Section = Settings['section'];

/** `language` has no fixed default: main fills it from the system locale. */
export const DEFAULTS: Omit<Settings, 'language'> = {
  theme: 'night',
  density: 'compact',
  textSize: 13,
  motion: 'system',
  providerTint: true,
  priceHints: true,
  notifyDone: true,
  notifyApproval: true,
  notifyFailed: true,
  notifyCap: true,
  notifySound: false,
  lock: false,
  lockMinutes: 15,
  autoUpdate: true,
  section: 'conversations',
};

const isKey = (key: string): key is keyof Settings => Object.hasOwn(CHOICES, key);
const isValid = (key: keyof Settings, value: unknown) =>
  (CHOICES[key] as readonly unknown[]).includes(value);
const isRecord = (raw: unknown): raw is Record<string, unknown> =>
  typeof raw === 'object' && raw !== null && !Array.isArray(raw);

/** Strict check for data crossing IPC: only known keys with allowed values, else null. */
export function parsePatch(raw: unknown): SettingsPatch | null {
  if (!isRecord(raw)) return null;
  const entries = Object.entries(raw);
  if (entries.length === 0) return null;
  for (const [key, value] of entries) if (!isKey(key) || !isValid(key, value)) return null;
  return raw as SettingsPatch;
}

/** Lenient load from disk: keeps every valid field, drops the rest, so one bad value loses nothing else. */
export function loadSettings(raw: unknown, language: Settings['language']): Settings {
  const out: Settings = { ...DEFAULTS, language };
  if (!isRecord(raw)) return out;
  for (const [key, value] of Object.entries(raw)) {
    if (isKey(key) && isValid(key, value)) Object.assign(out, { [key]: value });
  }
  return out;
}
