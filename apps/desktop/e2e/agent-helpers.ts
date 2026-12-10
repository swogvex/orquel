import { _electron as electron, expect, type ElectronApplication } from '@playwright/test';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const MAIN = join(__dirname, '../out/main/index.js');

/** What the app sent to the model: its messages and the names of the tools it offered. */
export type Sent = { messages: { role: string; content: string }[]; tools: string[] };
/** The model's next turn: a tool call, or an answer in `text`. */
export type Turn = { call?: { name: string; arguments: Record<string, unknown> }; text?: string };

/**
 * A local Ollama with one model, qwen3:14b, that reports tool use and plays the turns `next` gives
 * (the app reaches it through ORQUEL_OLLAMA_URL). Resolves undefined when the port is taken.
 */
export const startOllama = (port: number, next: (sent: Sent) => Turn) =>
  new Promise<Server | undefined>((resolve) => {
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
        if (req.url !== '/api/chat') return res.writeHead(404).end();
        const sent = JSON.parse(body) as {
          tools?: { function: { name: string } }[];
          messages: Sent['messages'];
        };
        const turn = next({
          messages: sent.messages,
          tools: (sent.tools ?? []).map((t) => t.function.name),
        });
        res.writeHead(200, { 'content-type': 'application/x-ndjson' });
        const line = (v: unknown) => res.write(JSON.stringify(v) + '\n');
        line({
          message: {
            role: 'assistant',
            content: turn.text ?? '',
            ...(turn.call ? { tool_calls: [{ function: turn.call }] } : {}),
          },
          done: false,
        });
        line({ message: { role: 'assistant', content: '' }, done: true, done_reason: 'stop' });
        res.end();
      });
    });
    server.once('error', () => resolve(undefined));
    server.listen(port, '127.0.0.1', () => resolve(server));
  });

export const stopOllama = (server: Server | undefined) => {
  server?.closeAllConnections();
  server?.close();
};

/** A page server on 127.0.0.1 that records every request; undefined when the port is taken. */
export const startSite = (port: number, html: string, hits: string[]) =>
  new Promise<Server | undefined>((resolve) => {
    const server = createServer((req, res) => {
      hits.push(`${req.method} ${req.url ?? ''}`);
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(html);
    });
    server.once('error', () => resolve(undefined));
    server.listen(port, '127.0.0.1', () => resolve(server));
  });

/** The value of `selector` in the tab at `url` (pages live outside Playwright's windows). */
export const field = (app: ElectronApplication, url: string, selector: string) =>
  app.evaluate(
    async ({ webContents }, [url, selector]) => {
      const wc = webContents.getAllWebContents().find((w) => w.getURL().startsWith(url));
      return wc
        ? wc.executeJavaScript(`document.querySelector(${JSON.stringify(selector)}).value`)
        : 'no-tab';
    },
    [url, selector] as const,
  );

/**
 * The app with local models from the fake Ollama at `port`, and a new chat with qwen3 whose browser
 * is switched on. `local` lets agents reach this computer (test pages); `args` go to Electron.
 */
export async function chatWithBrowser(port: number, local: boolean, args: string[] = []) {
  const dir = mkdtempSync(join(tmpdir(), 'orquel-agent-'));
  const app = await electron.launch({
    args: [MAIN, `--user-data-dir=${dir}`, '--lang=en-US', ...args],
    env: {
      ...process.env,
      ORQUEL_OLLAMA_URL: `http://127.0.0.1:${port}`,
      ORQUEL_BROWSER_LOCAL: local ? '1' : '',
    },
  });
  const close = async () => {
    await app.close();
    // Windows may hold the profile's files a moment after the app exits.
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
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
    await page.getByRole('button', { name: 'use local models' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'start' }).click();
    await expect(page.getByRole('contentinfo')).toContainText('ollama');
    await page.keyboard.press('Control+k');
    await page
      .getByRole('dialog', { name: 'model' })
      .getByRole('option', { name: /qwen3:14b/ })
      .dblclick();
    const toggle = page.getByRole('button', { name: 'browser in this chat' });
    await expect(toggle).toHaveAttribute('aria-pressed', 'false');
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-pressed', 'true');
  } catch (error) {
    await close();
    throw error;
  }
  return { app, page, size, close, box: page.getByRole('combobox', { name: 'message' }) };
}

/** Element numbers from the read_page result the model got back (0 when not listed). */
export const refIn = (results: string[], what: string) => {
  const read = results.find((r) => r.includes(what)) ?? '';
  const escaped = what.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return Number(new RegExp(`\\[(\\d+)\\] ${escaped}`).exec(read)?.[1] ?? 0);
};
