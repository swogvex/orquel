import { Home } from '../../components/Home';
import { pageMetadata } from '../../lib/route';

export const metadata = pageMetadata('es', '/');

export default function Page() {
  return <Home lang="es" />;
}
