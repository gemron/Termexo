import type { TerminalSession, TerminalStatus } from '../core/models/workspace.models';

/**
 * Every interactive AI coding CLI opens at its prompt; starting or resuming the process does not
 * begin a model turn until a prompt or lifecycle hook starts one. Only plain shells and managed
 * common-action commands are immediately `RUNNING` once the PTY spawns.
 */
export function terminalStatusAfterStart(
  session: Pick<TerminalSession, 'agentType' | 'nativeSessionId' | 'status' | 'commonActionId'>,
): TerminalStatus | null {
  // A hook or submitted prompt may already have reported a newer state during startup.
  if (session.status !== 'STARTING') return null;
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
