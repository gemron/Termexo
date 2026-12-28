/** Only display metadata follows a handoff into the receiving terminal. */
export interface HandoffProgress {
  stage: 'context' | 'launch' | 'waiting' | 'sending' | 'generate' | 'save' | 'confirm';
  startedAt: number;
  target?: string;
}
