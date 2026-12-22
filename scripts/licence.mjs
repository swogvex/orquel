// The owner's licence tool. Runs on the owner's PC only; nothing here ships in the app.
//
//   pnpm licence:keygen                       once: makes the signing key (asks a passphrase)
//   pnpm licence:issue                        a personal licence that never ends
//   pnpm licence:issue --kind gift --days 365 --note "Ana, beta tester"
//   pnpm licence:issue --until 2027-06-30
//
// The private key lives in %APPDATA%\orquel-issuer, encrypted with the passphrase, never in the repo.
// Every key issued is added to issued.csv next to it (the note stays there; it is not in the key).
// ORQUEL_ISSUER_DIR, ORQUEL_ISSUER_PASSPHRASE and ORQUEL_PUBLIC_KEY_FILE exist for the tests.
import { createPrivateKey, generateKeyPairSync, randomBytes } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { signLicence, verifyLicence } from '../apps/desktop/src/main/licence.ts';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dir =
  process.env.ORQUEL_ISSUER_DIR ?? join(process.env.APPDATA ?? homedir(), 'orquel-issuer');
const signingFile = join(dir, 'licence-signing-key.pem');
const ledgerFile = join(dir, 'issued.csv');
const publicKeyFile =
  process.env.ORQUEL_PUBLIC_KEY_FILE ?? join(root, 'apps/desktop/src/main/licence-public-key.ts');

const fail = (message) => {
  console.error(`licence: ${message}`);
  process.exit(1);
};

/** Reads a passphrase without showing it (or from ORQUEL_ISSUER_PASSPHRASE). */
async function passphrase(prompt) {
  if (process.env.ORQUEL_ISSUER_PASSPHRASE) return process.env.ORQUEL_ISSUER_PASSPHRASE;
  if (!process.stdin.isTTY) fail('run this in a terminal (it asks for the passphrase)');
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

const currentPublicKey = () =>
  /LICENCE_PUBLIC_KEY = '([A-Za-z0-9+/=]*)'/.exec(readFileSync(publicKeyFile, 'utf8'))?.[1] ?? '';

async function keygen() {
  if (existsSync(signingFile)) fail(`a signing key already exists: ${signingFile}`);
  if (currentPublicKey())
    fail('the app already has a public key; a new one would invalidate every key issued');
  const first = await passphrase('new passphrase (12+ characters): ');
  if (first.length < 12) fail('the passphrase needs at least 12 characters');
  if ((await passphrase('again: ')) !== first) fail('the two passphrases differ');
  const { privateKey, publicKey } = generateKeyPairSync('ed25519', {
    privateKeyEncoding: { type: 'pkcs8', format: 'pem', cipher: 'aes-256-cbc', passphrase: first },
    publicKeyEncoding: { type: 'spki', format: 'der' },
  });
  mkdirSync(dir, { recursive: true });
  writeFileSync(signingFile, privateKey, { mode: 0o600, flag: 'wx' });
  const source = readFileSync(publicKeyFile, 'utf8').replace(
    /LICENCE_PUBLIC_KEY = '[^']*'/,
    `LICENCE_PUBLIC_KEY = '${publicKey.toString('base64')}'`,
  );
  writeFileSync(publicKeyFile, source);
  console.log(`signing key: ${signingFile}`);
  console.log(`public key written to ${publicKeyFile} (commit it)`);
  console.log('BACK UP the signing key file and the passphrase outside this PC.');
  console.log('Lost: no more keys that this app accepts. Stolen: anyone can make keys.');
}

/** A CSV cell: quoted, and never read as a formula by a spreadsheet. */
const cell = (value) =>
  `"${String(value)
    .replace(/^([=+\-@\t\r])/, "'$1")
    .replace(/"/g, '""')}"`;

async function issue(args) {
  const { values } = parseArgs({
    args,
    options: {
      kind: { type: 'string', default: 'personal' },
      days: { type: 'string' },
      until: { type: 'string' },
      note: { type: 'string', default: '' },
    },
    strict: true,
  });
  if (!['personal', 'gift'].includes(values.kind)) fail('--kind is personal or gift');
  if (values.days && values.until) fail('use --days or --until, not both');
  const publicKey = currentPublicKey();
  if (!existsSync(signingFile) || !publicKey) fail('no signing key yet: run pnpm licence:keygen');
  const today = new Date().toISOString().slice(0, 10);
  let expires = null;
  if (values.days) {
    const days = Number(values.days);
    if (!Number.isInteger(days) || days < 1) fail('--days is a whole number of days, 1 or more');
    expires = new Date(Date.parse(`${today}T00:00:00Z`) + (days - 1) * 86_400_000)
      .toISOString()
      .slice(0, 10);
  } else if (values.until) expires = values.until;

  let privateKey;
  try {
    privateKey = createPrivateKey({
      key: readFileSync(signingFile, 'utf8'),
      passphrase: await passphrase('passphrase: '),
    });
  } catch {
    fail('wrong passphrase, or the signing key file is damaged');
  }
  const licence = { id: randomBytes(8).toString('hex'), kind: values.kind, issued: today, expires };
  let key;
  try {
    key = signLicence(licence, privateKey);
  } catch (error) {
    fail(`cannot issue that: ${error.message}`);
  }
  // The app must accept what was just made (same format, the public key it ships).
  if (!verifyLicence(key, publicKey)) fail('the new key does not verify with the app public key');
  if (!existsSync(ledgerFile)) appendFileSync(ledgerFile, 'id,kind,issued,expires,note,key\n');
  appendFileSync(
    ledgerFile,
    [licence.id, licence.kind, licence.issued, licence.expires ?? 'never', values.note, key]
      .map(cell)
      .join(',') + '\n',
  );
  console.log(key);
  console.error(
    `${licence.kind}, issued ${licence.issued}, ${expires ? `works until ${expires}` : 'never ends'}; saved to ${ledgerFile}`,
  );
}

const [command, ...rest] = process.argv.slice(2);
if (command === 'keygen') await keygen();
else if (command === 'issue') await issue(rest);
else
  fail(
    'commands: keygen, issue [--kind personal|gift] [--days N | --until YYYY-MM-DD] [--note text]',
  );
