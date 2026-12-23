// What the app really contains: licence texts for the people who receive it (most licences ask for
// them) and a list of components (SBOM, CycloneDX) to look up known vulnerabilities.
// The build tells which packages ended up in it: `shippedPackages` is a Vite plugin (one per
// process), and `node scripts/notices.mjs` turns its lists into out/THIRD_PARTY_NOTICES.md and
// dist/orquel-sbom.cdx.json. `pnpm package` runs it, and it fails on a licence nobody approved.
import { execSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const desktop = fileURLToPath(new URL('../apps/desktop/', import.meta.url));
const lists = join(desktop, 'out/packages');
const ALLOWED = ['MIT', 'BSD-2-Clause', 'BSD-3-Clause', 'Apache-2.0', 'ISC', '0BSD', 'OFL-1.1'];
// Permissive too, but approved one by one: public domain, and MIT-like with the text included.
const ALSO_ALLOWED = {
  'fast-sha256': 'Unlicense', // through @anthropic-ai/sdk
  'graceful-fs': 'BlueOak-1.0.0', // through electron-updater
  sax: 'BlueOak-1.0.0', // through electron-updater
};

/** The folder of the package a module belongs to: the nearest package.json with a name and version. */
function packageDir(file) {
  for (let dir = dirname(file); dir.includes('node_modules'); dir = dirname(dir)) {
    const manifest = join(dir, 'package.json');
    if (!existsSync(manifest)) continue;
    const { name, version } = JSON.parse(readFileSync(manifest, 'utf8'));
    if (name && version) return dir;
  }
  return null;
}

export function shippedPackages(name) {
  const dirs = new Set();
  return {
    name: 'orquel-shipped-packages',
    apply: 'build',
    generateBundle(_options, bundle) {
      for (const chunk of Object.values(bundle)) {
        const files = chunk.type === 'chunk' ? chunk.moduleIds : (chunk.originalFileNames ?? []);
        for (const id of files) {
          const file = id.replace(/^\0/, '').split('?')[0];
          const dir = file.includes('node_modules') ? packageDir(file) : null;
          if (dir) dirs.add(dir);
        }
      }
    },
    closeBundle() {
      mkdirSync(lists, { recursive: true });
      writeFileSync(join(lists, `${name}.json`), JSON.stringify([...dirs].sort(), null, 2));
    },
  };
}

function write() {
  const require = createRequire(join(desktop, 'package.json'));
  // Not bundled, but shipped: the native database module and the font (its files are copied by CSS).
  const dirs = new Set(
    ['better-sqlite3-multiple-ciphers', '@fontsource/jetbrains-mono'].map((p) =>
      dirname(require.resolve(`${p}/package.json`)),
    ),
  );
  for (const name of ['main', 'preload', 'renderer']) {
    const found = JSON.parse(readFileSync(join(lists, `${name}.json`), 'utf8'));
    // The preload script may use none; the other two never do without.
    if (!found.length && name !== 'preload') throw new Error(`no packages found in ${name}`);
    for (const dir of found) dirs.add(dir);
  }

  const packages = new Map();
  for (const dir of dirs) {
    const { name, version, license, author } = JSON.parse(
      readFileSync(join(dir, 'package.json'), 'utf8'),
    );
    const file = readdirSync(dir).find((f) => /^(licen[cs]e|copying)/i.test(f));
    // Three packages only name their author and licence; the MIT text is in the introduction.
    if (!file && license !== 'MIT') throw new Error(`${name}: no licence text (${license})`);
    const text = file
      ? readFileSync(join(dir, file), 'utf8').trim()
      : `© ${author?.name ?? author ?? name}. The package has no licence file; the MIT text is above.`;
    packages.set(`${name}@${version}`, { name, version, license, text });
  }
  const list = [...packages.values()].sort((a, b) => a.name.localeCompare(b.name, 'en'));
  const refused = list.filter(
    (p) => !ALLOWED.includes(p.license) && ALSO_ALLOWED[p.name] !== p.license,
  );
  if (refused.length) {
    for (const p of refused) console.error(`licence not approved: ${p.name} (${p.license})`);
    process.exit(1);
  }

  const intro = readFileSync(new URL('../THIRD_PARTY_NOTICES.md', import.meta.url), 'utf8').trim();
  const rows = list.map((p) => `| ${p.name} | ${p.version} | ${p.license} |`);
  const texts = list.map((p) => `### ${p.name} ${p.version} · ${p.license}\n\n${p.text}`);
  writeFileSync(
    join(desktop, 'out/THIRD_PARTY_NOTICES.md'),
    `${intro}\n\n## Packages\n\n| package | version | licence |\n|---|---|---|\n${rows.join('\n')}\n\n## Licence texts\n\n${texts.join('\n\n')}\n`,
  );

  // pnpm lists everything installed, build tools too; keep what is in the app, and Electron.
  const file = join(desktop, 'dist/orquel-sbom.cdx.json');
  mkdirSync(dirname(file), { recursive: true });
  execSync(`pnpm sbom --sbom-format cyclonedx --sbom-type application --out "${file}"`, {
    cwd: fileURLToPath(new URL('..', import.meta.url)),
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  const sbom = JSON.parse(readFileSync(file, 'utf8'));
  const fullName = (c) => (c.group ? `${c.group}/${c.name}` : c.name);
  const { version } = JSON.parse(readFileSync(join(desktop, 'package.json'), 'utf8'));
  sbom.components = sbom.components
    .filter((c) => packages.has(`${fullName(c)}@${c.version}`) || fullName(c) === 'electron')
    // "excluded" is how pnpm marks a development dependency, and these do ship.
    .map((c) => ({ ...c, scope: undefined, properties: undefined }));
  if (sbom.components.length !== list.length + 1)
    throw new Error(`SBOM: ${sbom.components.length} components for ${list.length} packages`);
  const root = sbom.metadata.component;
  const oldRef = root['bom-ref'];
  Object.assign(root, { version, purl: undefined, 'bom-ref': `orquel@${version}` });
  const refs = new Set(sbom.components.map((c) => c['bom-ref']));
  sbom.dependencies = sbom.dependencies
    .filter((d) => refs.has(d.ref))
    .map((d) => ({ ...d, dependsOn: d.dependsOn?.filter((ref) => refs.has(ref)) }));
  sbom.dependencies.unshift({ ref: root['bom-ref'], dependsOn: [...refs] });
  if (JSON.stringify(sbom).includes(`"${oldRef}"`)) throw new Error('SBOM: old root left');
  writeFileSync(file, JSON.stringify(sbom, null, 2));
  console.log(`notices and SBOM: ${list.length} packages`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) write();
