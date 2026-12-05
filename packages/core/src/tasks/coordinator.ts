import { randomUUID } from 'node:crypto';
import {
  lockKey,
  LockPath,
  MAX_PLAN_STEPS,
  plainTitle,
  PlanStep,
  PlanSteps,
  type PlanChoice,
  type Recipe,
} from '@orquel/ipc-contract';
import { CoreError } from '../errors';
import type { Db } from '../storage/db';

/**
 * The coordinator (P25): a model the user picks splits a request into steps, each handed to one of
 * the user's models, with dependencies and the files a step would write. Its answer is only a
 * proposal: it is read strictly, shown to the user, edited and approved before anything runs.
 */
export function planPrompt(request: string, choices: PlanChoice[]): string {
  const list = choices.map((c, i) => `${i}: ${c.name}`).join('\n');
  return `You coordinate a team of AI models. Split the user's request into between 1 and ${MAX_PLAN_STEPS} steps that together answer it. Use one step when one is enough.

Models you can give a step to (number: name):
${list}

Answer with JSON only, no other text, in exactly this shape:
{"steps":[{"title":"short title","prompt":"complete, self-contained instructions for this step","model":0,"dependsOn":[],"files":[]}]}

Rules:
- "model" is the number of one model from the list; pick the one that suits the step best.
- "dependsOn" lists the numbers (0-based) of earlier steps whose results this step needs; those results are given to it.
- "files" lists relative paths the step would write, or [] (most steps write none).
- You do not answer the request yourself: a final step you do not write combines the results.

The user's request:
${request}`;
}

/** Reads the coordinator's answer into plan steps, or refuses it as a whole (`bad-plan`). */
export function parsePlan(text: string, choices: PlanChoice[]): PlanStep[] {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  let raw: unknown;
  try {
    raw = JSON.parse(text.slice(start, end + 1));
  } catch {
    throw new CoreError('bad-plan');
  }
  const steps = (raw as { steps?: unknown })?.steps;
  if (!Array.isArray(steps)) throw new CoreError('bad-plan');
  const planned = steps.slice(0, MAX_PLAN_STEPS).map((st: Record<string, unknown>, i: number) => {
    const choice = Number.isInteger(st['model']) ? choices[st['model'] as number] : undefined;
    if (!choice) throw new CoreError('bad-plan');
    return {
      title: plainTitle(String(st['title'] ?? '')).slice(0, 120),
      prompt: String(st['prompt'] ?? '')
        .trim()
        .slice(0, 200_000),
      accountId: choice.accountId,
      model: choice.model,
      effort: null,
      dependsOn: (Array.isArray(st['dependsOn']) ? st['dependsOn'] : [])
        .filter((d): d is number => Number.isInteger(d) && d >= 0 && d < i)
        .filter((d, at, all) => all.indexOf(d) === at)
        .slice(0, 8),
      files: (Array.isArray(st['files']) ? st['files'] : [])
        .filter((f): f is string => LockPath.safeParse(f).success)
        // One copy of each path, as the locks compare them (no case, either slash).
        .filter((f, at, all) => all.findIndex((g) => lockKey(g) === lockKey(f)) === at)
        .slice(0, 20),
    };
  });
  const checked = PlanSteps.safeParse(planned);
  if (!checked.success) throw new CoreError('bad-plan');
  return checked.data;
}

// ── Recipes: a plan's steps kept under a name, to run again on a new request ─────────────────

export function listRecipes(db: Db): Recipe[] {
  const rows = db
    .prepare('SELECT id, name, steps, created_at FROM recipes ORDER BY name COLLATE NOCASE')
    .all() as { id: string; name: string; steps: string; created_at: number }[];
  return rows.flatMap((r) => {
    // A row that no longer reads as steps (older format, edited file) is left out, not shown broken.
    const steps = PlanStep.array().safeParse(JSON.parse(r.steps));
    return steps.success
      ? [{ id: r.id, name: r.name, steps: steps.data, createdAt: r.created_at }]
      : [];
  });
}

export const MAX_RECIPES = 100;

export function saveRecipe(db: Db, name: string, steps: PlanStep[], now = Date.now()): Recipe {
  const count = (db.prepare('SELECT COUNT(*) AS n FROM recipes').get() as { n: number }).n;
  if (count >= MAX_RECIPES) throw new CoreError('busy');
  const id = randomUUID();
  db.prepare('INSERT INTO recipes (id, name, steps, created_at) VALUES (?, ?, ?, ?)').run(
    id,
    name,
    JSON.stringify(steps),
    now,
  );
  return { id, name, steps, createdAt: now };
}

export function deleteRecipe(db: Db, id: string): void {
  db.prepare('DELETE FROM recipes WHERE id = ?').run(id);
}
