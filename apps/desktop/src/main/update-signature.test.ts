import { generateKeyPairSync } from 'node:crypto';
import { expect, it } from 'vitest';
import { signUpdate, verifyUpdate } from './update-signature';

const pair = () => {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  return {
    privateKey,
    publicKey: publicKey.export({ type: 'spki', format: 'der' }).toString('base64'),
  };
};
const owner = pair();
const version = '1.2.0-beta.3';
const sha512 = 'A'.repeat(86) + '==';
const other = 'B'.repeat(86) + '==';
const notes = { en: 'new', es: 'nuevo' };
const signature = signUpdate({ version, sha512, notes }, owner.privateKey);
const file = { url: `orquel-setup-${version}.exe`, sha512, size: 1 };
const info = { version, files: [file], path: file.url, sha512, orquel: { notes, signature } };

it('takes a release the owner signed', () => {
  expect(verifyUpdate(info, owner.publicKey)).toEqual({ version, sha512, notes });
});

it('refuses anything the signature does not cover', () => {
  const bad: [string, unknown][] = [
    ['another key', { ...info, orquel: { notes, signature: sign(pair()) } }],
    ['no signature', { ...info, orquel: { notes } }],
    ['no block', { version, files: [file] }],
    ['another version', { ...info, version: '9.0.0' }],
    ['another file', { ...info, files: [{ ...file, sha512: other }] }],
    ['another name', { ...info, files: [{ ...file, url: 'https://evil.example/x.exe' }] }],
    ['a second file', { ...info, files: [file, file] }],
    ['other notes', { ...info, orquel: { notes: { ...notes, es: 'x' }, signature } }],
    ['a package to run', { ...info, packages: { x64: { path: 'x.7z', sha512: other } } }],
    ['admin rights', { ...info, files: [{ ...file, isAdminRightsRequired: true }] }],
    ['nothing', null],
  ];
  for (const [name, value] of bad) expect(verifyUpdate(value, owner.publicKey), name).toBeNull();
  expect(verifyUpdate(info, '')).toBeNull();
  expect(verifyUpdate(info, 'not a key')).toBeNull();
});

function sign(by: ReturnType<typeof pair>) {
  return signUpdate({ version, sha512, notes }, by.privateKey);
}
