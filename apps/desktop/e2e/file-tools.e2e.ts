import AxeBuilder from '@axe-core/playwright';
import { _electron as electron, expect, test, type Page } from '@playwright/test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// File tools end to end, against a fake Ollama that reports tool use: a chat works in a project
// folder, the model asks to write a file, the card waits for a yes, and only then is it written.

const MAIN = join(__dirname, '../out/main/index.js');
const SHOTS = join(__dirname, '../../../test-results/screens');
const WORK = join(__dirname, '../../../test-results/file-tools');
const PORT = 11499;
const CONTENT = 'hola\n'.repeat(40) + 'a very long line '.repeat(20);
let ollama: Server | undefined;

const startOllama = () =>
  new Promise<Server>((resolve, reject) => {
    const server = createServer((req, res) => {
      let body = '';
      req.on('data', (c: Buffer) => (body += c.toString()));
      req.on('end', () => {
        const json = (v: unknown) =>
          res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(v));
        if (req.url === '/api/tags') return json({ models: [{ name: 'qwen3:14b' }] });
        if (req.url === '/api/show')
          return json({
            capabilities: ['completion', 'tools'],
            model_info: { 'qwen3.context_length': 40960 },
          });
        if (req.url === '/api/chat') {
          const sent = JSON.parse(body) as {
            tools?: unknown[];
            messages: { role: string; content: string }[];
          };
          const answered = sent.messages.some((m) => m.role === 'tool');
          const asked = sent.messages.filter((m) => m.role === 'user').at(-1)?.content;
          // "run the script": a command off the list, so it waits for a yes.
          const call =
            asked === 'run the script'
              ? {
                  name: 'run_command',
                  arguments: { command: 'node', args: ['hi.js', 'from orquel'] },
                }
              : {
                  name: 'write_file',
                  arguments: { path: 'docs/notes-from-the-meeting.md', content: CONTENT },
                };
          res.writeHead(200, { 'content-type': 'application/x-ndjson' });
          const line = (v: unknown) => res.write(JSON.stringify(v) + '\n');
          if (sent.tools && !answered)
            line({
              message: {
                role: 'assistant',
                content: 'on it',
                tool_calls: [{ function: call }],
              },
              done: false,
            });
          else line({ message: { role: 'assistant', content: 'saved' }, done: false });
          line({ message: { role: 'assistant', content: '' }, done: true, done_reason: 'stop' });
          return res.end();
        }
        res.writeHead(404).end();
      });
    });
    server.once('error', reject);
    server.listen(PORT, '127.0.0.1', () => resolve(server));
  });

test.beforeAll(async () => {
  ollama = await startOllama().catch(() => undefined);
});
test.afterAll(() => {
  ollama?.closeAllConnections();
  ollama?.close();
});

const axe = async (page: Page) =>
  expect(
    (
      await new AxeBuilder({ page })
        .setLegacyMode(true)
        .withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'])
        .analyze()
    ).violations,
  ).toEqual([]);
async function theme(page: Page, name: 'night' | 'day') {
  await page.getByRole('button', { name: 'settings', exact: true }).click();
  await page
    .getByRole('navigation', { name: 'settings sections' })
    .getByRole('button', { name: 'appearance' })
    .click();
  await page.getByRole('radiogroup', { name: 'theme' }).getByText(name, { exact: true }).click();
  await expect(page.locator(':root')).toHaveAttribute('data-theme', name);
  await page.getByRole('button', { name: 'conversations', exact: true }).click();
}
/** Neighbouring cells of one step line never run into each other. */
const stepsOverlap = (page: Page) =>
  page.evaluate(() => {
    const bad: string[] = [];
    for (const row of document.querySelectorAll('.tool-step')) {
      const kids = ([...row.children] as HTMLElement[]).filter((k) => k.tagName === 'SPAN');
      kids.forEach((kid, i) => {
        const a = kid.getBoundingClientRect();
        const b = kids[i + 1]?.getBoundingClientRect();
        if (b && a.top < b.bottom && b.top < a.bottom && a.right > b.left + 1)
          bad.push(`${kid.textContent} runs over ${kids[i + 1]?.textContent}`);
      });
    }
    return bad;
  });

const NOTES = 'docs/notes-from-the-meeting.md';

/** The app with local models on, one project folder added, and a new chat in it with qwen3. */
async function inProject(existing?: string) {
  const dir = mkdtempSync(join(tmpdir(), 'orquel-e2e-'));
  rmSync(WORK, { recursive: true, force: true });
  const folder = join(WORK, 'meeting-site');
  mkdirSync(join(folder, 'docs'), { recursive: true });
  if (existing !== undefined) writeFileSync(join(folder, NOTES), existing);
  writeFileSync(join(folder, 'hi.js'), 'console.log("hi", process.argv[2]); process.exit(2)');
  const app = await electron.launch({
    args: [MAIN, `--user-data-dir=${dir}`, '--lang=en-US'],
    env: { ...process.env, ORQUEL_OLLAMA_URL: `http://127.0.0.1:${PORT}` },
  });
  const close = async () => {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
    rmSync(WORK, { recursive: true, force: true });
  };
  const page = await app.firstWindow();
  const size = (w: number, h: number) =>
    app.evaluate(
      ({ BrowserWindow }, [w, h]) => {
        const win = BrowserWindow.getAllWindows()[0];
        win?.unmaximize();
        win?.setContentSize(w, h);
      },
      [w, h] as const,
    );
  try {
    await page.locator('.shell').waitFor();
    await size(1280, 800);
    await page.evaluate('window.orquel.app.recoveryStatus()');
    await page.getByRole('button', { name: 'use local models' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'start' }).click();
    await expect(page.getByRole('contentinfo')).toContainText('ollama');
    await app.evaluate(({ dialog }, p) => {
      dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [p] })) as never;
    }, folder);
    await page.getByRole('button', { name: 'projects', exact: true }).click();
    await page.getByRole('button', { name: 'add folder' }).click();
    await expect(page.locator('.project-row')).toHaveCount(1, { timeout: 15_000 });
    await page.getByRole('button', { name: 'conversations', exact: true }).click();
    await page.keyboard.press('Control+k');
    await page
      .getByRole('dialog', { name: 'model' })
      .getByRole('option', { name: /qwen3:14b/ })
      .dblclick();
    const picker = page.getByRole('combobox', { name: 'project', exact: true });
    await expect(picker).toHaveValue('');
    await picker.selectOption({ label: 'meeting-site' });
  } catch (error) {
    await close();
    throw error;
  }
  const box = page.getByRole('combobox', { name: 'message' });
  return { page, folder, box, size, close };
}

test('file tools: a chat in a project asks before writing, then writes', async () => {
  test.skip(!ollama, `port ${PORT} is taken`);
  const { page, folder, box, size, close } = await inProject();
  try {
    await box.fill('write the notes');
    await box.press('Enter');
    const card = page.locator('.approval-card');
    await expect(card).toContainText(`write ${NOTES}?`);
    await expect(page.locator('.composer-obi-text [data-on]')).toHaveText('needs your yes');
    // Nothing is written before the yes; focus stays in the box the person was typing in.
    expect(existsSync(join(folder, NOTES))).toBe(false);
    await expect(box).toBeFocused();
    await card.getByText('see the new content').click();
    expect(await stepsOverlap(page)).toEqual([]);
    await axe(page);
    for (const [w, h] of [
      [1280, 800],
      [960, 640],
    ] as const) {
      await size(w, h);
      for (const t of ['night', 'day'] as const) {
        await theme(page, t);
        await page.waitForTimeout(300);
        await page.screenshot({ path: join(SHOTS, `${w}-${t}-approval.png`) });
      }
      expect(await page.evaluate('document.documentElement.scrollWidth <= innerWidth')).toBe(true);
      expect(await stepsOverlap(page)).toEqual([]);
    }
    await theme(page, 'night');

    await card.getByRole('button', { name: 'allow once' }).click();
    await expect(card).toHaveCount(0);
    await expect(page.locator('.tool-step[data-state="done"]')).toHaveCount(1);
    await expect(page.locator('.turn').last()).toContainText('saved');
    expect(readFileSync(join(folder, NOTES), 'utf8')).toBe(CONTENT);
    await page.screenshot({ path: join(SHOTS, '960-night-tool-done.png') });
  } finally {
    await close();
  }
});

test('approvals: [!] counts what waits, answers it, logs it, and the answer can be undone', async () => {
  test.skip(!ollama, `port ${PORT} is taken`);
  const { page, folder, box, size, close } = await inProject('old notes');
  const rail = page.getByRole('navigation', { name: 'sections' });
  const inbox = rail.getByRole('button', { name: /^approvals/ });
  const waiting = page.locator('.approvals-waiting .approval-card');
  try {
    // Empty states first: nothing waits, nothing logged.
    await inbox.click();
    await expect(page.getByText('nothing waits for your yes')).toBeVisible();
    await expect(page.getByText('no agent actions yet')).toBeVisible();
    await page.screenshot({ path: join(SHOTS, '1280-night-approvals-empty.png') });
    await page.getByRole('button', { name: 'conversations', exact: true }).click();

    await box.fill('write the notes');
    await box.press('Enter');
    await expect(page.locator('.approval-card')).toBeVisible();
    // One real count, on the rail and in its spoken name (P06 #9).
    await expect(inbox).toHaveAccessibleName('approvals, 1 waits for your yes');
    await expect(rail.locator('.rail-count')).toHaveText('1');
    await inbox.click();
    await expect(waiting).toContainText(`write ${NOTES}?`);
    await expect(waiting).toContainText('meeting-site');
    await expect(waiting).toBeFocused();
    await axe(page);
    for (const [w, h] of [
      [1280, 800],
      [960, 640],
    ] as const) {
      await size(w, h);
      for (const t of ['night', 'day'] as const) {
        await theme(page, t);
        await inbox.click();
        await page.waitForTimeout(300);
        await page.screenshot({ path: join(SHOTS, `${w}-${t}-approvals.png`) });
      }
      expect(await page.evaluate('document.documentElement.scrollWidth <= innerWidth')).toBe(true);
    }
    // Narrow: two tabs, one pane at a time (P06 #4).
    await expect(page.getByRole('tablist', { name: 'approvals' })).toBeVisible();
    await expect(page.locator('.approvals-log')).toBeHidden();
    await axe(page);
    await theme(page, 'night');
    await inbox.click();

    await waiting.getByRole('button', { name: 'allow once' }).click();
    await expect(page.getByText('nothing waits for your yes')).toBeVisible();
    await expect(inbox).toHaveAccessibleName('approvals');
    // The log: one row per action, its result named, the full detail on opening it (P06 #1, #2).
    const row = page.locator('.activity-row').first();
    await expect(row).toHaveAttribute('data-outcome', 'done');
    await expect(row).toContainText('write');
    await row.locator('summary').click();
    await expect(row.locator('.activity-detail')).toContainText('you allowed');
    await axe(page);
    await page.screenshot({ path: join(SHOTS, '960-night-activity.png') });
    await page.getByLabel('decision').selectOption({ label: 'you denied' });
    await expect(page.getByText('no agent actions yet')).toBeVisible();
    await page.getByLabel('decision').selectOption({ label: 'all' });
    await expect(page.locator('.activity-row')).toHaveCount(1);

    // Back in the chat: undo puts the file back as it was.
    await row.locator('summary').click();
    await row.getByRole('button', { name: 'open the chat' }).click();
    await expect(page.locator('.turn').last()).toContainText('saved');
    expect(readFileSync(join(folder, NOTES), 'utf8')).toBe(CONTENT);
    await page.getByRole('button', { name: 'undo these changes' }).click();
    const dialog = page.getByRole('dialog', { name: 'undo the file changes of this answer?' });
    await expect(dialog).toBeVisible();
    await page.screenshot({ path: join(SHOTS, '960-night-undo.png') });
    await dialog.getByRole('button', { name: 'undo changes' }).click();
    await expect(page.getByText('1 file put back')).toBeVisible();
    expect(readFileSync(join(folder, NOTES), 'utf8')).toBe('old notes');
  } finally {
    await close();
  }
});

test('commands: an unlisted one waits for a yes and shows its output; the list is edited in settings', async () => {
  test.skip(!ollama, `port ${PORT} is taken`);
  const { page, box, size, close } = await inProject();
  try {
    await box.fill('run the script');
    await box.press('Enter');
    const card = page.locator('.approval-card');
    await expect(card).toContainText('run node hi.js "from orquel"?');
    await expect(card).toContainText('cannot put those changes back');
    await expect(card.getByRole('button', { name: 'always allow this command' })).toHaveCount(0);
    await axe(page);
    for (const t of ['night', 'day'] as const) {
      await theme(page, t);
      await page.waitForTimeout(300);
      await page.screenshot({ path: join(SHOTS, `1280-${t}-command-asks.png`) });
    }
    await theme(page, 'night');
    await card.getByRole('button', { name: 'allow once' }).click();
    const step = page.locator('.tool-step').last();
    await expect(step).toHaveAttribute('data-state', 'done');
    await expect(step).toContainText('exit code 2');
    await step.getByText('output').click();
    await expect(step.locator('pre')).toHaveText('hi from orquel');
    await size(960, 640);
    await page.waitForTimeout(200);
    await page.screenshot({ path: join(SHOTS, '960-night-command-output.png') });
    expect(await page.evaluate('document.documentElement.scrollWidth <= innerWidth')).toBe(true);

    // Settings › permissions: the list, add one, refuse an install, remove it again.
    await page.getByRole('button', { name: 'settings', exact: true }).click();
    await page
      .getByRole('navigation', { name: 'settings sections' })
      .getByRole('button', { name: 'permissions' })
      .click();
    const list = page.locator('.allowlist');
    await expect(list.locator('.allowlist-entry').first()).toBeVisible();
    await expect(list).toContainText('git status');
    const field = list.getByRole('textbox', { name: 'command to add' });
    await field.fill('npm install');
    await field.press('Enter');
    await expect(list.getByRole('status')).toContainText('cannot run without asking');
    await field.fill('node hi.js');
    await field.press('Enter');
    await expect(list.getByRole('status')).toHaveText('"node hi.js" added');
    await list.getByText('node hi.js', { exact: true }).scrollIntoViewIfNeeded();
    await axe(page);
    for (const [w, h] of [
      [960, 640],
      [1280, 800],
    ] as const) {
      await size(w, h);
      await list.scrollIntoViewIfNeeded();
      await page.waitForTimeout(200);
      await page.screenshot({ path: join(SHOTS, `${w}-night-allowlist.png`) });
      expect(await page.evaluate('document.documentElement.scrollWidth <= innerWidth')).toBe(true);
    }
    await list.getByRole('button', { name: 'remove node hi.js' }).click();
    await expect(list.getByRole('status')).toHaveText('"node hi.js" removed');
  } finally {
    await close();
  }
});
