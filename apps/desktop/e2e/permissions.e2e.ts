import AxeBuilder from '@axe-core/playwright';
import { _electron as electron, expect, test, type Page } from '@playwright/test';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';

// Projects and permission rules end to end: the folder picker is stubbed in main (the page never
// names a path), refusals show their reason, rules inherit and reset, and every control lines up.

const MAIN = join(__dirname, '../out/main/index.js');
const SHOTS = join(__dirname, '../../../test-results/screens');
// Outside AppData: the system temp folder is protected, so it cannot hold a project.
const WORK = join(__dirname, '../../../test-results/projects');

async function launch(userData: string) {
  const app = await electron.launch({
    args: [MAIN, `--user-data-dir=${userData}`, '--lang=en-US'],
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
/** Switches the theme the way a user does (settings › appearance), then comes back to projects. */
async function theme(page: Page, name: 'night' | 'day') {
  await page.getByRole('button', { name: 'settings', exact: true }).click();
  await page
    .getByRole('navigation', { name: 'settings sections' })
    .getByRole('button', { name: 'appearance' })
    .click();
  await page.getByRole('radiogroup', { name: 'theme' }).getByText(name, { exact: true }).click();
  await expect(page.locator(':root')).toHaveAttribute('data-theme', name);
  await page.getByRole('button', { name: 'projects', exact: true }).click();
}
const rowsDoNotOverlap = (page: Page, rows: string) =>
  page.evaluate((selector) => {
    const bad: string[] = [];
    for (const row of document.querySelectorAll(selector)) {
      const kids = [...row.children] as HTMLElement[];
      kids.forEach((kid, i) => {
        if (kid.scrollWidth > kid.clientWidth + 1 && getComputedStyle(kid).overflow === 'visible')
          bad.push(`${kid.textContent} overflows its box`);
        const next = kids[i + 1];
        const a = kid.getBoundingClientRect();
        const b = next?.getBoundingClientRect();
        // Only neighbours on the same line can run into each other.
        if (b && a.top < b.bottom && b.top < a.bottom && a.right > b.left + 1)
          bad.push(`${kid.textContent} runs over ${next?.textContent}`);
      });
    }
    return bad;
  }, rows);

test('projects: add, refuse, open their permissions, set and reset rules', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'orquel-e2e-'));
  rmSync(WORK, { recursive: true, force: true });
  const folder = (name: string) => {
    const path = join(WORK, name);
    mkdirSync(path, { recursive: true });
    return path;
  };
  const { app, page } = await launch(dir);
  const pick = (path: string) =>
    app.evaluate(({ dialog }, p) => {
      dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [p] })) as never;
    }, path);
  try {
    await page.getByRole('button', { name: 'projects', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'projects' })).toBeVisible();
    // First start: the core opens the new database once its key is saved, which can take a while.
    await expect(page.getByText('no projects yet')).toBeVisible({ timeout: 15_000 });
    await page.screenshot({ path: join(SHOTS, '1280-night-projects-empty.png') });

    const add = page.getByRole('button', { name: 'add folder' });
    const status = page.locator('.section-head [role="status"]');
    // Too broad or protected: the profile itself is refused, with the reason.
    await pick(homedir());
    await add.click();
    await expect(status).toContainText('too broad or protected');
    await pick(folder('swogvex-web'));
    await add.click();
    await expect(status).toHaveText('swogvex-web added');
    await pick(folder('swogvex-web/src'));
    await add.click();
    await expect(status).toContainText('inside a project you already added');
    await pick(folder('a-project-with-a-rather-long-folder-name-to-check-wrapping'));
    await add.click();
    await expect(page.locator('.project-row')).toHaveCount(2);
    await axe(page);

    for (const [w, h] of [
      [960, 640],
      [1280, 800],
      [1920, 1080],
    ] as const)
      for (const t of ['night', 'day'] as const) {
        await theme(page, t);
        await app.evaluate(
          ({ BrowserWindow }, [width, height]) =>
            BrowserWindow.getAllWindows()[0]?.setContentSize(width, height),
          [w, h] as const,
        );
        await page.waitForTimeout(150);
        await page.screenshot({ path: join(SHOTS, `${w}-${t}-projects.png`) });
        expect(await rowsDoNotOverlap(page, '.project-row')).toEqual([]);
        expect(await page.evaluate('document.documentElement.scrollWidth <= innerWidth')).toBe(
          true,
        );
      }
    await theme(page, 'night');
    await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0]?.setContentSize(1280, 800),
    );

    // The project's permissions open in settings with the project as the scope.
    await page.getByRole('button', { name: 'permissions of swogvex-web' }).click();
    await expect(page.getByRole('heading', { name: 'permissions' })).toBeVisible();
    const scope = page.getByLabel('scope');
    await expect(scope.locator('option:checked')).toHaveText('swogvex-web');
    const write = page.getByRole('radiogroup', { name: 'write' });
    await expect(page.getByText('create, edit, rename and move files · the mode')).toBeVisible();
    await write.getByText('free', { exact: true }).click();
    await expect(page.getByText('create, edit, rename and move files · set here')).toBeVisible();
    // Deleting can never be free: the choice is not even offered.
    await expect(page.getByRole('radiogroup', { name: 'delete' }).getByRole('radio')).toHaveCount(
      2,
    );

    // Scope, mode and every rule share their columns (the reset button keeps its place).
    await scope.selectOption({ label: 'global' });
    await expect(page.getByRole('radiogroup', { name: 'mode' })).toBeVisible();
    const rights = await page
      .locator('.permission-page .segmented, .permission-page select')
      .evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().right)));
    expect(new Set(rights).size).toBe(1);
    await page.screenshot({ path: join(SHOTS, '1280-night-permissions-global.png') });

    // Global rule, then the project inherits it once its own rule is reset.
    await page
      .getByRole('radiogroup', { name: 'write' })
      .getByText('blocked', { exact: true })
      .click();
    await scope.selectOption({ label: 'swogvex-web' });
    await page.getByRole('button', { name: 'reset write to the value from global' }).click();
    await expect(page.getByText('create, edit, rename and move files · global')).toBeVisible();
    await expect(write.getByRole('radio', { name: 'blocked' })).toBeChecked();

    // Ask everything: the note says rules cannot let anything run free.
    await scope.selectOption({ label: 'global' });
    await page
      .getByRole('radiogroup', { name: 'mode' })
      .getByText('ask everything', { exact: true })
      .click();
    await expect(page.getByText('"ask everything" is on')).toBeVisible();
    await axe(page);
    for (const [w, h] of [
      [960, 640],
      [1920, 1080],
    ] as const) {
      await app.evaluate(
        ({ BrowserWindow }, [width, height]) =>
          BrowserWindow.getAllWindows()[0]?.setContentSize(width, height),
        [w, h] as const,
      );
      await page.waitForTimeout(150);
      expect(await page.evaluate('document.documentElement.scrollWidth <= innerWidth')).toBe(true);
      expect(await rowsDoNotOverlap(page, '.permission-page .setting')).toEqual([]);
      const widths = await page
        .locator('.permission-page .segmented, .permission-page select')
        .evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().right)));
      expect(new Set(widths).size).toBe(1);
      await page.screenshot({ path: join(SHOTS, `${w}-night-permissions.png`) });
    }

    // Removing the project keeps the folder and sends the permissions page back to global.
    await page.getByRole('button', { name: 'projects', exact: true }).click();
    await page.getByRole('button', { name: 'remove swogvex-web from orquel' }).click();
    const confirm = page.getByRole('dialog', { name: 'remove swogvex-web?' });
    await confirm.getByRole('button', { name: 'remove', exact: true }).click();
    await expect(status).toContainText('its files are still on your disk');
    await expect(page.locator('.project-row')).toHaveCount(1);
  } finally {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
    rmSync(WORK, { recursive: true, force: true });
  }
});
