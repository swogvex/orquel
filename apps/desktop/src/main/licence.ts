import { createPublicKey, sign, verify, type KeyObject } from 'node:crypto';

// The licence key format, shared by the app (verify) and `scripts/licence.mjs` (sign). Node runs
// this file straight from the script, so it keeps to erasable TypeScript and imports nothing local.
//
// A key is self-contained: 14 bytes of facts + an Ed25519 signature over them, in Crockford base32.
// The app checks it offline with the public key it ships; only the owner's private key can sign.
// Legal protection, not DRM (docs/ai/15): the 3-PC limit is in the licence terms, not enforced.

export const LICENCE_KINDS = ['personal', 'gift'] as const;
export type LicenceKind = (typeof LICENCE_KINDS)[number];

export type Licence = {
  /** 16 hex characters, random: tells keys apart in the owner's list. */
  id: string;
  kind: LicenceKind;
  /** YYYY-MM-DD. */
  issued: string;
  /** Last day it works (YYYY-MM-DD), or null: never ends. */
  expires: string | null;
};

const VERSION = 1;
const PAYLOAD_BYTES = 14;
const SIGNATURE_BYTES = 64;
const KEY_CHARS = Math.ceil(((PAYLOAD_BYTES + SIGNATURE_BYTES) * 8) / 5);
const PREFIX = 'ORQL';
const EPOCH = Date.UTC(2026, 0, 1);
const DAY = 86_400_000;
const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

const dayOf = (date: string) => {
  const ms = Date.parse(`${date}T00:00:00Z`);
  const day = (ms - EPOCH) / DAY;
  // dateOf(day) !== date: JS rolls 2026-02-30 over to March instead of refusing it.
  if (!Number.isInteger(day) || day < 1 || day > 0xffff || dateOf(day) !== date)
    throw new RangeError(`date out of range: ${date}`);
  return day;
};
const dateOf = (day: number) => new Date(EPOCH + day * DAY).toISOString().slice(0, 10);

function toBase32(bytes: Uint8Array): string {
  let out = '';
  let bits = 0;
  let value = 0;
  for (const byte of bytes) {
    value = ((value << 8) | byte) & 0xffff;
    bits += 8;
    while (bits >= 5) {
      out += ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += ALPHABET[(value << (5 - bits)) & 31];
  return out;
}

function fromBase32(text: string): Uint8Array | null {
  const out: number[] = [];
  let bits = 0;
  let value = 0;
  for (const char of text) {
    const digit = ALPHABET.indexOf(char);
    if (digit < 0) return null;
    value = ((value << 5) | digit) & 0xfff;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  // Leftover bits must be zero padding, so each key has a single spelling.
  if ((value & ((1 << bits) - 1)) !== 0) return null;
  return Uint8Array.from(out);
}

/** Groups of four after the prefix: easy to read aloud and to compare by eye. */
const grouped = (body: string) => [PREFIX, ...(body.match(/.{1,4}/g) ?? [])].join('-');

/** A signed key for `licence`. `privateKey` is the owner's Ed25519 key (scripts/licence.mjs). */
export function signLicence(licence: Licence, privateKey: KeyObject): string {
  const payload = Buffer.alloc(PAYLOAD_BYTES);
  payload[0] = VERSION;
  payload[1] = LICENCE_KINDS.indexOf(licence.kind);
  if (!/^[0-9a-f]{16}$/.test(licence.id) || payload[1] < 0) throw new RangeError('bad licence');
  Buffer.from(licence.id, 'hex').copy(payload, 2);
  const issued = dayOf(licence.issued);
  const expires = licence.expires === null ? 0 : dayOf(licence.expires); // 0 = never
  if (expires !== 0 && expires < issued) throw new RangeError('expires before issued');
  payload.writeUInt16BE(issued, 10);
  payload.writeUInt16BE(expires, 12);
  const signature = sign(null, payload, privateKey);
  return grouped(toBase32(Buffer.concat([payload, signature])));
}

/** What a pasted key says, before checking its signature: uppercase, no spaces or dashes. */
function normalise(key: string): string | null {
  let body = key.toUpperCase().replace(/[\s-]/g, '').replace(/O/g, '0').replace(/[IL]/g, '1');
  // The prefix was rewritten too (O → 0); accept it with or without.
  if (body.length === KEY_CHARS + PREFIX.length && body.startsWith('0RQ1')) body = body.slice(4);
  return body.length === KEY_CHARS ? body : null;
}

export type Verified = { licence: Licence; expired: boolean };

/**
 * The licence in `key` when its signature matches `publicKey` (base64 SPKI DER), else null. An
 * expired licence is still returned, flagged, so the page can say so instead of "invalid".
 */
export function verifyLicence(key: string, publicKey: string, now = Date.now()): Verified | null {
  if (key.length > 400 || !publicKey) return null;
  const body = normalise(key);
  const bytes = body ? fromBase32(body) : null;
  if (!bytes || bytes.length !== PAYLOAD_BYTES + SIGNATURE_BYTES) return null;
  const payload = bytes.subarray(0, PAYLOAD_BYTES);
  const kind = LICENCE_KINDS[payload[1] ?? -1];
  if (payload[0] !== VERSION || !kind) return null;
  let ok = false;
  try {
    const keyObject = createPublicKey({
      key: Buffer.from(publicKey, 'base64'),
      format: 'der',
      type: 'spki',
    });
    ok = verify(null, payload, keyObject, bytes.subarray(PAYLOAD_BYTES));
  } catch {
    return null;
  }
  if (!ok) return null;
  const view = Buffer.from(payload);
  const expiresDay = view.readUInt16BE(12);
  const expires = expiresDay === 0 ? null : dateOf(expiresDay);
  const licence: Licence = {
    id: Buffer.from(payload.subarray(2, 10)).toString('hex'),
    kind,
    issued: dateOf(view.readUInt16BE(10)),
    expires,
  };
  // The expiry day itself still works, until midnight UTC.
  const expired = expires !== null && now >= Date.parse(`${expires}T00:00:00Z`) + DAY;
  return { licence, expired };
}

/** A key shown after activation: the prefix, the first group and the last one. */
export function maskKey(key: string): string {
  const body = normalise(key);
  if (!body) return '';
  return `${PREFIX}-${body.slice(0, 4)}-…-${body.slice(-4)}`;
}
