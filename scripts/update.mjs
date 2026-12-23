// The owner's update tool. Runs on the owner's PC only; nothing here ships in the app.
//
//   pnpm update:keygen            once: makes the update key (asks a passphrase)
//   pnpm update:sign [folder]     signs the release in `folder` (default: apps/desktop/dist)
//
// Signing adds one line to the release's update file (latest.yml) with the notes and the signature;
// upload that file again before publishing. The notes come from release-notes/<version>.en.md and .es.md.
// It is a key of its own, not the licence one: losing or leaking one must not cost both.
// ORQUEL_PUBLIC_KEY_FILE and ORQUEL_NOTES_DIR exist for the tests.
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  installerName,
  signUpdate,
  verifyUpdate,
} from '../apps/desktop/src/main/update-signature.ts';
import { signingKey } from './signing-key.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const publicKeyFile =
  process.env.ORQUEL_PUBLIC_KEY_FILE ?? join(root, 'apps/desktop/src/main/update-public-key.ts');
const notesDir = process.env.ORQUEL_NOTES_DIR ?? join(root, 'release-notes');

const fail = (message) => {
  console.error(`update: ${message}`);
  process.exit(1);
};
const key = signingKey({
  file: 'update-signing-key.pem',
  publicKeyFile,
  constant: 'UPDATE_PUBLIC_KEY',
  fail,
});

async function keygen() {
  await key.create('installed copies would refuse updates signed with a new one');
  console.log('Lost: installed copies can never update themselves again. Stolen: with access to');
  console.log('GitHub too, anyone could send an update.');
}

async function signRelease(folder) {
  const publicKey = key.publicKey();
  if (!existsSync(key.path) || !publicKey) fail('no update key yet: run pnpm update:keygen');
  const channels = readdirSync(folder).filter((f) => /^(beta|latest)\.yml$/.test(f));
  if (channels.length !== 1) fail(`expected one beta.yml or latest.yml in ${folder}`);
  const yml = join(folder, channels[0]);
  // Signing again replaces the earlier line.
  const source = readFileSync(yml, 'utf8')
    .replace(/^orquel: .*\r?\n?/m, '')
    .trimEnd();
  const version = /^version: (\S+)$/m.exec(source)?.[1] ?? fail(`no version in ${yml}`);
  const installer = join(folder, installerName(version));
  if (!existsSync(installer)) fail(`not found: ${installer}`);
  const sha512 = createHash('sha512').update(readFileSync(installer)).digest('base64');
  // The file on this PC is what gets signed, so it must be the one the update file describes.
  if (!source.includes(`sha512: ${sha512}`)) fail(`${yml} describes another installer`);
  const note = (lang) => {
    const file = join(notesDir, `${version}.${lang}.md`);
    return existsSync(file) ? readFileSync(file, 'utf8').trim() : fail(`not found: ${file}`);
  };
  const notes = { en: note('en'), es: note('es') };
  const privateKey = await key.open();
  let signature;
  try {
    signature = signUpdate({ version, sha512, notes }, privateKey);
  } catch (error) {
    fail(`cannot sign that: ${error.message}`);
  }
  const orquel = { notes, signature };
  const info = { version, files: [{ url: installerName(version), sha512 }], orquel };
  if (!verifyUpdate(info, publicKey)) fail('the signature does not verify with the app public key');
  // JSON on one line is valid YAML.
  writeFileSync(yml, `${source}\norquel: ${JSON.stringify(orquel)}\n`);
  console.log(`signed ${installerName(version)} in ${yml}`);
}

const [command, folder] = process.argv.slice(2);
if (command === 'keygen') await keygen();
else if (command === 'sign') await signRelease(resolve(folder ?? join(root, 'apps/desktop/dist')));
else fail('commands: keygen, sign [folder]');
