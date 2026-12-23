import type { MetadataRoute } from 'next';
import { PATHS } from '../lib/pages';
import { href, LANGS, SITE_URL } from '../lib/site';

export default function sitemap(): MetadataRoute.Sitemap {
  return ['/', ...PATHS].flatMap((path) =>
    LANGS.map((lang) => ({
      url: `${SITE_URL}${href(lang, path)}`,
      alternates: {
        languages: Object.fromEntries(LANGS.map((l) => [l, `${SITE_URL}${href(l, path)}`])),
      },
    })),
  );
}
