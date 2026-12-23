// Fails when the English and Spanish texts of the app or the website do not have exactly the same keys,
// or a value is empty. The website's lists also hold numbers and yes/no.
import { readFileSync } from 'node:fs';

const FILES = [
  (lang) => `packages/i18n/locales/${lang}.json`,
  (lang) => `apps/web/content/${lang}/site.json`,
];

const flatten = (obj, prefix = '') =>
  Object.entries(obj).flatMap(([k, v]) =>
    v && typeof v === 'object' ? flatten(v, `${prefix}${k}.`) : [[`${prefix}${k}`, v]],
  );

const problems = [];
for (const file of FILES) {
  const [en, es] = ['en', 'es'].map(
    (lang) =>
      new Map(
        flatten(JSON.parse(readFileSync(new URL(`../${file(lang)}`, import.meta.url), 'utf8'))),
      ),
  );
  problems.push(
    ...[...en.keys()].filter((k) => !es.has(k)).map((k) => `missing in ${file('es')}: ${k}`),
    ...[...es.keys()].filter((k) => !en.has(k)).map((k) => `extra in ${file('es')}: ${k}`),
    ...[...en, ...es]
      .filter(([, v]) => (typeof v === 'string' ? v.trim() === '' : v === null))
      .map(([k]) => `empty value in ${file('*')}: ${k}`),
  );
  console.log(`${file('*')}: ${en.size} keys`);
}

if (problems.length) {
  console.error(problems.join('\n'));
  process.exit(1);
}
