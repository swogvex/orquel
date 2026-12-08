// Rebuilds the browser's tracker list from EasyPrivacy before a release. Only whole-domain rules are
// kept (`||domain^`, optionally limited to third parties or a few request types, never to some sites);
// the app blocks those domains as third parties. The app never downloads the list itself.
// EasyPrivacy is dual licensed GPLv3+ / CC BY-SA 3.0+; the bundled file is used under CC BY-SA 3.0
// with attribution to the EasyList authors (https://easylist.to/), as its header says.
import { writeFile } from 'node:fs/promises';

const BASE = 'https://raw.githubusercontent.com/easylist/easylist/master/easyprivacy/';
const FILES = [
  'easyprivacy_trackingservers.txt',
  'easyprivacy_trackingservers_general.txt',
  'easyprivacy_trackingservers_thirdparty.txt',
  'easyprivacy_thirdparty.txt',
];
const OPTIONS = new Set([
  'third-party',
  'script',
  'xmlhttprequest',
  'image',
  'ping',
  'subdocument',
]);
const OUT = new URL('../apps/desktop/resources/trackers.txt', import.meta.url);

const domains = new Set();
for (const file of FILES) {
  const response = await fetch(BASE + file);
  if (!response.ok) throw new Error(`${file}: download failed (${response.status})`);
  for (const line of (await response.text()).split(/\r?\n/)) {
    const m = /^\|\|([a-z0-9.-]+\.[a-z]{2,})\^(?:\$([a-z,-]+))?$/.exec(line.trim());
    if (m && (m[2] ?? '').split(',').every((o) => !o || OPTIONS.has(o))) domains.add(m[1]);
  }
}
if (domains.size < 500) throw new Error(`only ${domains.size} domains: format changed?`);

const header = [
  '# Tracker domains blocked as third parties by the orquel browser.',
  '# Derived from EasyPrivacy (' + FILES.join(', ') + ') by The EasyList authors,',
  '# https://easylist.to/ — licensed under CC BY-SA 3.0 (https://creativecommons.org/licenses/by-sa/3.0/).',
  '# Changes: only whole-domain rules are kept. This file is under the same licence.',
  `# Built ${new Date().toISOString().slice(0, 10)} by scripts/update-trackers.mjs.`,
];
await writeFile(OUT, [...header, ...[...domains].sort()].join('\n') + '\n');
console.log(`${domains.size} domains written`);
