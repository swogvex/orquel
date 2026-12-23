import { _electron as electron, expect, test } from '@playwright/test';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startOllama, stopOllama } from './agent-helpers';

// Edges that broke before: every list has the same arrow as the model button, a chat's header stays
// inside its panel with several panels open, and permission texts keep room to be read. In Spanish,
// the longer language.

const PORT = 11551;
const MAIN = join(__dirname, '../out/main/index.js');
// Outside AppData: the system temp folder is protected, so it cannot hold a project.
const WORK = join(__dirname, '../../../test-results/layout/a-project-with-a-long-folder-name');

test('lists, chat headers and permission rows keep their edges at every size', async () => {
  test.setTimeout(90_000);
  const ollama = await startOllama(PORT, () => ({ text: 'ok' }));
  test.skip(!ollama, `port ${PORT} is taken`);
  mkdirSync(WORK, { recursive: true });
  const dir = mkdtempSync(join(tmpdir(), 'orquel-e2e-'));
  const app = await electron.launch({
    args: [MAIN, `--user-data-dir=${dir}`, '--lang=es'],
    env: { ...process.env, ORQUEL_OLLAMA_URL: `http://127.0.0.1:${PORT}` },
  });
  const page = await app.firstWindow();
  try {
    await page.locator('.shell').waitFor();
    await page.evaluate('window.orquel.app.recoveryStatus()');
    await app.evaluate(({ dialog }, path) => {
      dialog.showOpenDialog = (() =>
        Promise.resolve({ canceled: false, filePaths: [path] })) as never;
    }, WORK);
    await page
      .getByRole('button', { name: /modelos locales/ })
      .first()
      .click();
    await page
      .getByRole('dialog')
      .getByRole('button', { name: /empezar/ })
      .click();
    await expect(page.locator('.chat-head')).toBeVisible({ timeout: 15_000 });
    await page.evaluate('window.orquel.projects.choose()');
    await page.reload();
    const size = (w: number, h: number) =>
      app.evaluate(
        ({ BrowserWindow }, [width, height]) =>
          BrowserWindow.getAllWindows()[0]?.setContentSize(width, height),
        [w, h] as const,
      );
    const picker = page.locator('.chat-project select').first();
    await expect(picker).toBeVisible();
    const look = await picker.evaluate((select) => {
      const icon = getComputedStyle(select, '::picker-icon');
      const model = [...document.querySelectorAll('.chat-head button')].find((b) =>
        b.textContent?.includes('▾'),
      );
      const centre = (e: Element) => {
        const r = e.getBoundingClientRect();
        return r.top + r.height / 2;
      };
      return {
        arrow: icon.content,
        end: icon.insetInlineEnd,
        modelEnd: model && getComputedStyle(model).paddingInlineEnd,
        off: model ? Math.abs(centre(select) - centre(model)) : 99,
      };
    });
    expect(look.arrow).toContain('▾');
    expect(look.end).toBe(look.modelEnd);
    expect(look.off).toBeLessThanOrEqual(1);
    await picker.selectOption({ index: 1 });

    const escapes = () =>
      page.evaluate(() =>
        [...document.querySelectorAll('.chat-head')].flatMap((head) => {
          const box = head.getBoundingClientRect();
          return [...head.querySelectorAll('*')]
            .filter(
              (e) =>
                e.checkVisibility({ visibilityProperty: true }) &&
                !e.closest('.visually-hidden, option'),
            )
            .filter((e) => {
              const r = e.getBoundingClientRect();
              return r.width > 2 && (r.right > box.right + 1 || r.left < box.left - 1);
            })
            .map((e) => `${e.tagName}.${e.className} ${e.textContent}`);
        }),
      );
    for (const panels of [1, 2, 3]) {
      if (panels > 1) await page.keyboard.press('Control+\\');
      await expect(page.locator('.chat-head')).toHaveCount(panels);
      for (const [w, h] of [
        [960, 640],
        [1280, 800],
        [1920, 1080],
      ] as const) {
        await size(w, h);
        await expect.poll(escapes, `${panels} panels at ${w}`).toEqual([]);
      }
    }

    await page.getByRole('button', { name: 'ajustes', exact: true }).click();
    await page
      .getByRole('navigation', { name: /ajustes/ })
      .getByRole('button', { name: /permisos/ })
      .click();
    await expect(page.locator('.permission-page .setting-text').first()).toBeVisible();
    for (const [w, h] of [
      [960, 640],
      [1280, 800],
      [1920, 1080],
    ] as const) {
      await size(w, h);
      await expect
        .poll(
          () =>
            page
              .locator('.permission-page .setting-text')
              .evaluateAll((all) => Math.min(...all.map((e) => e.getBoundingClientRect().width))),
          `permission texts at ${w}`,
        )
        .toBeGreaterThan(220);
    }
  } finally {
    await app.close();
    stopOllama(ollama);
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  }
});
