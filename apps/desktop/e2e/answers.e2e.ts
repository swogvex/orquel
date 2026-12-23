import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { join } from 'node:path';
import {
  chatWithBrowser,
  startOllama,
  startSite,
  stopOllama,
  type Sent,
  type Turn,
} from './agent-helpers';

// A plain new chat, as anyone would use it: paste a link and the model reads it without setting
// anything up; the answer is drawn (lists, code, tables), its links open in orquel's browser and it
// can be copied. A model without tools says so before it is asked.

const SHOTS = join(__dirname, '../../../test-results/screens');
const OLLAMA = 11560;
const SITE = 11561;
const URL = `http://127.0.0.1:${SITE}/article`;
const ANSWER = `The page is about **pelicans**. Two things stand out:

1. Where they live
   - warm coasts, near \`lagoons\`
   - see ${URL}
2. What they eat, which is mostly fish

\`\`\`ts
const pelican = { wingspan: 3, food: 'fish', aVeryLongName: 'so long that it has to scroll inside its own box, never the chat' };
\`\`\`

| bird | wingspan |
| --- | --- |
| brown pelican | 2.1 m |

[more here](${URL}?more=1)`;

test('a pasted link is read and the answer is easy to read, open and copy', async () => {
  const sent: Sent[] = [];
  const hits: string[] = [];
  const next = (s: Sent): Turn => {
    sent.push(s);
    const done = s.messages.filter((m) => m.role === 'tool').length;
    if (done === 0) return { call: { name: 'open_page', arguments: { url: URL } } };
    if (done === 1) return { call: { name: 'read_page', arguments: {} } };
    return { text: ANSWER };
  };
  const ollama = await startOllama(OLLAMA, next);
  const site = await startSite(SITE, '<title>Birds</title><p>Pelicans live here.</p>', hits);
  test.skip(!ollama || !site, 'a port is taken');
  const { app, page, size, box, close } = await chatWithBrowser(OLLAMA, true);
  try {
    await box.fill(`what does this say? ${URL}`);
    await page.keyboard.press('Enter');
    const md = page.locator('.turn-assistant .md');
    await expect(md).toContainText('more here');
    expect(hits).toContain('GET /article');
    expect(sent[0]?.messages[0]).toMatchObject({ role: 'system' });
    expect(sent[0]?.messages[0]?.content).toContain('You can use the web');
    expect(sent.at(-1)?.messages.at(-1)?.content).toContain('Pelicans live here.');

    await expect(md.locator('ol > li > ul > li')).toHaveCount(2);
    await expect(md.locator('table td').first()).toHaveText('brown pelican');
    // The switch keeps what the first message was sent with.
    const toggle = page.getByRole('button', { name: 'browser in this chat' });
    await expect(toggle).toHaveAttribute('aria-pressed', 'true');

    // Copying gives the text as the model wrote it, and "copied" moves nothing.
    const copy = page.getByRole('button', { name: 'copy the answer' });
    const before = await copy.boundingBox();
    await copy.click();
    await expect(copy).toHaveText('copied');
    expect(await copy.boundingBox()).toEqual(before);
    const copied = await app.evaluate(({ clipboard }) => clipboard.readText());
    expect(copied.replaceAll('\r', '')).toBe(ANSWER); // windows writes its own line ends
    await page.getByRole('button', { name: 'copy the code' }).click();
    await expect
      .poll(() => app.evaluate(({ clipboard }) => clipboard.readText()))
      .toMatch(/^const pelican/);

    for (const theme of ['night', 'day'] as const) {
      await page.evaluate(`window.orquel.settings.set({ theme: '${theme}' })`);
      await page.reload();
      await md.waitFor();
      for (const width of [960, 1280, 1920]) {
        await size(width, Math.round((width * 10) / 16));
        await page.waitForTimeout(150);
        // Long code and tables scroll in their own box: nothing sticks out of the answer.
        const spill = await page.evaluate(`(() => {
          const md = document.querySelector('.turn-assistant .md').getBoundingClientRect();
          return [...document.querySelectorAll('.turn-assistant .md > *, .md-code-box *')]
            .filter((el) => !el.closest('pre > code') && el.getBoundingClientRect().right > md.right + 1)
            .map((el) => el.className || el.tagName);
        })()`);
        expect(spill).toEqual([]);
        expect(
          await page.locator('.chat-log').evaluate((el) => el.scrollWidth - el.clientWidth),
        ).toBe(0);
        // Question, answer and message box start on the same edge.
        const lefts = await Promise.all(
          ['.turn-text', '.turn-assistant .md', '.composer-input'].map(
            async (sel) => (await page.locator(sel).first().boundingBox())?.x ?? NaN,
          ),
        );
        expect(Math.max(...lefts) - Math.min(...lefts)).toBeLessThanOrEqual(1);
        await page.locator('.md-code').hover();
        await page.screenshot({ path: join(SHOTS, `${width}-${theme}-answer.png`) });
      }
      const axe = await new AxeBuilder({ page })
        .setLegacyMode()
        .include('.turn-assistant')
        .analyze();
      expect(axe.violations.map((v) => [v.id, v.nodes[0]?.html])).toEqual([]);
    }

    // A link opens in orquel's browser, in one tab, on that page.
    await md.getByRole('link', { name: /more here/ }).click();
    await expect(page.locator('.tab-strip [role="tab"]')).toHaveCount(1);
    await expect.poll(() => hits).toContain('GET /article?more=1');
    expect(page.url()).toMatch(/^(app|file):/); // the app itself never leaves its page
  } finally {
    await close();
    stopOllama(ollama);
    site?.close();
  }
});

test('a model without tools says it can only chat, and is told so too', async () => {
  const sent: Sent[] = [];
  const ollama = await startOllama(
    OLLAMA,
    (s) => {
      sent.push(s);
      return { text: 'ok' };
    },
    false,
  );
  test.skip(!ollama, `port ${OLLAMA} is taken`);
  const { page, size, box, close } = await chatWithBrowser(OLLAMA, true);
  try {
    const hint = page.locator('.composer-hint');
    await expect(hint).toHaveText('this model only chats: it cannot open links or files here');
    await box.fill('hello');
    await page.keyboard.press('Enter');
    await expect(page.locator('.turn-assistant .md')).toHaveText('ok');
    expect(sent[0]?.tools).toEqual([]);
    expect(sent[0]?.messages[0]?.content).toContain('This model has no tools in orquel');
    await size(960, 600);
    await expect(hint).toBeVisible();
    await page.screenshot({ path: join(SHOTS, '960-night-chat-only.png') });
  } finally {
    await close();
    stopOllama(ollama);
  }
});
