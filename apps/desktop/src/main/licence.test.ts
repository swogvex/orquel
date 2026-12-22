import { generateKeyPairSync } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { maskKey, signLicence, verifyLicence, type Licence } from './licence';

const pair = () => {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  return {
    privateKey,
    publicKey: publicKey.export({ type: 'spki', format: 'der' }).toString('base64'),
  };
};
const owner = pair();
const gift: Licence = {
  id: '0123456789abcdef',
  kind: 'gift',
  issued: '2026-12-22',
  expires: '2027-12-21',
};
const at = (date: string) => Date.parse(`${date}T12:00:00Z`);

describe('licence keys', () => {
  it('round-trips every fact, in a key of the expected shape', () => {
    const key = signLicence(gift, owner.privateKey);
    expect(key).toMatch(/^ORQL(-[0-9A-HJKMNP-TV-Z]{1,4}){32}$/);
    expect(key.replace(/-/g, '')).toHaveLength(4 + 125);
    expect(verifyLicence(key, owner.publicKey, at('2027-01-01'))).toEqual({
      licence: gift,
      expired: false,
    });
    const forever = { ...gift, kind: 'personal' as const, expires: null };
    expect(verifyLicence(signLicence(forever, owner.privateKey), owner.publicKey)).toEqual({
      licence: forever,
      expired: false,
    });
  });

  it('reads a key pasted carelessly: lower case, spaces, O for 0, no prefix', () => {
    const key = signLicence(gift, owner.privateKey);
    const messy = `  ${key.toLowerCase().replace(/-/g, ' ').replace(/0/g, 'o')}\n`;
    expect(verifyLicence(messy, owner.publicKey, at('2027-01-01'))?.licence).toEqual(gift);
    expect(verifyLicence(key.slice(5), owner.publicKey, at('2027-01-01'))?.licence).toEqual(gift);
  });

  it('works through its last day and is flagged expired after it', () => {
    const key = signLicence(gift, owner.privateKey);
    expect(verifyLicence(key, owner.publicKey, Date.parse('2027-12-21T23:59:59Z'))?.expired).toBe(
      false,
    );
    expect(verifyLicence(key, owner.publicKey, Date.parse('2027-12-22T00:00:00Z'))?.expired).toBe(
      true,
    );
  });

  it('refuses a changed fact, another signer, a cut or padded key and no public key', () => {
    const key = signLicence(gift, owner.privateKey);
    const body = key.replace(/-/g, '').slice(4);
    // Flip one character inside the facts (an expiry pushed out, say).
    const flipped = body.slice(0, 20) + (body[20] === 'A' ? 'B' : 'A') + body.slice(21);
    expect(verifyLicence(flipped, owner.publicKey)).toBeNull();
    expect(verifyLicence(signLicence(gift, pair().privateKey), owner.publicKey)).toBeNull();
    expect(verifyLicence(body.slice(0, -1), owner.publicKey)).toBeNull();
    expect(verifyLicence(body + '0', owner.publicKey)).toBeNull();
    // The last character carries one padding bit: only one spelling is accepted.
    const last = body.at(-1) ?? '';
    const twin = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'.indexOf(last) ^ 1;
    expect(
      verifyLicence(body.slice(0, -1) + '0123456789ABCDEFGHJKMNPQRSTVWXYZ'[twin], owner.publicKey),
    ).toBeNull();
    expect(verifyLicence(key, '')).toBeNull();
    expect(verifyLicence(key, 'not a key')).toBeNull();
    expect(verifyLicence('U'.repeat(125), owner.publicKey)).toBeNull();
    expect(verifyLicence('x'.repeat(10_000), owner.publicKey)).toBeNull();
  });

  it('never signs facts it cannot hold', () => {
    expect(() => signLicence({ ...gift, id: 'xyz' }, owner.privateKey)).toThrow();
    expect(() => signLicence({ ...gift, expires: '2026-01-01' }, owner.privateKey)).toThrow();
    expect(() => signLicence({ ...gift, issued: '2026-02-30' }, owner.privateKey)).toThrow();
  });

  it('masks a key to its first and last groups', () => {
    const key = signLicence(gift, owner.privateKey);
    const body = key.replace(/-/g, '').slice(4);
    expect(maskKey(key)).toBe(`ORQL-${body.slice(0, 4)}-…-${body.slice(-4)}`);
    expect(maskKey('nonsense')).toBe('');
  });
});
