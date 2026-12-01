import { inject, Injectable, signal } from '@angular/core';

import type {
  CliOperationOutputEvent,
  CliOperationOutputStream,
  CliOperationPlan,
  CliOperationRequest,
  CliOperationResult,
} from '../models/agent.models';
import { AgentService } from './agent.service';
import { listen, type UnlistenFn } from './backend-bridge';
import { hasBackend } from './tauri-runtime';

type InstallAction = 'check' | 'install' | 'repair';
export type InstallStage = 'idle' | 'checking' | 'installing';

export interface CliOutputLine {
  id: number;
  stream: CliOperationOutputStream;
  text: string;
}

const MAX_OUTPUT_LINES = 1500;
const CLI_OUTPUT_EVENT = 'cli-operation-output';

/** Keeps an installation, its live output, and its result alive when the settings window closes. */
@Injectable({ providedIn: 'root' })
export class AgentInstallService {
  private readonly agents = inject(AgentService);
  readonly stage = signal<InstallStage>('idle');
  readonly request = signal<CliOperationRequest | null>(null);
  readonly plan = signal<CliOperationPlan | null>(null);
  readonly result = signal<CliOperationResult | null>(null);
  readonly error = signal<string | null>(null);
  readonly cancelling = signal(false);
  readonly cancelled = signal(false);
  readonly outputLines = signal<CliOutputLine[]>([]);
  readonly elapsedSeconds = signal(0);

  private lastAction: InstallAction = 'check';
  private runSeq = 0;
  private nextLineId = 1;
  private openStream: CliOperationOutputStream | null = null;
  private streamedStdout = false;
  private streamedStderr = false;
  private elapsedTimer: ReturnType<typeof setInterval> | null = null;
  private listenerReady = false;
  private unlisten: UnlistenFn | null = null;

  matches(request: CliOperationRequest): boolean {
    const current = this.request();
    return (
      !!current &&
      current.agentType === request.agentType &&
      current.installer === request.installer &&
      (current.targetVersion || 'latest') === (request.targetVersion || 'latest') &&
      current.workspaceId === request.workspaceId
    );
  }

  check(request: CliOperationRequest): Promise<void> {
    return this.run(request, 'check');
  }

  install(request: CliOperationRequest, repair = false): Promise<void> {
    return this.run(request, repair ? 'repair' : 'install');
  }

  retry(): Promise<void> {
    const request = this.request();
    return request ? this.run(request, this.lastAction) : Promise.resolve();
  }

  async cancel(): Promise<void> {
    const currentStage = this.stage();
    if (currentStage === 'idle' || this.cancelling()) return;

    if (currentStage === 'checking') {
      this.runSeq += 1;
      this.stopTimer();
      this.cancelling.set(false);
      this.cancelled.set(true);
      this.stage.set('idle');
      this.appendLine('status', '已手动停止检查，可随时点击重试。');
      return;
    }

    this.cancelling.set(true);
    this.appendLine('status', '正在发送停止指令，终止当前安装/更新进程…');
    try {
      const requested = await this.agents.cancelCliOperation();
      if (!requested && this.stage() === 'installing') {
        this.cancelling.set(false);
      }
    } catch (error) {
      this.cancelling.set(false);
      this.appendLine('stderr', error instanceof Error ? error.message : String(error));
    }
  }

  /** Accepts one live output chunk from the backend event stream (or tests). */
  pushOutput(event: CliOperationOutputEvent): void {
    const activeAgent = this.request()?.agentType;
    if (activeAgent && event.agentType && event.agentType !== activeAgent) return;
    if (event.stream === 'stdout') this.streamedStdout = true;
    if (event.stream === 'stderr') this.streamedStderr = true;
    this.appendChunk(event.stream, event.text);
  }

  private async ensureOutputListener(): Promise<void> {
    if (this.listenerReady || !hasBackend()) return;
    this.listenerReady = true;
    try {
      this.unlisten = await listen<CliOperationOutputEvent>(CLI_OUTPUT_EVENT, (event) => {
        if (event?.payload) {
          this.pushOutput(event.payload);
        }
      });
    } catch {
      // Allow tests with lightweight __TAURI_INTERNALS__ stubs to run without event IPC.
      this.listenerReady = false;
    }
  }

  private startTimer(): void {
    this.stopTimer();
    this.elapsedSeconds.set(0);
    const startedAt = Date.now();
    this.elapsedTimer = setInterval(() => {
      this.elapsedSeconds.set(Math.max(0, Math.floor((Date.now() - startedAt) / 1000)));
    }, 1000);
  }

  private stopTimer(): void {
    if (this.elapsedTimer !== null) {
      clearInterval(this.elapsedTimer);
      this.elapsedTimer = null;
    }
  }

  private appendLine(stream: CliOperationOutputStream, text: string): void {
    const trimmed = text.replace(/\r\n/g, '\n').trim();
    if (!trimmed) return;
    this.openStream = null;
    const lines = trimmed.split('\n');
    this.outputLines.update((current) => {
      const next = [
        ...current,
        ...lines.map((line) => ({ id: this.nextLineId++, stream, text: line })),
      ];
      return next.length > MAX_OUTPUT_LINES ? next.slice(next.length - MAX_OUTPUT_LINES) : next;
    });
  }

  private appendChunk(stream: CliOperationOutputStream, rawText: string): void {
    if (!rawText) return;
    if (stream === 'command' || stream === 'status') {
      this.appendLine(stream, rawText);
      return;
    }

    const normalized = rawText.replace(/\r\n/g, '\n');
    const parts = normalized.split('\n');
    const endsWithNewline = normalized.endsWith('\n');

    this.outputLines.update((current) => {
      const next = [...current];
      for (let i = 0; i < parts.length; i += 1) {
        const part = parts[i];
        const isLastPart = i === parts.length - 1;
        if (isLastPart && endsWithNewline && part === '') {
          this.openStream = null;
          continue;
        }

        const hasCarriageReturn = part.includes('\r');
        const rendered = hasCarriageReturn ? (part.split('\r').pop() ?? '') : part;

        if (i === 0 && this.openStream === stream && next.length > 0) {
          const last = next[next.length - 1];
          next[next.length - 1] = {
            ...last,
            text: hasCarriageReturn ? rendered : last.text + rendered,
          };
        } else if (rendered.length > 0 || !isLastPart) {
          next.push({ id: this.nextLineId++, stream, text: rendered });
        }

        this.openStream = isLastPart && !endsWithNewline ? stream : null;
      }

      return next.length > MAX_OUTPUT_LINES ? next.slice(next.length - MAX_OUTPUT_LINES) : next;
    });
  }

  private async run(request: CliOperationRequest, action: InstallAction): Promise<void> {
    if (this.stage() !== 'idle') return;
    const seq = ++this.runSeq;
    const checkedPlan = this.matches(request) ? this.plan() : null;
    this.lastAction = action;
    this.request.set({ ...request });
    this.plan.set(null);
    this.result.set(null);
    this.error.set(null);
    this.cancelling.set(false);
    this.cancelled.set(false);
    this.outputLines.set([]);
    this.openStream = null;
    this.streamedStdout = false;
    this.streamedStderr = false;
    this.stage.set('checking');
    this.startTimer();

    try {
      // Execution revalidates the plan in the backend. Reuse a completed check so clicking
      // Update does not make the user wait for a redundant registry lookup first.
      const plan =
        action !== 'check' &&
        checkedPlan?.ready &&
        (checkedPlan.installer !== 'npm' || checkedPlan.resolvedVersion)
          ? checkedPlan
          : await this.agents.previewCliOperation(request);
      if (seq !== this.runSeq) return;
      this.plan.set(plan);
      if (plan.ready && plan.installer === 'npm' && !plan.resolvedVersion) {
        throw new Error(
          'Could not query the available npm version. Check network or proxy settings and retry.',
        );
      }
      // A current, healthy installation needs no write. Repair is always a deliberate action.
      if (!plan.ready || action === 'check' || (plan.upToDate && action !== 'repair')) return;

      await this.ensureOutputListener();
      if (seq !== this.runSeq) return;
      this.stage.set('installing');
      const result = await this.agents.executeCliOperation({ ...request, confirmed: true });
      if (seq !== this.runSeq) return;

      // Backfill captured output when no live chunks were streamed (e.g. instant exit or tests).
      if (!this.streamedStdout && result.stdout?.trim()) {
        this.appendChunk('stdout', result.stdout);
      }
      if (!this.streamedStderr && result.stderr?.trim()) {
        this.appendChunk('stderr', result.stderr);
      }
      if (result.diagnostic?.trim()) {
        const last = this.outputLines().at(-1);
        if (!last || last.text !== result.diagnostic.trim()) {
          this.appendLine('status', result.diagnostic);
        }
      }

      this.result.set(result);
      this.cancelled.set(Boolean(result.cancelled));
    } catch (error) {
      if (seq !== this.runSeq) return;
      const message = error instanceof Error ? error.message : String(error);
      this.error.set(message);
      this.appendLine('stderr', message);
    } finally {
      if (seq === this.runSeq) {
        this.stopTimer();
        this.cancelling.set(false);
        this.stage.set('idle');
      }
    }
  }
}
