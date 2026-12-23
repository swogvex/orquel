import '@orquel/tokens/tokens.css';
import '@orquel/ui/obi.css';
import '../app/site.css';
import type { Metadata, Viewport } from 'next';
import localFont from 'next/font/local';
import type { ReactNode } from 'react';
import { content, SITE_URL, type Lang } from '../lib/site';
import { Footer } from './Footer';
import { Header } from './Header';

const mono = localFont({
  src: [
    {
      path: '../node_modules/@fontsource/jetbrains-mono/files/jetbrains-mono-latin-400-normal.woff2',
      weight: '400',
    },
    {
      path: '../node_modules/@fontsource/jetbrains-mono/files/jetbrains-mono-latin-700-normal.woff2',
      weight: '700',
    },
    {
      path: '../node_modules/@fontsource/jetbrains-mono/files/jetbrains-mono-latin-800-normal.woff2',
      weight: '800',
    },
  ],
  variable: '--font-mono',
  display: 'swap',
});

/** Before the first paint: the visitor's choice, or the system's. Without scripts it is night. */
const THEME = `try{var t=localStorage.getItem('theme')}catch(e){}document.documentElement.dataset.theme=t==='day'||t==='night'?t:matchMedia('(prefers-color-scheme: light)').matches?'day':'night'`;

export const viewport: Viewport = {
  themeColor: [
    { media: '(prefers-color-scheme: light)', color: '#f4f3ef' },
    { media: '(prefers-color-scheme: dark)', color: '#0b0c0d' },
  ],
};

export const shellMetadata = (lang: Lang): Metadata => ({
  metadataBase: new URL(SITE_URL),
  title: { default: content[lang].meta.title, template: '%s — orquel' },
  description: content[lang].meta.description,
  applicationName: 'orquel',
});

export function Shell({ lang, children }: { lang: Lang; children: ReactNode }) {
  return (
    <html lang={lang} className={mono.variable} data-theme="night" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME }} />
      </head>
      <body>
        <Header lang={lang} t={content[lang].nav} />
        <main id="content" tabIndex={-1}>
          {children}
        </main>
        <Footer lang={lang} />
      </body>
    </html>
  );
}
