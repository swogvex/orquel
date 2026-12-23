import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { Core } from '../core';
import {
  classify,
  commandLine,
  findProgram,
  isAllowed,
  listAllowed,
  onlyReads,
  parseEntry,
  runProgram,
} from './commands';
import { quietGitArgs } from './git';

const KEY = 'c'.repeat(64);
const dirs: string[] = [];
const cores: Core[] = [];
afterEach(() => {
  for (const c of cores.splice(0)) c.close();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const db = () => {
  const dir = mkdtempSync(join(tmpdir(), 'orquel-cmd-'));
  dirs.push(dir);
  const core = new Core(dir, KEY);
  cores.push(core);
  core.start();
  return core['requireDb']();
};
const never = new AbortController().signal;

describe('commands', () => {
  it('sorts programs: consoles and system tools blocked, network, installs and inline code ask', () => {
    for (const c of ['cmd', 'PowerShell.exe', 'pwsh', 'bash', 'wsl', 'reg', 'format', 'diskpart'])
      expect(classify(c, [])).toEqual({ kind: 'blocked' });
    expect(classify('curl', ['x'])).toMatchObject({ category: 'network', alwaysAsk: true });
    expect(classify('git', ['push'])).toMatchObject({ category: 'network' });
    expect(classify('git', ['status'])).toEqual({
      kind: 'run',
      category: 'execute',
      alwaysAsk: false,
    });
    for (const [c, a] of [
      ['npm', ['install']],
      ['pnpm', ['add', 'x']],
      ['pip', ['install', 'x']],
      ['npx', ['x']],
      ['winget', ['install', 'x']],
      ['node', ['-e', 'x']],
      ['python', ['-c', 'x']],
    ] as const)
      expect(classify(c, a)).toMatchObject({ category: 'execute', alwaysAsk: true });
  });

  it('starts with a list where every entry is a plain command that may run free', () => {
    const list = listAllowed(db());
    expect(list.length).toBeGreaterThan(100);
    for (const entry of list) expect(parseEntry(entry).join(' ')).toBe(entry);
  });

  it('matches the list by its first words, never when the rest changes things', () => {
    const d = db();
    expect(isAllowed(d, 'git', ['status', '--short'])).toBe(true);
    expect(isAllowed(d, 'GIT.EXE', ['log', '-5'])).toBe(true);
    expect(isAllowed(d, 'pnpm', ['test', '--', 'x'])).toBe(true);
    expect(isAllowed(d, 'git', ['branch', '-a'])).toBe(true);
    expect(isAllowed(d, 'git', ['branch', '-D', 'main'])).toBe(false);
    expect(isAllowed(d, 'git', ['branch', 'new-one'])).toBe(false);
    expect(isAllowed(d, 'eslint', ['.', '--fix'])).toBe(false);
    expect(isAllowed(d, 'git', ['commit', '-m', 'x'])).toBe(false);
    expect(isAllowed(d, 'gitx', ['status'])).toBe(false);
    expect(isAllowed(d, 'git', ['log', '--output=C:/x.txt'])).toBe(false);
  });

  it('tells the listed commands that only read from those that run the project', () => {
    for (const [c, a] of [
      ['git', ['status', '--short']],
      ['git', ['stash', 'list']],
      ['rg', ['x']],
      ['node', ['--version']],
    ] as const)
      expect(onlyReads(c, a), `${c} ${a.join(' ')}`).toBe(true);
    for (const [c, a] of [
      ['npm', ['test']],
      ['git', ['stash', 'pop']],
      ['git', ['commit', '-m', 'x']],
      ['eslint', ['.']],
      // A file in the folder picks the program that answers.
      ['pnpm', ['--version']],
      ['cargo', ['--version']],
      ['node', ['x.js', '--version']],
    ] as const)
      expect(onlyReads(c, a), `${c} ${a.join(' ')}`).toBe(false);
  });

  it('turns off converters where git would stop without their program', () => {
    expect(quietGitArgs(['blame', 'a.txt'])).toEqual(['blame', '--no-textconv', 'a.txt']);
    expect(quietGitArgs(['log', '-1'])).toContain('--no-ext-diff');
    expect(quietGitArgs(['branch', '-a'])).toEqual(['branch', '-a']);
  });

  it('refuses list entries that would let anything run', () => {
    for (const entry of ['node', 'git', 'python', 'npm'])
      expect(() => parseEntry(entry), entry).toThrow();
    expect(parseEntry('eslint')).toEqual(['eslint']);
  });

  it('asks when a listed command would run, load or write something, or leave the project', () => {
    const d = db();
    for (const [c, a] of [
      ['fd', ['.', '-x', 'powershell', '-c', 'calc']],
      ['fd', ['.', '--exec-batch', 'calc']],
      ['rg', ['--pre', 'calc', 'x']],
      ['rg', ['--pre=calc', 'x']],
      ['git', ['grep', '-Ocalc', 'x']],
      ['git', ['grep', '--open-files-in-pager=calc', 'x']],
      ['go', ['test', '-exec', 'calc', './...']],
      ['go', ['vet', '-vettool=calc']],
      ['go', ['build', '-o', 'out.exe']],
      ['cargo', ['build', '--config', 'build.rustc-wrapper="calc"']],
      ['npm', ['test', '--script-shell', 'calc']],
      ['eslint', ['-c', 'evil.js', '.']],
      ['mocha', ['-r', 'evil']],
      ['tsc', ['-p', '.', '--outDir', 'x']],
      ['pytest', ['--rootdir=C:/elsewhere']],
      ['rg', ['secret', 'C:\\Users']],
      ['rg', ['secret', '..\\other']],
      ['findstr', ['x', '\\\\server\\share\\a.txt']],
      ['findstr', ['/g:C:\\Users\\x\\secrets.json', 'a.txt']],
      ['findstr', ['/v', '/c:@@N@@', 'C:\\Windows\\win.ini']],
      ['tree', ['/f', 'C:\\Windows\\System32']],
      ['pip', ['list', '--outdated']],
      ['python', ['-m', 'pip', 'list', '-i', 'http://127.0.0.1:1/simple/']],
      ['git', ['grep', '-Oecho x > /c/out.txt; true', 'r']],
      ['git', ['grep', '-nOcalc', 'x']],
      ['git', ['grep', '--open=calc', 'x']],
      ['git', ['log', '--outp=x.txt']],
      ['fd', ['-Hx', 'calc']],
      ['git', ['diff', '--ext-diff']],
      ['git', ['log', '-p', '--textc']],
      ['git', ['describe', '--dirty=x']],
      ['git', ['status', '--ignore-submodules=none']],
    ] as const)
      expect(isAllowed(d, c, a), `${c} ${a.join(' ')}`).toBe(false);
    // Everyday reads stay free.
    for (const [c, a] of [
      ['git', ['log', '--oneline', '-5', 'origin/main..HEAD']],
      ['rg', ['-n', 'TODO', 'src']],
      ['findstr', ['/s', '/i', 'todo', '*.ts']],
      ['tsc', ['-p', '.']],
      ['pnpm', ['test', '--', 'agent']],
    ] as const)
      expect(isAllowed(d, c, a), `${c} ${a.join(' ')}`).toBe(true);
  });

  it('refuses list entries that could run anything or reach the network', () => {
    for (const bad of [
      'npm install',
      'node -e',
      'curl',
      'git push',
      'cmd /c',
      'git status && del',
      'C:\\tools\\x.exe',
      '',
      'a "b"',
    ])
      expect(() => parseEntry(bad)).toThrow();
    expect(parseEntry('Make test').join(' ')).toBe('make test');
  });

  it('finds programs on PATH, never in the project folder', () => {
    const root = mkdtempSync(join(tmpdir(), 'orquel-path-'));
    dirs.push(root);
    const bin = join(root, 'bin');
    const project = join(root, 'project');
    mkdirSync(bin);
    mkdirSync(project);
    const exe = process.platform === 'win32' ? 'tool.exe' : 'tool';
    writeFileSync(join(bin, exe), '');
    writeFileSync(join(project, exe), '');
    const env = { PATH: [project, bin].join(delimiter), PATHEXT: '.EXE;.CMD' };
    expect(findProgram('tool', project, env)).toBe(join(bin, exe));
    expect(() => findProgram('tool', project, { PATH: project, PATHEXT: '.EXE' })).toThrow();
    if (process.platform === 'win32') {
      writeFileSync(join(bin, 'evil.js'), '');
      expect(() => findProgram('evil', project, { PATH: bin, PATHEXT: '.JS;.EXE' })).toThrow();
      expect(() => findProgram('evil.js', project, { PATH: bin, PATHEXT: '.EXE' })).toThrow();
    }
  });

  it('runs a program without a shell, with its exit code and output', async () => {
    const node = process.execPath;
    const cwd = mkdtempSync(join(tmpdir(), 'orquel-run-'));
    dirs.push(cwd);
    const ok = await runProgram(node, ['--version'], cwd, never);
    expect(ok).toMatchObject({ exitCode: 0, timedOut: false });
    expect(ok.output).toMatch(/^v\d+/);
    // Arguments are passed as they are: nothing is read as a second command.
    writeFileSync(
      join(cwd, 'echo.js'),
      'console.log(process.argv.slice(2).join("|")); process.exit(3)',
    );
    const literal = await runProgram(node, ['echo.js', 'a & del x', '| b'], cwd, never);
    expect(literal).toMatchObject({ exitCode: 3, output: 'a & del x|| b\n' });
  });

  it('stops at its time limit and when the answer is stopped', async () => {
    const cwd = dirname(process.execPath);
    const hang = ['-e', 'setInterval(() => {}, 1000)'];
    const late = await runProgram(process.execPath, hang, cwd, never, 300);
    expect(late.timedOut).toBe(true);
    const stop = new AbortController();
    const running = runProgram(process.execPath, hang, cwd, stop.signal);
    setTimeout(() => stop.abort(), 100);
    expect((await running).exitCode).not.toBe(0);
  });

  it('runs .cmd shims only when no argument holds a console character', async () => {
    if (process.platform !== 'win32') return;
    const cwd = mkdtempSync(join(tmpdir(), 'orquel-shim-'));
    dirs.push(cwd);
    const shim = join(cwd, 'say.cmd');
    writeFileSync(shim, '@echo %~1\r\n');
    expect((await runProgram(shim, ['hello world'], cwd, never)).output.trim()).toBe('hello world');
    await expect(runProgram(shim, ['x & calc'], cwd, never)).rejects.toThrow();
    await expect(runProgram(shim, ['%PATH%'], cwd, never)).rejects.toThrow();
  });

  it('shows the command line as the user would read it', () => {
    expect(commandLine('git', ['commit', '-m', 'fix it'])).toBe('git commit -m "fix it"');
  });
});
