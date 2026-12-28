import { computed, Injectable, signal, type WritableSignal } from '@angular/core';

import {
  AGENT_STARTUP_MAX_CONFIRMATIONS,
  AGENT_STARTUP_QUIET_MS,
  AGENT_STARTUP_SETTLE_FLOOR_MS,
  AGENT_STARTUP_TIMEOUT_MS,
  OPENCODE_FOCUS_RETRY_DELAY_MS,
  isAgentReadyForPrompt,
  isStartupConfirmation,
  normalizeStartupFrame,
  startupConfirmationWrites,
} from '../models/agent-startup';
import { isCodexUpdatePicker } from '../models/codex-update';
import type { HandoffProgress } from '../models/handoff-progress';

export interface AgentStartupRequest {
  /** Present only for an actual transfer, never for ordinary launches or task prompts. */
  handoff?: { startedAt: number; target: string; embedded: boolean };
  /** Rebind a queued prompt to a verified replacement for this same Codex launch. */
  afterCodexUpdate?: (revision: number, initialPromptHandled: boolean) => void;
  /** A launch argument skipped when the updater ran before the CLI opened. */
  initialPrompt?: string;
  /** A blocking screen must cancel both the normal delivery and the deadline fallback. */
  startupError?: (frame: string) => string | undefined;
  /** Answers a startup dialog by sending the keys that select and accept the option to proceed. */
  confirm: (writes: readonly string[]) => Promise<void>;
  /** Hands the task prompt to the agent once its input is ready to receive one. */
  submit: () => Promise<void>;
  onFailed: (message: string) => void;
  /**
   * Optional post-submit verification for TUI agents (such as OpenCode) whose input focus can lag
   * behind the first rendered frame. When this returns true after `retryDelayMs`, `retrySubmit`
   * (or `submit`) runs once so a dropped first delivery still lands.
   */
  shouldRetryAfterSubmit?: (frame: string) => boolean;
  retrySubmit?: () => Promise<void>;
  retryDelayMs?: number;
}

interface PendingStartup extends AgentStartupRequest {
  handoffStage?: WritableSignal<HandoffProgress['stage'] | null>;
  codexUpdate?: 'choosing' | 'installing';
  requireReadyMessage?: string;
  frame: string;
  postSubmitFrame: string;
  confirmations: number;
  submitting: boolean;
  submitted: boolean;
  retried: boolean;
  /** When the PTY reported itself started, or undefined while the terminal is still launching. */
  startedAt?: number;
  quietTimer?: number;
  deadlineTimer?: number;
  retryTimer?: number;
}

/**
 * Drives a freshly launched agent terminal from "PTY started" to "prompt accepted".
 *
 * Both CLIs open with a folder-trust dialog and seconds of banner output, so a prompt written
 * right after the PTY starts is swallowed by that dialog. This service watches the output instead,
 * answers the startup dialogs, and submits the prompt only once the agent is actually listening.
 *
 * Nothing is timed until {@link markRuntimeStarted}: arming happens as soon as the terminal record
 * exists, which is several seconds before the PTY is spawned, and a clock started that early would
 * spend its budget on the launch itself.
 */
@Injectable({ providedIn: 'root' })
export class AgentStartupService {
  private readonly pending = new Map<string, PendingStartup>();
  private readonly pendingIds = signal<readonly string[]>([]);
  private readonly pendingSet = computed(() => new Set(this.pendingIds()));

  /** Terminals still waiting for their prompt, so callers can explain the delay. */
  readonly awaitingTerminalIds = this.pendingIds.asReadonly();

  /** The pending entry owns progress, so closing or rearming a tab also retires its indicator. */
  handoffProgress(terminalId: string): HandoffProgress | null {
    if (!this.pendingSet().has(terminalId)) return null;
    const entry = this.pending.get(terminalId);
    const stage = entry?.handoffStage?.();
    if (!entry?.handoff || !stage) return null;
    const { startedAt, target } = entry.handoff;
    return { stage, startedAt, target };
  }

  /** The returned check also detects cancellation and rearming during an async write. */
  arm(terminalId: string, request: AgentStartupRequest): () => boolean {
    this.cancel(terminalId);
    const entry: PendingStartup = {
      ...request,
      handoffStage: request.handoff ? signal<HandoffProgress['stage'] | null>('waiting') : undefined,
      frame: '',
      postSubmitFrame: '',
      confirmations: 0,
      submitting: false,
      submitted: false,
      retried: false,
    };
    this.pending.set(terminalId, entry);
    this.publishPendingIds();
    return () => this.pending.get(terminalId) === entry;
  }

  /** Starts the clocks once the PTY is up; ignored for terminals with no prompt waiting. */
  markRuntimeStarted(terminalId: string): void {
    const entry = this.pending.get(terminalId);
    if (!entry || entry.codexUpdate || entry.startedAt !== undefined) return;
    entry.startedAt = Date.now();
    // An agent that never paints a recognisable frame still has to receive its prompt eventually.
    entry.deadlineTimer = window.setTimeout(
      () => {
        if (entry.requireReadyMessage) {
          this.cancel(terminalId);
          entry.onFailed(entry.requireReadyMessage);
        } else {
          this.submit(terminalId);
        }
      },
      AGENT_STARTUP_TIMEOUT_MS,
    );
    // Output that arrived while the PTY was still starting has had no check scheduled for it.
    if (entry.frame) {
      this.scheduleSettledCheck(terminalId, entry);
    }
  }

  ingest(terminalId: string, data: string): void {
    const entry = this.pending.get(terminalId);
    if (!entry || entry.codexUpdate === 'installing') return;
    entry.frame = normalizeStartupFrame(entry.frame, data);
    if (entry.submitted) {
      entry.postSubmitFrame = normalizeStartupFrame(entry.postSubmitFrame, data);
      return;
    }
    // A slow paste can repaint long enough to look like another startup dialog.
    if (entry.submitting) return;
    // Codex paints a composer *before* asking about upgrades. Neither that old
    // composer nor the numbered picker should receive an automatic keypress.
    if (isCodexUpdatePicker(entry.frame)) {
      this.clearTimers(entry);
      entry.codexUpdate = 'choosing';
      entry.frame = '';
      entry.handoffStage?.set('confirm');
      return;
    }
    if (entry.codexUpdate === 'choosing') {
      // A skipped update repaints the composer or continues to a trust dialog.
      // Choosing to install instead is handled by pauseForCodexUpdate.
      if (!isAgentReadyForPrompt(entry.frame) && !isStartupConfirmation(entry.frame)) return;
      entry.codexUpdate = undefined;
      entry.startedAt = undefined;
      entry.handoffStage?.set('waiting');
      this.markRuntimeStarted(terminalId);
    }
    const error = entry.startupError?.(entry.frame);
    if (error) {
      this.cancel(terminalId);
      entry.onFailed(error);
      return;
    }
    // Before the PTY reports started there is no deadline to race, so the frame is only collected.
    if (entry.startedAt !== undefined) {
      this.scheduleSettledCheck(terminalId, entry);
    }
  }

  /** An npm update can exceed the entire startup deadline. Never send keys to the installer. */
  pauseForCodexUpdate(terminalId: string): (() => void) | undefined {
    const entry = this.pending.get(terminalId);
    if (!entry || entry.submitting || entry.submitted) return;
    this.clearTimers(entry);
    entry.codexUpdate = 'installing';
    entry.frame = '';
    entry.handoffStage?.set(null);
    // A close, permission change or manual relaunch can supersede an in-flight update.
    return () => {
      if (entry.codexUpdate === 'installing' && this.pending.get(terminalId) === entry) this.cancel(terminalId);
    };
  }

  pendingCodexPrompt(terminalId: string): string | undefined {
    const entry = this.pending.get(terminalId);
    return entry?.codexUpdate === 'installing' ? entry.initialPrompt : undefined;
  }

  resumeAfterCodexUpdate(terminalId: string, revision: number, timeoutMessage: string, initialPromptHandled: boolean): boolean {
    const entry = this.pending.get(terminalId);
    if (entry?.codexUpdate !== 'installing') return false;
    entry.afterCodexUpdate?.(revision, initialPromptHandled);
    entry.codexUpdate = undefined;
    entry.startedAt = undefined;
    entry.confirmations = 0;
    entry.requireReadyMessage = timeoutMessage;
    if (entry.handoff) {
      entry.handoff = { ...entry.handoff, embedded: initialPromptHandled };
      entry.handoffStage?.set('waiting');
    }
    return true;
  }

  failCodexUpdate(terminalId: string, message: string): void {
    const entry = this.pending.get(terminalId);
    if (!entry?.codexUpdate && !entry?.requireReadyMessage) return;
    this.cancel(terminalId);
    entry.onFailed(message);
  }

  cancel(terminalId: string): void {
    const entry = this.pending.get(terminalId);
    if (!entry) return;
    this.clearTimers(entry);
    this.pending.delete(terminalId);
    this.publishPendingIds();
  }

  private scheduleSettledCheck(
    terminalId: string,
    entry: PendingStartup,
    delay = AGENT_STARTUP_QUIET_MS,
  ): void {
    window.clearTimeout(entry.quietTimer);
    entry.quietTimer = window.setTimeout(() => this.handleSettledFrame(terminalId), delay);
  }

  private handleSettledFrame(terminalId: string): void {
    const entry = this.pending.get(terminalId);
    if (!entry || entry.codexUpdate) return;

    if (
      isStartupConfirmation(entry.frame) &&
      entry.confirmations < AGENT_STARTUP_MAX_CONFIRMATIONS
    ) {
      entry.confirmations += 1;
      // The keys depend on which option is highlighted, so they are read before the frame resets.
      const writes = startupConfirmationWrites(entry.frame);
      entry.frame = '';
      // A dialog that closes without repainting would otherwise wait out the deadline.
      this.scheduleSettledCheck(terminalId, entry);
      void this.run(terminalId, entry, () => entry.confirm(writes));
      return;
    }

    // A composer on screen is proof the agent reads stdin; anything else is only silence, which a
    // CLI still loading produces just as readily, so it has to outlast the floor first.
    const elapsed = Date.now() - (entry.startedAt ?? Date.now());
    if (isAgentReadyForPrompt(entry.frame)) {
      this.submit(terminalId);
      return;
    }
    if (entry.requireReadyMessage) return;
    if (elapsed >= AGENT_STARTUP_SETTLE_FLOOR_MS) {
      this.submit(terminalId);
      return;
    }
    this.scheduleSettledCheck(terminalId, entry, AGENT_STARTUP_SETTLE_FLOOR_MS - elapsed);
  }

  private submit(terminalId: string): void {
    const entry = this.pending.get(terminalId);
    if (!entry || entry.codexUpdate || entry.submitting) return;
    entry.submitting = true;
    if (!entry.handoff?.embedded) entry.handoffStage?.set('sending');
    entry.postSubmitFrame = '';
    this.clearTimers(entry);
    void this.run(terminalId, entry, entry.submit).then((succeeded) => {
      if (!succeeded || this.pending.get(terminalId) !== entry) return;
      if (entry.shouldRetryAfterSubmit && !entry.retried) {
        entry.submitting = false;
        entry.submitted = true;
        this.publishPendingIds();
        const delay = entry.retryDelayMs ?? OPENCODE_FOCUS_RETRY_DELAY_MS;
        entry.retryTimer = window.setTimeout(() => this.handlePostSubmitRetry(terminalId), delay);
        return;
      }
      this.pending.delete(terminalId);
      this.publishPendingIds();
    });
  }

  private handlePostSubmitRetry(terminalId: string): void {
    const entry = this.pending.get(terminalId);
    if (!entry || entry.submitting || entry.retried) return;
    entry.retryTimer = undefined;
    const latestFrame = entry.postSubmitFrame.trim().length > 0 ? entry.postSubmitFrame : entry.frame;
    if (!entry.shouldRetryAfterSubmit?.(latestFrame)) {
      this.pending.delete(terminalId);
      this.publishPendingIds();
      return;
    }
    entry.retried = true;
    entry.submitting = true;
    this.publishPendingIds();
    const action = entry.retrySubmit ?? entry.submit;
    void this.run(terminalId, entry, action).finally(() => {
      if (this.pending.get(terminalId) !== entry) return;
      this.pending.delete(terminalId);
      this.publishPendingIds();
    });
  }

  private async run(
    terminalId: string,
    entry: PendingStartup,
    action: () => Promise<void>,
  ): Promise<boolean> {
    try {
      await action();
      return true;
    } catch (error) {
      // A cancelled delivery may finish after the same tab has armed a new Agent.
      if (this.pending.get(terminalId) !== entry) return false;
      this.cancel(terminalId);
      entry.onFailed(error instanceof Error ? error.message : String(error));
      return false;
    }
  }

  private clearTimers(entry: PendingStartup): void {
    window.clearTimeout(entry.quietTimer);
    window.clearTimeout(entry.deadlineTimer);
    window.clearTimeout(entry.retryTimer);
    entry.quietTimer = undefined;
    entry.deadlineTimer = undefined;
    entry.retryTimer = undefined;
  }

  private publishPendingIds(): void {
    this.pendingIds.set(
      [...this.pending.entries()]
        .filter(([, entry]) => !entry.submitted || entry.submitting)
        .map(([id]) => id),
    );
  }
}
