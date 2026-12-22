// The owner's signing keys, shared by licence.mjs and update.mjs. They live in %APPDATA%\orquel-issuer,
// encrypted with a passphrase, never in the repo. ORQUEL_ISSUER_DIR and ORQUEL_ISSUER_PASSPHRASE
// exist for the tests.
import { createPrivateKey, generateKeyPairSync } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export const dir =
  process.env.ORQUEL_ISSUER_DIR ?? join(process.env.APPDATA ?? homedir(), 'orquel-issuer');

/** `fail` ends the script; `constant` is the name exported by `publicKeyFile`. */
export function signingKey({ file, publicKeyFile, constant, fail }) {
  const path = join(dir, file);
  const publicKey = () =>
    new RegExp(`${constant} = '([A-Za-z0-9+/=]*)'`).exec(
      readFileSync(publicKeyFile, 'utf8'),
    )?.[1] ?? '';
  return {
    path,
    publicKey,
    async create(warning) {
      if (existsSync(path)) fail(`a signing key already exists: ${path}`);
      if (publicKey()) fail(`the app already has a public key; ${warning}`);
      const first = await passphrase('new passphrase (12+ characters): ');
      if (first.length < 12) fail('the passphrase needs at least 12 characters');
      if ((await passphrase('again: ')) !== first) fail('the two passphrases differ');
      const pair = generateKeyPairSync('ed25519', {
        privateKeyEncoding: {
          type: 'pkcs8',
          format: 'pem',
          cipher: 'aes-256-cbc',
          passphrase: first,
        },
        publicKeyEncoding: { type: 'spki', format: 'der' },
      });
      mkdirSync(dir, { recursive: true });
      writeFileSync(path, pair.privateKey, { mode: 0o600, flag: 'wx' });
      const source = readFileSync(publicKeyFile, 'utf8').replace(
        new RegExp(`${constant} = '[^']*'`),
        `${constant} = '${pair.publicKey.toString('base64')}'`,
      );
      writeFileSync(publicKeyFile, source);
      console.log(`signing key: ${path}`);
      console.log(`public key written to ${publicKeyFile} (commit it)`);
      console.log('BACK UP the signing key file and the passphrase outside this PC.');
    },
    async open() {
      const text = await passphrase('passphrase: ');
      try {
        return createPrivateKey({ key: readFileSync(path, 'utf8'), passphrase: text });
      } catch {
        return fail('wrong passphrase, or the signing key file is damaged');
      }
    },
  };
}

/** Reads a passphrase without showing it (or from ORQUEL_ISSUER_PASSPHRASE). */
async function passphrase(prompt) {
  if (process.env.ORQUEL_ISSUER_PASSPHRASE) return process.env.ORQUEL_ISSUER_PASSPHRASE;
  if (!process.stdin.isTTY) {
    console.error('run this in a terminal (it asks for the passphrase)');
    process.exit(1);
  }
  process.stdout.write(prompt);
  process.stdin.setRawMode(true);
  process.stdin.resume();
  process.stdin.setEncoding('utf8');
  let text = '';
  return new Promise((resolve) => {
    const onData = (chunk) => {
      for (const char of chunk) {
        if (char === '\u0003') {
          process.stdout.write('\n');
          process.exit(130);
        } else if (char === '\r' || char === '\n') {
          process.stdin.setRawMode(false);
          process.stdin.pause();
          process.stdin.off('data', onData);
          process.stdout.write('\n');
          resolve(text);
          return;
        } else if (char === '\u007f' || char === '\b') text = text.slice(0, -1);
        else text += char;
      }
    };
    process.stdin.on('data', onData);
  });
}
