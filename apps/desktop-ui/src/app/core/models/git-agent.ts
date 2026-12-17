import { normalizedActionDirectory } from './common-action';
import type { RepositoryOverview } from './git.models';
import type { TerminalSession } from './workspace.models';

export type GitTask = Pick<RepositoryOverview, 'root' | 'branch' | 'head' | 'detached'> & {
  workspaceId: string;
  /** A new Codex session is an explicit choice, never a fallback for an unavailable agent. */
  agent: { id: string; revision: number } | null;
  prompt: string;
};

export function matchesGitTask(task: GitTask, repository: RepositoryOverview): boolean {
  return repository.available && repository.root === task.root &&
    repository.branch === task.branch && repository.head === task.head &&
    repository.detached === task.detached;
}

export function isGitAgent(terminal: TerminalSession, root: string): boolean {
  return !!root && !terminal.commonActionId && !terminal.accountLogin &&
    terminal.agentType !== 'shell' && terminal.agentType !== 'antigravity' &&
    ['IDLE', 'COMPLETED'].includes(terminal.status) &&
    normalizedActionDirectory(terminal.workingDirectory) === normalizedActionDirectory(root);
}
