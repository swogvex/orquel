import { pagesFor } from '../../../lib/route';

const pages = pagesFor('en');

// shortcut: an unknown address is made once and stored, about 14 KB; `dynamicParams = false` would show
// Next's bare 404 instead of ours. Limit it at the host if someone abuses it.
export const generateStaticParams = pages.params;
export const generateMetadata = pages.metadata;
export default pages.Page;
