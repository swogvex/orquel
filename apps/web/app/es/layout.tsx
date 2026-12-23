import type { ReactNode } from 'react';
import { Shell, shellMetadata } from '../../components/Shell';

export { viewport } from '../../components/Shell';
export const metadata = shellMetadata('es');

export default function Layout({ children }: { children: ReactNode }) {
  return <Shell lang="es">{children}</Shell>;
}
