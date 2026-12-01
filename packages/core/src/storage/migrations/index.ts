import init from './0001_init.sql?raw';
import accounts from './0002_accounts.sql?raw';
import accountUrl from './0003_account_url.sql?raw';

export interface Migration {
  version: number;
  name: string;
  sql: string;
}

/** Forward-only, in order. Never edit a shipped migration; add a new numbered file instead. */
export const MIGRATIONS: readonly Migration[] = [
  { version: 1, name: 'init', sql: init },
  { version: 2, name: 'accounts', sql: accounts },
  { version: 3, name: 'account_url', sql: accountUrl },
];
