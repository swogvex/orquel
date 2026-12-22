import AxeBuilder from '@axe-core/playwright';
import { _electron as electron, expect, test, type Page } from '@playwright/test';
import { mkdtempSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { OrquelApi } from '../src/shared/ipc';

// Tasks without internet: a fake Ollama answers at once, except prompts containing "slow", which
// never finish (so pause and recovery can be seen).

const MAIN = join(__dirname, '../out/main/index.js');
const SHOTS = join(__dirname, '../../../test-results/screens');
const PORT = 11498;
let ollama: Server | undefined;

const start = () =>
  new Promise<Server>((resolve, reject) => {
    const server = createServer((req, res) => {
      let body = '';
      req.on('data', (c: Buffer) => (body += c.toString()));
      req.on('end', () => {
        const json = (v: unknown) =>
          res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(v));
        if (req.url === '/api/tags') return json({ models: [{ name: 'qwen3:4b' }] });
        if (req.url === '/api/show') return json({ capabilities: ['completion'], model_info: {} });
        if (req.url === '/api/chat') {
          const last = (JSON.parse(body) as { messages: { content: string }[] }).messages.at(-1);
          // A refused key is not retried: the task fails at once.
          if (last?.content.startsWith('fail')) return res.writeHead(401).end();
          res.writeHead(200, { 'content-type': 'application/x-ndjson' });
          // The coordinator gets a plan; a prompt starting with "fail" fails; anything else answers.
          const plan = {
            steps: [
              {
                title: 'gather facts about the longest rivers of every continent and their basins',
                prompt: 'list two facts',
                model: 0,
                dependsOn: [],
                files: [],
              },
              {
                title: 'write draft',
                prompt: 'write it',
                model: 0,
                dependsOn: [0],
                files: ['notes/draft.md'],
              },
              { title: 'extra step', prompt: 'not needed', model: 0, dependsOn: [], files: [] },
            ],
          };
          if (last?.content.includes('You coordinate a team')) {
            res.write(
              JSON.stringify({ message: { content: JSON.stringify(plan) }, done: false }) + '\n',
            );
            res.write(JSON.stringify({ message: { content: '' }, done: true }) + '\n');
            return res.end();
          }
          res.write(JSON.stringify({ message: { content: 'river nile' }, done: false }) + '\n');
          if (last?.content.includes('slow')) return;
          res.write(
            JSON.stringify({
              message: { content: '' },
              done: true,
              prompt_eval_count: 4,
              eval_count: 2,
            }) + '\n',
          );
          return res.end();
        }
        res.writeHead(404).end();
      });
    });
    server.once('error', reject);
    server.listen(PORT, '127.0.0.1', () => resolve(server));
  });

test.beforeAll(async () => {
  ollama = await start().catch(() => undefined);
});
test.afterAll(() => {
  ollama?.closeAllConnections();
  ollama?.close();
});

async function launch(userData: string) {
  const app = await electron.launch({
    args: [MAIN, `--user-data-dir=${userData}`, '--lang=en-US'],
    env: { ...process.env, ORQUEL_OLLAMA_URL: `http://127.0.0.1:${PORT}` },
  });
  const page = await app.firstWindow();
  await page.locator('.shell').waitFor();
  await page.evaluate('window.orquel.app.recoveryStatus()');
  return { app, page };
}
const axe = async (page: Page) =>
  expect(
    (
      await new AxeBuilder({ page })
        .setLegacyMode(true)
        .withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'])
        .analyze()
    ).violations,
  ).toEqual([]);
const api = <T>(page: Page, fn: (o: OrquelApi) => Promise<T>) =>
  page.evaluate(`(${fn.toString()})(window.orquel)`) as Promise<T>;
const row = (page: Page, name: string) => page.locator('.task-row', { hasText: name });

test('add a task from the keyboard, pause everything, and nothing re-runs after a restart', async () => {
  test.skip(!ollama, `port ${PORT} is taken`);
  const dir = mkdtempSync(join(tmpdir(), 'orquel-e2e-'));
  let { app, page } = await launch(dir);
  try {
    await api(page, (o) =>
      o.accounts.connect({
        provider: 'ollama',
        alias: 'local',
        key: null,
        preferred: true,
        baseUrl: null,
      }),
    );
    await page.reload();
    await page.locator('.shell').waitFor();
    await page.locator('.rail').getByRole('button', { name: /tasks/ }).click();
    await expect(page.getByRole('heading', { name: 'tasks', level: 1 })).toBeVisible();
    await expect(page.getByText(/no tasks yet/)).toBeVisible();

    // Keyboard only: open, type, choose the model with the palette, add.
    await page.getByRole('button', { name: '+ task' }).focus();
    await page.keyboard.press('Enter');
    const dialog = page.getByRole('dialog', { name: 'new task' });
    await expect(dialog.getByLabel('name')).toBeFocused();
    await page.keyboard.type('find a river');
    await page.keyboard.press('Tab');
    await page.keyboard.type('Name one long river.');
    await page.keyboard.press('Tab');
    await page.keyboard.press('Enter');
    const palette = page.getByRole('dialog', { name: 'model' });
    await expect(palette.getByRole('option', { name: /qwen3:4b/ })).toBeVisible();
    await page.keyboard.press('Enter');
    await expect(palette).toBeHidden();
    await expect(dialog.getByRole('button', { name: /qwen3:4b/ })).toBeVisible();
    await axe(page);
    await dialog.getByRole('button', { name: 'add task' }).click();
    await expect(dialog).toBeHidden();

    await expect(row(page, 'find a river')).toContainText('done');
    await expect(row(page, 'find a river')).toContainText('4 / 2');
    await expect(page.locator('.task-card')).toContainText('river nile');

    // Two slow tasks on a one-at-a-time local queue: one runs, one waits its turn.
    await api(page, async (o) => {
      const [account] = await o.accounts.list();
      for (const title of ['slow one', 'slow two'])
        await o.tasks.create({
          title,
          prompt: `${title}: slow`,
          accountId: account?.id ?? '',
          model: 'qwen3:4b',
          effort: null,
        });
    });
    await expect(row(page, 'slow one')).toContainText('running');
    await expect(row(page, 'slow two')).toContainText('waiting its turn');
    await expect(page.getByRole('meter', { name: 'ollama tasks running' })).toHaveAttribute(
      'aria-valuenow',
      '1',
    );

    // The kill switch works from anywhere.
    await page
      .locator('.rail')
      .getByRole('button', { name: /conversations/ })
      .click();
    await page.keyboard.press('Control+Shift+P');
    await page.locator('.rail').getByRole('button', { name: /tasks/ }).click();
    await expect(page.getByText('every task is paused')).toBeVisible();
    await expect(row(page, 'slow one')).toContainText('paused');
    await expect(row(page, 'slow two')).toContainText('paused');
    await axe(page);
    for (const [w, h] of [
      [960, 640],
      [1280, 800],
      [1920, 1080],
    ] as const) {
      await app.evaluate(
        ({ BrowserWindow }, size) =>
          BrowserWindow.getAllWindows()[0]?.setContentSize(size.w, size.h),
        { w, h },
      );
      await page.waitForTimeout(200);
      // Nothing spills sideways: every cell ends inside the table.
      const spill = await page.evaluate(() => {
        const table = document.querySelector('.tasks-table')?.getBoundingClientRect();
        return [...document.querySelectorAll('.tasks-table th, .tasks-table td')].some(
          (cell) => table && cell.getBoundingClientRect().right > table.right + 1,
        );
      });
      expect(spill).toBe(false);
      await page.screenshot({ path: join(SHOTS, `tasks-paused-${w}.png`) });
    }

    // Quit and start again: nothing runs on its own; each task waits for the user.
    await app.close();
    ({ app, page } = await launch(dir));
    await page.locator('.rail').getByRole('button', { name: /tasks/ }).click();
    await expect(row(page, 'slow one')).toContainText('can resume');
    await expect(row(page, 'find a river')).toContainText('done');
    await page.locator('.segment', { hasText: 'waiting for you' }).click();
    await row(page, 'slow two').getByRole('button').click();
    const card = page.locator('.task-card');
    await expect(card).toContainText('nothing was half written');
    await card.getByRole('button', { name: 'discard' }).click();
    await expect(row(page, 'slow two')).toHaveCount(0);
    await page.locator('.segment', { hasText: /^all/ }).click();
    await expect(row(page, 'slow two')).toContainText('cancelled');
    await page.screenshot({ path: join(SHOTS, 'tasks-recovered-1280.png') });
  } finally {
    await app.close();
  }
});

test('a coordinator plan: propose, edit, save as a recipe, run, and see it combined', async () => {
  test.skip(!ollama, `port ${PORT} is taken`);
  const dir = mkdtempSync(join(tmpdir(), 'orquel-e2e-'));
  const { app, page } = await launch(dir);
  try {
    await api(page, (o) =>
      o.accounts.connect({
        provider: 'ollama',
        alias: 'local',
        key: null,
        preferred: true,
        baseUrl: null,
      }),
    );
    await page.reload();
    await page.locator('.shell').waitFor();
    await page.locator('.rail').getByRole('button', { name: /tasks/ }).click();

    // Keyboard only: open, type, choose the coordinator in the palette, propose.
    // Enabled once the accounts are loaded; focusing it earlier would make Enter do nothing.
    await expect(page.getByRole('button', { name: '+ plan' })).toBeEnabled();
    await page.getByRole('button', { name: '+ plan' }).focus();
    await page.keyboard.press('Enter');
    const dialog = page.getByRole('dialog', { name: 'plan with a coordinator' });
    await expect(dialog.getByLabel('what do you need?')).toBeFocused();
    await page.keyboard.type('explain rivers');
    await page.keyboard.press('Tab');
    await expect(dialog.getByRole('button', { name: /choose a model/ })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(
      page.getByRole('dialog', { name: 'model' }).getByRole('option', { name: /qwen3:4b/ }),
    ).toBeVisible();
    await page.keyboard.press('Enter');
    await expect(dialog.getByRole('button', { name: /qwen3:4b/ })).toBeVisible();
    await page.keyboard.press('Tab');
    await expect(dialog.getByRole('button', { name: 'propose a plan' })).toBeFocused();
    await page.keyboard.press('Enter');
    const steps = dialog.locator('.plan-step:not(.plan-final)');
    await expect(steps).toHaveCount(3);
    await expect(steps.nth(1)).toContainText('after #1');
    await expect(steps.nth(1)).toContainText('writes notes/draft.md');
    await steps.nth(2).getByRole('button', { name: 'remove step 3' }).click();
    await expect(steps).toHaveCount(2);
    await dialog.getByLabel('recipe name').fill('research then draft');
    await dialog.getByRole('button', { name: 'save as recipe' }).click();
    await expect(dialog.getByRole('status')).toHaveText('recipe saved.');
    await axe(page);
    await page.screenshot({ path: join(SHOTS, 'tasks-plan-1280.png') });
    await dialog.getByRole('button', { name: 'run plan' }).click();
    await expect(dialog).toBeHidden();

    // Steps in order, the final answer last, all done; the final one got both results.
    const tree = page.locator('.plan-tree');
    await expect(tree.locator('li')).toHaveText([
      /#1 gather facts/,
      /#2 write draft.*after #1/,
      /final answer/,
    ]);
    await expect(row(page, 'explain rivers')).toContainText('done');
    // A long step title truncates: the page itself never scrolls sideways (its own scroll pane included).
    for (const [w, h] of [
      [960, 640],
      [1280, 800],
      [1920, 1080],
    ] as const) {
      await app.evaluate(
        ({ BrowserWindow }, size) =>
          BrowserWindow.getAllWindows()[0]?.setContentSize(size.w, size.h),
        { w, h },
      );
      await page.waitForTimeout(150);
      const spill = await page.evaluate(() =>
        [document.documentElement, document.querySelector('.settings-page')].map((el) =>
          el ? el.scrollWidth - el.clientWidth : 0,
        ),
      );
      expect(spill, `${w}px`).toEqual([0, 0]);
    }
    await tree.getByRole('button', { name: /final answer/ }).click();
    const card = page.locator('.task-card');
    await expect(card).toContainText(
      'after: gather facts about the longest rivers of every continent and their basins, write draft',
    );
    await expect(card).toContainText('explain rivers'); // the user's words, not internal instructions
    await card.getByText('1 attempt').click();
    await expect(card.locator('.task-step')).toContainText('attempt 1 · done');

    // The recipe fills a new plan without asking the coordinator again.
    await page.getByRole('button', { name: '+ plan' }).click();
    const again = page.getByRole('dialog', { name: 'plan with a coordinator' });
    await again.getByRole('combobox').selectOption({ label: 'research then draft' });
    await expect(again.locator('.plan-step:not(.plan-final)')).toHaveCount(2);
    await again.getByRole('button', { name: 'cancel' }).click();

    // A failed task offers another model, never retries there by itself.
    await api(page, async (o) => {
      const [account] = await o.accounts.list();
      await o.tasks.create({
        title: 'broken',
        prompt: 'fail please',
        accountId: account?.id ?? '',
        model: 'qwen3:4b',
        effort: null,
      });
    });
    await expect(row(page, 'broken')).toContainText('failed');
    await row(page, 'broken').getByRole('button').click();
    await card.getByRole('button', { name: 'try another model' }).click();
    const retry = page.getByRole('dialog', { name: 'try another model' });
    await expect(retry.getByLabel('name')).toHaveValue('broken');
    await expect(retry.getByLabel('what to do')).toHaveValue('fail please');
    await page.screenshot({ path: join(SHOTS, 'tasks-plan-done-1280.png') });
  } finally {
    await app.close();
  }
});

test('closing with a task running asks first; notifications have their own switches', async () => {
  test.skip(!ollama, `port ${PORT} is taken`);
  const dir = mkdtempSync(join(tmpdir(), 'orquel-e2e-'));
  const { app, page } = await launch(dir);
  try {
    await api(page, async (o) => {
      await o.accounts.connect({
        provider: 'ollama',
        alias: 'local',
        key: null,
        preferred: true,
        baseUrl: null,
      });
      const [account] = await o.accounts.list();
      await o.tasks.create({
        title: 'slow one',
        prompt: 'slow one: slow',
        accountId: account?.id ?? '',
        model: 'qwen3:4b',
        effort: null,
      });
    });
    await expect
      .poll(() => api(page, async (o) => (await o.tasks.list()).tasks[0]?.state))
      .toBe('running');

    const visible = () =>
      app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.isVisible());
    const ask = page.getByRole('dialog', { name: 'close with 1 task running?' });
    await page.evaluate('window.orquel.window.close()');
    await expect(ask).toBeVisible();
    // Cancel is the safe choice: it has the focus, and the three buttons share one row.
    await expect(ask.getByRole('button', { name: 'cancel' })).toBeFocused();
    const tops = await ask
      .locator('.dialog-actions button')
      .evaluateAll((els) => [
        ...new Set(els.map((e) => Math.round(e.getBoundingClientRect().top))),
      ]);
    expect(tops).toHaveLength(1);
    await axe(page);
    await page.screenshot({ path: join(SHOTS, 'close-ask-1280.png') });
    await page.keyboard.press('Escape');
    await expect(ask).toBeHidden();
    expect(await visible()).toBe(true);

    // Keep in background: the window hides (the tray icon stays), the task keeps running.
    await page.evaluate('window.orquel.window.close()');
    await ask.getByRole('button', { name: 'keep in background' }).click();
    await expect.poll(visible).toBe(false);
    expect(await api(page, async (o) => (await o.tasks.list()).tasks[0]?.state)).toBe('running');
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.show());

    // Settings › notifications: real switches, saved at once.
    await page
      .locator('.rail')
      .getByRole('button', { name: /settings/ })
      .click();
    await page
      .getByRole('navigation', { name: 'settings sections' })
      .getByText('notifications')
      .click();
    const sound = page.getByRole('switch', { name: 'sound' });
    await expect(sound).not.toBeChecked();
    await expect(page.getByRole('switch', { name: 'task done' })).toBeChecked();
    await sound.click();
    await expect(sound).toBeChecked();
    expect(await api(page, async (o) => (await o.settings.get()).notifySound)).toBe(true);
    await sound.focus();
    await page.keyboard.press('Space');
    await expect(sound).not.toBeChecked();
    for (const theme of ['night', 'day'] as const) {
      await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme);
      await axe(page);
      for (const width of [960, 1280]) {
        await app.evaluate(({ BrowserWindow }, w) => {
          BrowserWindow.getAllWindows()[0]?.setContentSize(w, Math.round((w * 10) / 16));
        }, width);
        await page.waitForTimeout(150);
        // Every switch ends on the same right edge, centred on its label block.
        const edges = await page
          .locator('.switch')
          .evaluateAll((els) => [
            ...new Set(els.map((e) => Math.round(e.getBoundingClientRect().right))),
          ]);
        expect(edges).toHaveLength(1);
        // ...and on its label's row, never on a line of its own.
        const rows = await page.locator('.setting:has(.switch)').evaluateAll((els) =>
          els.map((e) => {
            const label = e.querySelector('.setting-text')?.getBoundingClientRect();
            const sw = e.querySelector('.switch')?.getBoundingClientRect();
            return !!label && !!sw && sw.top >= label.top && sw.bottom <= label.bottom + 1;
          }),
        );
        expect(rows.every(Boolean)).toBe(true);
        await page.screenshot({ path: join(SHOTS, `notifications-${width}-${theme}.png`) });
      }
    }

    // Stop and close: the app quits; the task will come back as interrupted.
    const closed = app.waitForEvent('close');
    await page.evaluate('window.orquel.window.close()');
    await ask.getByRole('button', { name: 'stop and close' }).click();
    await closed;
  } finally {
    await app.close().catch(() => undefined);
  }
});
