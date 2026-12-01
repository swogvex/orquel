// Fails when en.json and es.json do not have exactly the same keys, or a value is empty.
import { readFileSync } from 'node:fs';

const load = (lang) =>
  JSON.parse(
    readFileSync(new URL(`../packages/i18n/locales/${lang}.json`, import.meta.url), 'utf8'),
  );

const flatten = (obj, prefix = '') =>
  Object.entries(obj).flatMap(([k, v]) =>
    v && typeof v === 'object' ? flatten(v, `${prefix}${k}.`) : [[`${prefix}${k}`, v]],
  );

const en = new Map(flatten(load('en')));
const es = new Map(flatten(load('es')));
const problems = [
  ...[...en.keys()].filter((k) => !es.has(k)).map((k) => `missing in es: ${k}`),
  ...[...es.keys()].filter((k) => !en.has(k)).map((k) => `extra in es: ${k}`),
  ...[...en, ...es]
    .filter(([, v]) => typeof v !== 'string' || v.trim() === '')
    .map(([k]) => `empty or non-string value: ${k}`),
];

if (problems.length) {
  console.error(problems.join('\n'));
  process.exit(1);
}
console.log(`i18n ok: ${en.size} keys in en and es`);
