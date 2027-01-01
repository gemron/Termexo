import {
  Component,
  DestroyRef,
  ElementRef,
  afterNextRender,
  computed,
  effect,
  inject,
  input,
  output,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
import '../core/i18n/attention.i18n';
import { I18nService } from '../core/i18n/i18n.service';
import { TranslatePipe } from '../core/i18n/translate.pipe';
import { AppStateService } from '../core/services/app-state.service';
import { RemoteConnectionService } from '../core/services/remote-connection.service';
import { TerminalGatewayService } from '../core/services/terminal-gateway.service';
import { IconComponent } from '../shared/icon/icon';
import {
  parseAnsiScreenSnapshot,
  type TerminalScreenSnapshot,
} from '../terminal/terminal-screen-snapshot';
import type { PeekTarget } from './work-terminal';

@Component({
  selector: 'app-cross-workspace-peek',
  imports: [TranslatePipe, IconComponent, NgTemplateOutlet],
  templateUrl: './cross-workspace-peek.html',
  styleUrl: './cross-workspace-peek.scss',
  host: { '(document:visibilitychange)': 'visibilityChanged()' },
})
export class CrossWorkspacePeekComponent {
  readonly target = input.required<PeekTarget>();
  readonly inline = input(false);
  readonly showTerminalName = input(true);
  readonly closed = output<void>();
  readonly openTerminal = output<string>();
  protected readonly i18n = inject(I18nService);
  private readonly gateway = inject(TerminalGatewayService);
  private readonly app = inject(AppStateService);
  protected readonly remote = inject(RemoteConnectionService);
  private readonly dialog = viewChild<ElementRef<HTMLDialogElement>>('dialog');
  protected readonly screen = signal<TerminalScreenSnapshot | null>(null);
  protected readonly capturedAt = signal(0);
  protected readonly reason = signal<'restarted' | 'exited' | 'error' | ''>('');
  protected readonly loading = signal(false);
  protected readonly following = signal(false);
  private readonly hidden = signal(document.hidden);
  private readonly acceptedRevision = signal<number | null>(null);
  private readonly current = computed(() =>
    this.app
      .workspaces()
      .find((w) => w.id === this.target().workspaceId)
      ?.terminals.find((t) => t.id === this.target().terminalId),
  );
  private generation = 0;
  private stop?: () => void;
  private frame?: number;
  private dirty = false;
  private lastSequence = -1;
  private instanceId?: string;
  // The phone detail recomputes its target when labels, quota or boards update.
  // Keep the original launch until the user explicitly accepts a replacement.
  private readonly original = computed(() => this.target(), {
    equal: (a, b) => a.workspaceId === b.workspaceId && a.terminalId === b.terminalId,
  });
  private seenSession = false;
  private readonly expected = computed(
    () => this.acceptedRevision() ?? this.original().runtimeRevision,
  );

  constructor() {
    afterNextRender(() => {
      const dialog = this.dialog()?.nativeElement;
      if (dialog?.showModal) dialog.showModal();
      else dialog?.setAttribute('open', '');
    });
    effect(() => {
      this.original();
      untracked(() => {
        this.seenSession = false;
        this.acceptedRevision.set(null);
        this.following.set(false);
        this.reset();
      });
    });
    effect(() => {
      const current = this.current();
      const expected = this.expected();
      if (current) this.seenSession = true;
      if (this.seenSession && !current) this.invalidate('exited');
      else if (
        (current ? (current.runtimeRevision ?? 0) : this.target().runtimeRevision) !== expected
      )
        this.invalidate('restarted');
    });
    effect(() => {
      const hidden = this.hidden();
      untracked(() => {
        if (hidden) this.detach();
        else if (this.following() && !this.reason()) void this.listen();
      });
    });
    inject(DestroyRef).onDestroy(() => {
      this.detach();
      this.dialog()?.nativeElement.close?.();
    });
  }

  protected visibilityChanged(): void {
    this.hidden.set(document.hidden);
  }

  private reset(): void {
    this.detach();
    this.lastSequence = -1;
    this.instanceId = undefined;
    this.capturedAt.set(0);
    this.screen.set(null);
    this.reason.set('');
    if (!this.hidden()) void this.refresh();
  }

  private detach(): void {
    ++this.generation;
    this.stop?.();
    this.stop = undefined;
    if (this.frame !== undefined) cancelAnimationFrame(this.frame);
    this.frame = undefined;
    this.dirty = false;
    this.loading.set(false);
  }

  private invalidate(reason: 'restarted' | 'exited' | 'error'): void {
    this.detach();
    this.reason.set(reason);
    this.following.set(false);
  }

  protected toggleFollow(): void {
    if (this.following()) {
      this.following.set(false);
      this.detach();
    } else {
      this.following.set(true);
      void this.listen();
    }
  }

  private async listen(): Promise<void> {
    this.detach();
    const generation = this.generation;
    try {
      const stop = await this.gateway.observeReadOnly(this.target().terminalId, this.expected(), {
        sequence: this.lastSequence,
        instanceId: this.instanceId,
        onRevalidated: () => {
          if (generation === this.generation) this.schedule();
        },
        onOutput: () => {
          if (generation === this.generation) this.schedule();
        },
        onInvalidated: (reason) => {
          if (generation === this.generation) this.invalidate(reason);
        },
      });
      if (generation !== this.generation) {
        stop();
        return;
      }
      this.stop = stop;
      await this.refresh();
    } catch {
      if (generation === this.generation) this.invalidate('error');
    }
  }

  /** ANSI chunks may contain cursor motion. Redraw from the host grid, never append them as text. */
  private schedule(): void {
    if (this.loading()) {
      this.dirty = true;
      return;
    }
    if (this.frame !== undefined) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = undefined;
      void this.refresh();
    });
  }

  protected reopen(): void {
    this.acceptedRevision.set(this.current()?.runtimeRevision ?? this.target().runtimeRevision);
    this.reset();
  }

  protected async refresh(): Promise<void> {
    if (this.loading() || this.hidden()) return;
    const generation = this.generation;
    const id = this.target().terminalId;
    const expected = this.expected();
    this.loading.set(true);
    try {
      const snapshot = await this.gateway.readScreenSnapshot(id);
      if (generation !== this.generation || this.target().terminalId !== id) return;
      if (
        snapshot.runtimeRevision !== expected ||
        (this.instanceId && snapshot.instanceId && snapshot.instanceId !== this.instanceId)
      ) {
        return this.invalidate('restarted');
      }
      this.instanceId ??= snapshot.instanceId;
      if (snapshot.sequence < this.lastSequence) return;
      this.lastSequence = snapshot.sequence;
      this.screen.set(
        parseAnsiScreenSnapshot(
          snapshot.data,
          snapshot.grid?.rows ?? 64,
          snapshot.grid?.cols ?? 200,
        ),
      );
      this.capturedAt.set(Date.now());
      this.reason.set('');
    } catch {
      if (generation === this.generation) this.invalidate('error');
    } finally {
      if (generation === this.generation) {
        this.loading.set(false);
        if (this.dirty && this.following()) {
          this.dirty = false;
          this.schedule();
        }
      }
    }
  }

  protected close(): void {
    this.detach();
    this.dialog()?.nativeElement.close?.();
    this.closed.emit();
  }
}
