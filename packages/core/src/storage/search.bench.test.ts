import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { listConversations } from '../conversations';
import { migrate, openDb, transaction } from './db';

// Budget: under 100 ms on 10 000 conversations. Slow to prepare, so only with `pnpm bench`.
// 5 000 made-up words, used as in real text (Zipf): the first is in most messages, like "the".
const WORDS = Array.from({ length: 5000 }, (_, i) =>
  ((i + 1) * 2654435761).toString(26).replace(/\d/g, (d) => 'qrstuvwxyz'[+d] ?? d),
).map((word, i) => word.slice(-(3 + (i % 6))));

it.runIf(process.env['ORQUEL_BENCH'])(
  'searches 10 000 conversations within the budget',
  { timeout: 120_000 },
  () => {
    const db = openDb(
      join(mkdtempSync(join(tmpdir(), 'orquel-bench-')), 'orquel.db'),
      'a1'.repeat(32),
    );
    migrate(db);
    const conversation = db.prepare(
      'INSERT INTO conversations (id, title, created_at, updated_at) VALUES (?, ?, ?, ?)',
    );
    const message = db.prepare(
      'INSERT INTO messages (id, conversation_id, role, content, created_at) VALUES (?, ?, ?, ?, ?)',
    );
    let seed = 7;
    const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
    const word = () => WORDS[Math.floor(WORDS.length ** random()) - 1];
    const text = (n: number) => Array.from({ length: n }, word).join(' ');
    transaction(db, () => {
      for (let c = 0; c < 10_000; c++) {
        conversation.run(`c${c}`, text(4), c, c);
        for (let m = 0; m < 6; m++)
          message.run(
            `c${c}m${m}`,
            `c${c}`,
            m % 2 ? 'assistant' : 'user',
            text(m % 2 ? 120 : 20),
            c,
          );
      }
      message.run('needle', 'c5000', 'user', 'where is the zeppelin', 1);
    });
    const time = (query: string) => {
      const ms: number[] = [];
      let total = 0;
      for (let i = 0; i < 3; i++) {
        const from = performance.now();
        total = listConversations(db, { view: 'active', query, limit: 100 }).total;
        ms.push(Math.round(performance.now() - from));
      }
      return { query, total, ms: ms.sort((x, y) => x - y)[1] ?? Infinity };
    };
    // A rare word, a usual pair, the two most common words of all, the first letter typed, no search.
    const runs = ['zeppelin', `${WORDS[40]} ${WORDS[300]}`, `${WORDS[0]} ${WORDS[1]}`, 't', ''].map(
      time,
    );
    console.table(runs);
    db.close();
    expect(runs[0]?.total).toBe(1);
    expect(Math.max(...runs.map((r) => r.ms))).toBeLessThan(100);
  },
);
