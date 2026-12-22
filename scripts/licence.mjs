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
import { randomBytes } from 'node:crypto';
import { appendFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { signLicence, verifyLicence } from '../apps/desktop/src/main/licence.ts';
import { dir, signingKey } from './signing-key.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const ledgerFile = join(dir, 'issued.csv');
const publicKeyFile =
  process.env.ORQUEL_PUBLIC_KEY_FILE ?? join(root, 'apps/desktop/src/main/licence-public-key.ts');

const fail = (message) => {
  console.error(`licence: ${message}`);
  process.exit(1);
};

const key = signingKey({
  file: 'licence-signing-key.pem',
  publicKeyFile,
  constant: 'LICENCE_PUBLIC_KEY',
  fail,
});

async function keygen() {
  await key.create('a new one would invalidate every key issued');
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
  const publicKey = key.publicKey();
  if (!existsSync(key.path) || !publicKey) fail('no signing key yet: run pnpm licence:keygen');
  const today = new Date().toISOString().slice(0, 10);
  let expires = null;
  if (values.days) {
    const days = Number(values.days);
    if (!Number.isInteger(days) || days < 1) fail('--days is a whole number of days, 1 or more');
    expires = new Date(Date.parse(`${today}T00:00:00Z`) + (days - 1) * 86_400_000)
      .toISOString()
      .slice(0, 10);
  } else if (values.until) expires = values.until;

  const privateKey = await key.open();
  const licence = { id: randomBytes(8).toString('hex'), kind: values.kind, issued: today, expires };
  let text;
  try {
    text = signLicence(licence, privateKey);
  } catch (error) {
    fail(`cannot issue that: ${error.message}`);
  }
  // The app must accept what was just made (same format, the public key it ships).
  if (!verifyLicence(text, publicKey)) fail('the new key does not verify with the app public key');
  if (!existsSync(ledgerFile)) appendFileSync(ledgerFile, 'id,kind,issued,expires,note,key\n');
  appendFileSync(
    ledgerFile,
    [licence.id, licence.kind, licence.issued, licence.expires ?? 'never', values.note, text]
      .map(cell)
      .join(',') + '\n',
  );
  console.log(text);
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
