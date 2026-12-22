// Makes the Windows icon from assets/brand (run it after changing the logo: `node scripts/icon.mjs`).
// 16-24 px come from the simplified drawing, the rest from the full one.
import { chromium } from '@playwright/test';
import { readFileSync, writeFileSync } from 'node:fs';

const read = (name) => readFileSync(new URL(`../assets/brand/${name}`, import.meta.url), 'utf8');
const small = read('icon-16.svg');
const full = read('icon.svg');
const sizes = [16, 20, 24, 32, 40, 48, 64, 128, 256];

const browser = await chromium.launch({ channel: 'msedge' });
const page = await browser.newPage();
const images = [];
for (const size of sizes) {
  const svg = Buffer.from(size <= 24 ? small : full).toString('base64');
  const png = await page.evaluate(
    async ({ size, svg }) => {
      const img = new Image(size, size);
      img.src = `data:image/svg+xml;base64,${svg}`;
      await img.decode();
      const canvas = new OffscreenCanvas(size, size);
      canvas.getContext('2d').drawImage(img, 0, 0, size, size);
      return [...new Uint8Array(await (await canvas.convertToBlob()).arrayBuffer())];
    },
    { size, svg },
  );
  images.push(Buffer.from(png));
}
await browser.close();

// ICO: a 6-byte header, one 16-byte entry per image, then the PNG files.
const head = Buffer.alloc(6 + 16 * sizes.length);
head.writeUInt16LE(1, 2);
head.writeUInt16LE(sizes.length, 4);
let offset = head.length;
sizes.forEach((size, i) => {
  const at = 6 + 16 * i;
  head[at] = head[at + 1] = size % 256; // 256 is written as 0
  head.writeUInt16LE(1, at + 4);
  head.writeUInt16LE(32, at + 6);
  head.writeUInt32LE(images[i].length, at + 8);
  head.writeUInt32LE(offset, at + 12);
  offset += images[i].length;
});
writeFileSync(
  new URL('../apps/desktop/build/icon.ico', import.meta.url),
  Buffer.concat([head, ...images]),
);
