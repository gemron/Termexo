import type { TerminalSession, TerminalStatus } from '../core/models/workspace.models';

/**
 * Every interactive AI coding CLI opens at its prompt; starting or resuming the process does not
 * begin a model turn until a prompt or lifecycle hook starts one. Only plain shells and managed
 * common-action commands are immediately `RUNNING` once the PTY spawns.
 */
export function terminalStatusAfterStart(
  session: Pick<TerminalSession, 'agentType' | 'nativeSessionId' | 'status' | 'commonActionId'>,
  spawnedFrom?: TerminalSession,
): TerminalStatus | null {
  // Only a fresh spawn can supersede an inherited exit status. A hook, prompt or exit
  // received during startup replaces the session object, even for another FAILED result.
  const inheritedExit =
    session === spawnedFrom && !session.commonActionId &&
    ['FAILED', 'STOPPED', 'DISCONNECTED'].includes(session.status);
  if (session.status !== 'STARTING' && !inheritedExit) return null;
  if (session.commonActionId || session.agentType === 'shell') {
    return 'RUNNING';
  }
  return 'IDLE';
}

/** A display correction, never an interrupt or a completion of the underlying process. */
export function canSetTerminalIdle(
  session: Pick<TerminalSession, 'status' | 'commonActionId'>,
): boolean {
  // Common operations use their running state to prevent duplicate service launches.
  return !session.commonActionId && ['RUNNING', 'THINKING'].includes(session.status);
}
