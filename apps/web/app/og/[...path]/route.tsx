import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ImageResponse } from 'next/og';
import { PATHS } from '../../../lib/pages';
import { titleOf } from '../../../lib/route';
import { content, LANGS, type Lang } from '../../../lib/site';

export const dynamic = 'force-static';
export const dynamicParams = false;
export const generateStaticParams = () =>
  LANGS.flatMap((lang) =>
    ['/home', ...PATHS].map((path) => ({ path: [lang, ...path.slice(1).split('/')] })),
  );

const font = (weight: 400 | 800) =>
  readFile(
    join(
      process.cwd(),
      `node_modules/@fontsource/jetbrains-mono/files/jetbrains-mono-latin-${weight}-normal.woff`,
    ),
  );

/** The picture of a shared link: 1200 × 630, one per page and language, made at build time. */
export async function GET(_request: Request, { params }: { params: Promise<{ path: string[] }> }) {
  const [lang, ...rest] = (await params).path as [Lang, ...string[]];
  const home = rest[0] === 'home';
  const { hero } = content[lang];
  const page = home ? null : titleOf(lang, `/${rest.join('/')}`);
  // The hero's field, still: the same wave, fading where the words are.
  const ramp = ' .·:-=+*#%@';
  const field = Array.from({ length: 32 }, (_, y) =>
    Array.from({ length: 126 }, (_, x) => {
      const wave = 0.5 + 0.5 * Math.sin(x * 0.07 + 1) * Math.cos(y * 0.19 - 0.6);
      const edge = Math.min(1, Math.max(0, (x - 60) / 40));
      return ramp[Math.floor(wave * wave * 0.6 * edge * ramp.length)] ?? ' ';
    }).join(''),
  );
  return new ImageResponse(
    <div
      style={{
        width: '100%',
        height: '100%',
        display: 'flex',
        flexDirection: 'column',
        justifyContent: 'space-between',
        padding: 72,
        background: '#0b0c0d',
        color: '#e8e6e1',
        fontFamily: 'JetBrains Mono',
      }}
    >
      <div
        style={{
          position: 'absolute',
          top: 0,
          left: 0,
          display: 'flex',
          flexDirection: 'column',
          fontSize: 16,
          lineHeight: '20px',
          whiteSpace: 'pre',
          color: '#4a4e55',
        }}
      >
        {field.map((row, i) => (
          <div key={i}>{row}</div>
        ))}
      </div>
      <div
        style={{ display: 'flex', alignItems: 'center', gap: 20, fontSize: 44, fontWeight: 800 }}
      >
        <svg width="60" height="60" viewBox="0 0 16 16">
          <rect
            x=".3"
            y=".3"
            width="15.4"
            height="15.4"
            rx="3"
            fill="#131416"
            stroke="#63666c"
            strokeWidth=".6"
          />
          <circle cx="8" cy="6.8" r="3.3" fill="none" stroke="#e8e6e1" strokeWidth="2" />
          <rect x="4" y="12" width="8" height="2" fill="#5eead4" />
        </svg>
        <div style={{ display: 'flex' }}>
          orquel<span style={{ color: '#5eead4' }}>_</span>
        </div>
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 24 }}>
        <div
          style={{
            fontSize: 76,
            fontWeight: 800,
            lineHeight: 1.08,
            letterSpacing: -3,
            maxWidth: 1000,
          }}
        >
          {page?.title ?? hero.title}
        </div>
        <div style={{ fontSize: 28, lineHeight: 1.45, color: '#a5a7ab', maxWidth: 1000 }}>
          {page?.description ?? hero.facts}
        </div>
      </div>
    </div>,
    {
      width: 1200,
      height: 630,
      fonts: [
        { name: 'JetBrains Mono', data: await font(400), weight: 400 },
        { name: 'JetBrains Mono', data: await font(800), weight: 800 },
      ],
    },
  );
}
