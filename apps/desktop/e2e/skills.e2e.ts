import AxeBuilder from '@axe-core/playwright';
import { _electron as electron, expect, test, type Page } from '@playwright/test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import type { Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startOllama, stopOllama, type Sent } from './agent-helpers';

// Skills end to end: write one, install two from a folder (the picker is stubbed in main), keep versions
// and go back to one, filter by scope, and see the skill reach a chat's model and be shown with the
// answer. Every control lines up at 960, 1280 and 1920, night and day.

const MAIN = join(__dirname, '../out/main/index.js');
const SHOTS = join(__dirname, '../../../test-results/screens');
const PORT = 11497;
const seen: Sent[] = [];
let ollama: Server | undefined;

test.beforeAll(async () => {
  ollama = await startOllama(PORT, (sent) => {
    seen.push(sent);
    return { text: 'short answer' };
  });
});
test.afterAll(() => stopOllama(ollama));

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
  await page.getByRole('button', { name: 'skills', exact: true }).click();
}
const rowsDoNotOverlap = (page: Page, rows: string) =>
  page.evaluate((selector) => {
    const bad: string[] = [];
    for (const row of document.querySelectorAll(selector)) {
      const kids = [...row.children] as HTMLElement[];
      kids.forEach((kid, i) => {
        const next = kids[i + 1];
        const a = kid.getBoundingClientRect();
        const b = next?.getBoundingClientRect();
        if (b && a.top < b.bottom && b.top < a.bottom && a.right > b.left + 1)
          bad.push(`${kid.textContent} runs over ${next?.textContent}`);
      });
    }
    return bad;
  }, rows);

const md = (name: string, description: string, text: string, extra = '') =>
  `---\nname: ${name}\ndescription: ${description}\n${extra}---\n${text}\n`;

test('skills: write, install, version, filter, and reach the model', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'orquel-e2e-'));
  // A folder with two skills, one of them with a script (zips are covered by the core's tests).
  const folder = mkdtempSync(join(tmpdir(), 'orquel-skills-'));
  const put = (path: string, text: string) => {
    mkdirSync(join(folder, path, '..'), { recursive: true });
    writeFileSync(join(folder, path), text);
  };
  put(
    'review/SKILL.md',
    md(
      'review format',
      'How to write a code review that people can act on, with the most important findings first and every claim tied to a line',
      'List findings by severity.',
    ),
  );
  put(
    'tests/SKILL.md',
    md('run the tests', 'Runs the test suite', 'Run scripts/test.sh', 'kind: tool\n'),
  );
  put('tests/scripts/test.sh', 'pnpm test');
  const app = await electron.launch({
    args: [MAIN, `--user-data-dir=${dir}`, '--lang=en-US'],
    env: { ...process.env, ORQUEL_OLLAMA_URL: `http://127.0.0.1:${PORT}` },
  });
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
    await page.getByRole('button', { name: 'skills', exact: true }).click();
    await expect(page.getByText('no skills yet')).toBeVisible({ timeout: 15_000 });
    await expect(page.getByRole('heading', { name: 'what a skill does' })).toBeVisible();
    await page.screenshot({ path: join(SHOTS, '1280-night-skills-empty.png') });
    await axe(page);

    // A new skill, keyboard only: the dialog opens with the focus in its first field.
    await page.getByRole('button', { name: 'new skill' }).click();
    const editor = page.getByRole('dialog', { name: 'new skill' });
    await expect(page.getByRole('combobox', { name: 'applies to' })).toBeFocused();
    const body = editor.getByRole('textbox', { name: 'SKILL.md' });
    await body.fill('no frontmatter');
    await expect(editor.getByText('it needs a frontmatter block')).toBeVisible();
    await expect(editor.getByRole('button', { name: 'create skill' })).toBeDisabled();
    // Typed text is never lost to a click outside.
    await page.mouse.click(5, 5);
    await expect(editor).toBeVisible();
    await body.fill(md('answer style', 'Short, plain answers', 'Answer in at most two sentences.'));
    await expect(editor.getByText('reads as “answer style” · instruction')).toBeVisible();
    await axe(page);
    await page.screenshot({ path: join(SHOTS, '1280-night-skills-editor.png') });
    // Tab from the text reaches cancel, then create.
    await body.press('Tab');
    await page.keyboard.press('Tab');
    await expect(editor.getByRole('button', { name: 'create skill' })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(editor).toBeHidden();
    const status = page.locator('.skills-main [role="status"]');
    await expect(status).toHaveText('answer style created');

    // Install from a folder: both skills are read, one is chosen, its script is named before install.
    await app.evaluate(({ dialog }, p) => {
      dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [p] })) as never;
    }, folder);
    await page.getByRole('button', { name: 'install', exact: true }).click();
    const install = page.getByRole('dialog', { name: 'install a skill' });
    await install.getByText('folder', { exact: true }).click();
    await install.getByRole('button', { name: 'choose…' }).click();
    await expect(install.getByLabel('2 skills found · which one')).toBeVisible();
    await install.getByLabel('2 skills found · which one').selectOption({ label: 'run the tests' });
    await expect(install.getByText('1 file · 1 script')).toBeVisible();
    await expect(install.getByText('scripts never run by themselves')).toBeVisible();
    await axe(page);
    await page.screenshot({ path: join(SHOTS, '1280-night-skills-install.png') });
    await install.getByRole('button', { name: 'install', exact: true }).click();
    await expect(install).toBeHidden();
    await expect(status).toHaveText('run the tests installed');
    // The other skill of the same folder can still be installed.
    await page.getByRole('button', { name: 'install', exact: true }).click();
    await install.getByText('folder', { exact: true }).click();
    await install.getByRole('button', { name: 'choose…' }).click();
    await install.getByRole('button', { name: 'install', exact: true }).click();
    await expect(status).toHaveText('review format installed');
    await expect(page.locator('.skill-row')).toHaveCount(3);

    // Versions: an edit is a new version; an old one can be used again.
    await page.getByRole('button', { name: /answer style/ }).click();
    await page.getByRole('button', { name: 'edit', exact: true }).click();
    const edit = page.getByRole('dialog', { name: 'edit answer style' });
    await edit
      .getByRole('textbox', { name: 'SKILL.md' })
      .fill(md('answer style', 'Short, plain answers', 'Answer in one sentence.'));
    await edit.getByRole('button', { name: 'save new version' }).click();
    await expect(status).toHaveText('answer style saved as a new version');
    await expect(page.locator('.skill-card')).toContainText('v2');
    await page.getByRole('button', { name: 'history' }).click();
    const history = page.getByRole('dialog', { name: 'history of answer style' });
    await history.getByText('v1', { exact: true }).click();
    await expect(history.locator('.skill-body')).toContainText('at most two sentences');
    await axe(page);
    await history.getByRole('button', { name: 'use v1 again' }).click();
    await expect(status).toHaveText('answer style: the older version is now the newest');
    await expect(page.locator('.skill-card')).toContainText('v3');

    // A click outside closes a dialog with nothing typed in it.
    await page.getByRole('button', { name: 'history' }).click();
    await page.mouse.click(5, 5);
    await expect(history).toBeHidden();

    // Filters: the chosen level is marked and the list follows it.
    const filters = page.getByRole('radiogroup', { name: 'show skills that apply to' });
    await filters.getByText(/^account \d/).click();
    await expect(page.getByText('no skills apply at this level.')).toBeVisible();
    await filters.getByText(/^global \d/).click();
    await expect(page.locator('.skill-row')).toHaveCount(3);
    const mark = await filters
      .locator('.skills-filter:has(:checked)')
      .evaluate((el) => getComputedStyle(el).boxShadow);
    const live = await page.evaluate(() =>
      getComputedStyle(document.documentElement).getPropertyValue('--live').trim(),
    );
    expect(mark).toContain('-2px');
    expect(live).not.toBe('');

    // Turned off, a skill no longer reaches the model.
    await page.getByRole('button', { name: /review format/ }).click();
    await page.getByRole('button', { name: 'turn off' }).click();
    await expect(status).toHaveText('review format is off');

    for (const [w, h] of [
      [960, 640],
      [1280, 800],
      [1920, 1080],
    ] as const)
      for (const t of ['night', 'day'] as const) {
        await theme(page, t);
        await size(w, h);
        await page.waitForTimeout(150);
        await page.screenshot({ path: join(SHOTS, `${w}-${t}-skills.png`) });
        expect(await rowsDoNotOverlap(page, '.skill-row-button')).toEqual([]);
        expect(await page.evaluate('document.documentElement.scrollWidth <= innerWidth')).toBe(
          true,
        );
      }
    await theme(page, 'night');
    await size(1280, 800);
    await axe(page);

    // In a chat: the skill reaches the model as its system instructions and shows with the answer.
    await page.getByRole('button', { name: 'conversations', exact: true }).click();
    await page.getByRole('button', { name: 'use local models' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'start' }).click();
    await expect(page.getByRole('contentinfo')).toContainText('ollama');
    await page.keyboard.press('Control+k');
    await page
      .getByRole('dialog', { name: 'model' })
      .getByRole('option', { name: /qwen3:14b/ })
      .dblclick();
    await page.getByRole('button', { name: 'browser in this chat' }).click(); // off: no tools at all
    const box = page.getByRole('combobox', { name: 'message' });
    await box.fill('hello');
    await box.press('Enter');
    await expect(page.getByText('short answer')).toBeVisible();
    const system = seen.at(-1)?.messages[0];
    expect(system?.role).toBe('system');
    expect(system?.content).toContain('Answer in at most two sentences.');
    expect(system?.content).toContain('Run scripts/test.sh');
    expect(system?.content).not.toContain('List findings by severity.');
    const skills = page.locator('.answer-skills');
    await expect(skills).toContainText('skills: answer style, run the tests');
    await skills.locator('summary').click();
    // No project and no browser here: the tool skill reaches the model as text only, and says why.
    await expect(skills).toContainText(
      'run the tests · global · text only: this chat gives the model no tools',
    );
    await page.screenshot({ path: join(SHOTS, '1280-night-skills-in-chat.png') });
    await axe(page);
  } finally {
    await app.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});
