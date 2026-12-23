import { createPublicKey, sign, verify, type KeyObject } from 'node:crypto';

// The owner's signature on a release, shared by the app (verify) and `scripts/update.mjs` (sign).
// Node runs this file straight from the script, so it keeps to erasable TypeScript and imports
// nothing local.
//
// It sits in the release's own update file (latest.yml) and covers everything the app acts on or
// shows: version, installer name, its SHA-512 and the notes. Who can publish on GitHub but does not
// hold the owner's key cannot make an update this app takes.

export type Notes = { en: string; es: string };
export type SignedUpdate = { version: string; sha512: string; notes: Notes };

export const installerName = (version: string) => `orquel-setup-${version}.exe`;

const VERSION = /^\d{1,9}\.\d{1,9}\.\d{1,9}(-[0-9A-Za-z.-]{1,40})?$/;
const MAX_NOTES = 20_000;
// Fields the updater obeys but the signature does not cover (another package to run, admin rights)
// are refused by name: anything not listed here is not a release of ours.
const INFO_KEYS = 'version files path sha512 releaseDate releaseName releaseNotes tag orquel'.split(
  ' ',
);
const FILE_KEYS = 'url sha512 size blockMapSize'.split(' ');

const message = ({ version, sha512, notes }: SignedUpdate) =>
  Buffer.from(
    JSON.stringify([
      'orquel-update',
      1,
      version,
      installerName(version),
      sha512,
      notes.en,
      notes.es,
    ]),
  );

export function signUpdate(update: SignedUpdate, privateKey: KeyObject): string {
  if (!isUpdate(update)) throw new RangeError('bad version, hash or notes');
  return sign(null, message(update), privateKey).toString('base64');
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const only = (v: Record<string, unknown>, keys: string[]) =>
  Object.keys(v).every((k) => keys.includes(k));
const isNote = (v: unknown): v is string =>
  typeof v === 'string' && v.trim() !== '' && v.length <= MAX_NOTES;
const isUpdate = (v: { version: unknown; sha512: unknown; notes: unknown }): v is SignedUpdate =>
  typeof v.version === 'string' &&
  VERSION.test(v.version) &&
  typeof v.sha512 === 'string' &&
  /^[A-Za-z0-9+/]{86}==$/.test(v.sha512) &&
  isRecord(v.notes) &&
  isNote(v.notes['en']) &&
  isNote(v.notes['es']);

/** What a release says when `publicKey` (base64 SPKI DER) signed it, else null. */
export function verifyUpdate(info: unknown, publicKey: string): SignedUpdate | null {
  if (!publicKey || !isRecord(info) || !only(info, INFO_KEYS)) return null;
  const { files, orquel } = info;
  if (!Array.isArray(files) || files.length !== 1 || !isRecord(orquel)) return null;
  const file: unknown = files[0];
  if (!isRecord(file) || !only(file, FILE_KEYS)) return null;
  const update = { version: info['version'], sha512: file['sha512'], notes: orquel['notes'] };
  const signature = orquel['signature'];
  if (!isUpdate(update) || typeof signature !== 'string') return null;
  if (file['url'] !== installerName(update.version)) return null;
  try {
    const key = createPublicKey({
      key: Buffer.from(publicKey, 'base64'),
      format: 'der',
      type: 'spki',
    });
    if (!verify(null, message(update), key, Buffer.from(signature, 'base64'))) return null;
  } catch {
    return null;
  }
  const { en, es } = update.notes;
  return { version: update.version, sha512: update.sha512, notes: { en, es } };
}
