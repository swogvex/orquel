import { searchIndex } from '../../../components/Pages';
import { LANGS, type Lang } from '../../../lib/site';

export const dynamic = 'force-static';
export const dynamicParams = false;
export const generateStaticParams = () => LANGS.map((lang) => ({ lang }));

/** The text of every docs page, for the search box. */
export async function GET(_request: Request, { params }: { params: Promise<{ lang: string }> }) {
  return Response.json(searchIndex((await params).lang as Lang));
}
