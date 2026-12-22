import init from './0001_init.sql?raw';
import accounts from './0002_accounts.sql?raw';
import accountUrl from './0003_account_url.sql?raw';
import conversationTurns from './0004_conversation_turns.sql?raw';
import drafts from './0005_drafts.sql?raw';
import branches from './0006_branches.sql?raw';
import arena from './0007_arena.sql?raw';
import importSource from './0008_import_source.sql?raw';
import tasks from './0009_tasks.sql?raw';
import taskPlans from './0010_task_plans.sql?raw';
import permissions from './0011_permissions.sql?raw';
import approvals from './0012_approvals.sql?raw';
import conversationProject from './0013_conversation_project.sql?raw';
import commandAllowlist from './0014_command_allowlist.sql?raw';
import worktrees from './0015_worktrees.sql?raw';
import browser from './0016_browser.sql?raw';
import skillsMcpMemory from './0017_skills_mcp_memory.sql?raw';
import usage from './0018_usage.sql?raw';
import trial from './0019_trial.sql?raw';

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
  { version: 4, name: 'conversation_turns', sql: conversationTurns },
  { version: 5, name: 'drafts', sql: drafts },
  { version: 6, name: 'branches', sql: branches },
  { version: 7, name: 'arena', sql: arena },
  { version: 8, name: 'import_source', sql: importSource },
  { version: 9, name: 'tasks', sql: tasks },
  { version: 10, name: 'task_plans', sql: taskPlans },
  { version: 11, name: 'permissions', sql: permissions },
  { version: 12, name: 'approvals', sql: approvals },
  { version: 13, name: 'conversation_project', sql: conversationProject },
  { version: 14, name: 'command_allowlist', sql: commandAllowlist },
  { version: 15, name: 'worktrees', sql: worktrees },
  { version: 16, name: 'browser', sql: browser },
  { version: 17, name: 'skills_mcp_memory', sql: skillsMcpMemory },
  { version: 18, name: 'usage', sql: usage },
  { version: 19, name: 'trial', sql: trial },
];
