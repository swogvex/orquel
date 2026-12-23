import { Home } from '../../components/Home';
import { pageMetadata } from '../../lib/route';

export const metadata = pageMetadata('en', '/');

export default function Page() {
  return <Home lang="en" />;
}
