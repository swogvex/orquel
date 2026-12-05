import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LockPath, PlanSteps } from '@orquel/ipc-contract';
import { afterEach, describe, expect, it } from 'vitest';
import { migrate, openDb, type Db } from '../storage/db';
import {
  deleteRecipe,
  listRecipes,
  MAX_RECIPES,
  parsePlan,
  planPrompt,
  saveRecipe,
} from './coordinator';

const A = '20000000-0000-4000-8000-00000000000a';
const B = '20000000-0000-4000-8000-00000000000b';
const choices = [
  { accountId: A, model: 'gpt-6-luna', name: 'GPT-6 Luna' },
  { accountId: B, model: 'qwen3:4b', name: 'qwen3:4b' },
];

describe('coordinator plan', () => {
  it('asks for json with the numbered models and the request', () => {
    const p = planPrompt('refactor auth', choices);
    expect(p).toContain('0: GPT-6 Luna\n1: qwen3:4b');
    expect(p.endsWith('refactor auth')).toBe(true);
  });

  it('reads a plan, even wrapped in prose or a code fence', () => {
    const steps = parsePlan(
      'Here is the plan:\n```json\n{"steps":[{"title":"refactor","prompt":"do it","model":0,"dependsOn":[],"files":["src/auth.ts"]},' +
        '{"title":"review","prompt":"check it","model":1,"dependsOn":[0, 5, -1],"files":["../../etc/passwd","C:/x","ok/file.md"]}]}\n```',
      choices,
    );
    expect(steps).toEqual([
      {
        title: 'refactor',
        prompt: 'do it',
        accountId: A,
        model: 'gpt-6-luna',
        effort: null,
        dependsOn: [],
        files: ['src/auth.ts'],
      },
      // Forward/invalid dependencies and unsafe paths are dropped, never trusted.
      {
        title: 'review',
        prompt: 'check it',
        accountId: B,
        model: 'qwen3:4b',
        effort: null,
        dependsOn: [0],
        files: ['ok/file.md'],
      },
    ]);
  });

  it('refuses anything that is not a usable plan', () => {
    for (const text of [
      'no json here',
      '{"steps":[]}',
      '{"steps":[{"title":"x","prompt":"y","model":7}]}', // a model not in the list
      '{"steps":[{"title":"","prompt":"y","model":0}]}',
      '{"plan":[]}',
    ])
      expect(() => parsePlan(text, choices), text).toThrow('bad-plan');
  });

  it('drops repeated dependencies', () => {
    const text = JSON.stringify({
      steps: [
        { title: 'a', prompt: 'p', model: 0 },
        { title: 'b', prompt: 'p', model: 0, dependsOn: [0, 0, 0] },
      ],
    });
    expect(parsePlan(text, choices)[1]?.dependsOn).toEqual([0]);
  });

  it('keeps at most eight steps', () => {
    const many = {
      steps: Array.from({ length: 12 }, (_, i) => ({ title: `s${i}`, prompt: 'p', model: 0 })),
    };
    expect(parsePlan(JSON.stringify(many), choices)).toHaveLength(8);
  });

  it('lock paths refuse every Windows trick the black-box pass found', () => {
    for (const ok of ['notas/datos.md', 'ríos/año.md', 'a (1)/b-c_d.txt', 'src/[id].ts'])
      expect(LockPath.safeParse(ok).success, ok).toBe(true);
    for (const bad of [
      'COM¹',
      'COM².md',
      'LPT³',
      'CONIN$',
      'conout$.txt',
      'CLOCK$',
      'nul .txt',
      'x/a:b',
      'file.txt:stream',
      'a.txt.',
      'a\nb',
      'a\tb',
      '‮gnp.exe',
      '$env:windir/x',
    ])
      expect(LockPath.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    // Surrounding spaces are trimmed, so "a.txt " is the same lock as "a.txt".
    expect(LockPath.parse('a.txt ')).toBe('a.txt');
  });

  it('a plan keeps one copy of each path and refuses repeated dependencies', () => {
    const text = JSON.stringify({
      steps: [
        {
          title: 'a',
          prompt: 'p',
          model: 0,
          files: ['ok/one.txt', 'OK/ONE.TXT', 'ok\\one.txt', 'two.md'],
        },
      ],
    });
    expect(parsePlan(text, choices)[0]?.files).toEqual(['ok/one.txt', 'two.md']);
    const step = { title: 't', prompt: 'p', accountId: A, model: 'm', effort: null, files: [] };
    expect(
      PlanSteps.safeParse([
        { ...step, dependsOn: [] },
        { ...step, dependsOn: [0, 0] },
      ]).success,
    ).toBe(false);
  });

  it('lock paths stay inside the project and steps only look back', () => {
    for (const ok of ['src/a.ts', 'docs\\readme.md', 'a b/c.txt'])
      expect(LockPath.safeParse(ok).success, ok).toBe(true);
    for (const bad of [
      'CON',
      'nul.txt',
      'docs/COM1.md',
      '%WINDIR%/x',
      '~/x',
      '...',
      'a/./b',
      'a//b',
      '/etc/x',
      '\\\\server\\share',
      'C:\\x',
      '../x',
      'a/../../b',
      'a|b',
    ])
      expect(LockPath.safeParse(bad).success, bad).toBe(false);
    const step = { title: 't', prompt: 'p', accountId: A, model: 'm', effort: null, files: [] };
    expect(
      PlanSteps.safeParse([
        { ...step, dependsOn: [1] },
        { ...step, dependsOn: [] },
      ]).success,
    ).toBe(false);
  });
});

describe('recipes', () => {
  const dirs: string[] = [];
  const dbs: Db[] = [];
  afterEach(() => {
    for (const db of dbs.splice(0)) db.close();
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });
  const database = () => {
    const dir = mkdtempSync(join(tmpdir(), 'orquel-recipes-'));
    dirs.push(dir);
    const db = openDb(join(dir, 'orquel.db'), 'd'.repeat(64));
    dbs.push(db);
    migrate(db);
    return db;
  };
  const step = {
    title: 'research',
    prompt: 'find facts',
    accountId: A,
    model: 'm',
    effort: null,
    dependsOn: [],
    files: [],
  };

  it('saves, lists by name and deletes', () => {
    const db = database();
    const b = saveRecipe(db, 'b chain', [step]);
    saveRecipe(db, 'A chain', [step, { ...step, title: 'draft', dependsOn: [0] }]);
    expect(listRecipes(db).map((r) => [r.name, r.steps.length])).toEqual([
      ['A chain', 2],
      ['b chain', 1],
    ]);
    deleteRecipe(db, b.id);
    expect(listRecipes(db)).toHaveLength(1);
  });

  it('caps how many a page can pile up, and skips rows that no longer read', () => {
    const db = database();
    db.prepare(
      "INSERT INTO recipes (id, name, steps, created_at) VALUES ('x', 'broken', '[{\"nope\":1}]', 0)",
    ).run();
    expect(listRecipes(db)).toEqual([]);
    for (let i = 1; i < MAX_RECIPES; i++) saveRecipe(db, `r${i}`, [step]);
    expect(() => saveRecipe(db, 'one too many', [step])).toThrow('busy');
  });
});
