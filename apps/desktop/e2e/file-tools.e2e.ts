import AxeBuilder from '@axe-core/playwright';
import { _electron as electron, expect, test, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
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
/**
 * A chat working in a new project folder. The folder sits inside this repository, so without `git`
 * the test switches "own copy" off (changes go straight to the folder); with it, the folder is its
 * own repository and every chat changes its own worktree first.
 */
async function inProject(existing?: string, opts: { git?: boolean } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'orquel-e2e-'));
  rmSync(WORK, { recursive: true, force: true });
  const folder = join(WORK, 'meeting-site');
  mkdirSync(join(folder, 'docs'), { recursive: true });
  if (existing !== undefined) writeFileSync(join(folder, NOTES), existing);
  writeFileSync(join(folder, 'hi.js'), 'console.log("hi", process.argv[2]); process.exit(2)');
  if (opts.git) {
    const git = (...args: string[]) =>
      execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: folder });
    git('init', '-q', '-b', 'main');
    git('config', 'core.autocrlf', 'false');
    git('add', '-A');
    git('commit', '-q', '-m', 'first');
  }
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
    const own = page.getByRole('checkbox', {
      name: 'each chat works in its own git copy of meeting-site',
    });
    await expect(own).toBeChecked(); // on by default
    if (!opts.git) {
      await own.uncheck();
      await expect(page.getByText('meeting-site: chats change the folder directly')).toBeVisible();
    }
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

test('review: a chat in a git project changes its own copy; the review applies it', async () => {
  test.skip(!ollama, `port ${PORT} is taken`);
  const { page, folder, box, size, close } = await inProject('old notes', { git: true });
  const bar = page.locator('.review-bar');
  try {
    await box.fill('write the notes');
    await box.press('Enter');
    await page.locator('.approval-card').getByRole('button', { name: 'allow once' }).click();
    await expect(page.locator('.turn').last()).toContainText('saved');
    // The folder is untouched; the composer says what waits, without moving.
    expect(readFileSync(join(folder, NOTES), 'utf8')).toBe('old notes');
    const composer = page.locator('.composer');
    const before = await composer.boundingBox();
    await expect(bar).toContainText('1 file changed');
    expect((await composer.boundingBox())?.height).toBe(before?.height);
    await page.screenshot({ path: join(SHOTS, '1280-night-review-bar.png') });

    await bar.getByRole('button', { name: 'review the changes of this chat' }).click();
    const dialog = page.getByRole('dialog', { name: 'review changes' });
    await expect(dialog).toBeVisible();
    const file = dialog.getByRole('button', { name: /notes-from-the-meeting/ });
    await expect(file).toBeFocused();
    await expect(file).toHaveAttribute('aria-current', 'true');
    await expect(dialog.locator('.diff-line[data-kind="del"]')).toContainText('old notes');
    await expect(dialog.locator('.diff-line[data-kind="add"]').first()).toContainText('hola');
    await expect(dialog.locator('.review-actions .dialog-status')).toHaveText(
      '1 of 1 file will be applied',
    );
    await axe(page);
    for (const [w, h] of [
      [1920, 1080],
      [1280, 800],
      [960, 640],
    ] as const) {
      await size(w, h);
      for (const t of ['night', 'day'] as const) {
        // The theme lives in settings, behind the modal: close, switch, open again.
        await page.keyboard.press('Escape');
        await theme(page, t);
        await page.getByRole('button', { name: 'conversations', exact: true }).click();
        await bar.getByRole('button', { name: 'review the changes of this chat' }).click();
        await expect(dialog.locator('.diff-line').first()).toBeVisible();
        await page.waitForTimeout(300);
        await page.screenshot({ path: join(SHOTS, `${w}-${t}-review.png`) });
      }
      // Each pane keeps inside the dialog; nothing spills sideways.
      const box_ = await dialog.boundingBox();
      for (const pane of ['.review-files', '.review-diff', '.review-actions']) {
        const b = await dialog.locator(pane).boundingBox();
        expect(b && box_ && b.x + b.width <= box_.x + box_.width + 1).toBe(true);
      }
    }
    // 150 % text: the panes still fit the dialog.
    await page.evaluate(() => (document.documentElement.style.fontSize = '150%'));
    await page.waitForTimeout(300);
    await page.screenshot({ path: join(SHOTS, '960-day-review-150.png') });
    const big = await dialog.boundingBox();
    for (const pane of ['.review-files', '.review-diff', '.review-actions']) {
      const b = await dialog.locator(pane).boundingBox();
      expect(b && big && b.x + b.width <= big.x + big.width + 1).toBe(true);
    }
    await page.evaluate(() => (document.documentElement.style.fontSize = ''));
    await page.keyboard.press('Escape');
    await theme(page, 'night');
    await page.getByRole('button', { name: 'conversations', exact: true }).click();
    await bar.getByRole('button', { name: 'review the changes of this chat' }).click();

    // Leaving the only file out disables apply; the box says why.
    await dialog.getByRole('checkbox', { name: `include ${NOTES}` }).uncheck();
    await expect(dialog.getByRole('button', { name: 'apply to project' })).toBeDisabled();
    await dialog.getByRole('checkbox', { name: `include ${NOTES}` }).check();
    // Three ways out: Esc here, the backdrop and × are shared with every dialog.
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    // Keyboard only: open, leave the file out and back in with Space, apply with Enter.
    await bar.getByRole('button', { name: 'review the changes of this chat' }).focus();
    await page.keyboard.press('Enter');
    await expect(file).toBeFocused();
    const include = dialog.getByRole('checkbox', { name: `include ${NOTES}` });
    await include.focus();
    await page.keyboard.press('Space');
    await expect(include).not.toBeChecked();
    await page.keyboard.press('Space');
    await expect(include).toBeChecked();
    await dialog.getByRole('button', { name: 'apply to project' }).focus();
    await page.keyboard.press('Enter');
    await expect(dialog).toBeHidden();
    await expect(page.locator('.composer-status')).toContainText('1 file applied, not committed');
    expect(readFileSync(join(folder, NOTES), 'utf8')).toBe(CONTENT);
    // Its undo went with the copy.
    await expect(page.getByRole('button', { name: 'undo these changes' })).toHaveCount(0);
    await page.screenshot({ path: join(SHOTS, '960-night-review-applied.png') });
  } finally {
    await close();
  }
});
