import type { ReactNode } from 'react';
import { Shell, shellMetadata } from '../../components/Shell';

export { viewport } from '../../components/Shell';
export const metadata = shellMetadata('en');

export default function Layout({ children }: { children: ReactNode }) {
  return <Shell lang="en">{children}</Shell>;
}
