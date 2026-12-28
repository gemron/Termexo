import { runtimeMode } from '../core/services/tauri-runtime';
import { DatePipe } from '@angular/common';
import { Component, computed, effect, input, output, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';

import {
  HandoffBudgetError,
  hasSubstantiveContext,
  updateHandoffInstructions,
} from '../core/models/handoff';
import type { NativeAgentType } from '../core/models/agent.models';
import type { HandoffPackage, HandoffRecord } from '../core/models/handoff';
import type { HandoffProgress } from '../core/models/handoff-progress';
import type { TerminalSession } from '../core/models/workspace.models';
import { TranslatePipe } from '../core/i18n/translate.pipe';
import { ModalFocusDirective } from '../shared/modal-focus.directive';
import { IconComponent } from '../shared/icon/icon';
import { HandoffProgressComponent } from '../shared/handoff-progress';

const AGENT_DISPLAY_NAMES: Record<NativeAgentType, string> = {
  claude: 'Claude Code',
  codex: 'Codex CLI',
  opencode: 'OpenCode',
  antigravity: 'Antigravity',
  kimi: 'Kimi Code',
  amp: 'Amp CLI',
  pi: 'Pi Agent',
  grok: 'Grok Build',
};

export interface HandoffGenerateRequest {
  scope: 'terminal' | 'workspace';
  tokenBudget: number;
}

export type HandoffSendRequest =
  | {
      mode: 'terminal';
      terminalId: string;
      handoff: HandoffPackage;
    }
  | {
      mode: 'new-agent';
      agentType: NativeAgentType;
      handoff: HandoffPackage;
    };

@Component({
  selector: 'app-handoff-dialog',
  imports: [ModalFocusDirective, DatePipe, FormsModule, IconComponent, TranslatePipe, HandoffProgressComponent],
  templateUrl: './handoff-dialog.html',
  styleUrls: ['./dialog.scss', './handoff-dialog.scss'],
})
export class HandoffDialogComponent {
  protected readonly previewMode = runtimeMode() === 'preview';
  readonly records = input.required<HandoffRecord[]>();
  readonly projectEnabled = input(false);
  readonly projectRequested = output<string>();
  readonly preview = input<HandoffPackage | null>(null);
  readonly terminals =
    input.required<(TerminalSession & { agentType: NativeAgentType })[]>();
  readonly availableAgents = input<readonly NativeAgentType[]>([]);
  readonly activeTerminalId = input<string | null>(null);
  readonly busy = input(false);
  readonly progress = input<HandoffProgress | null>(null);
  readonly error = input<string | null>(null);

  readonly generated = output<HandoffGenerateRequest>();
  readonly recordSelected = output<HandoffRecord>();
  readonly recordDeleted = output<HandoffRecord>();
  readonly imported = output<void>();
  readonly exported = output<{ handoff: HandoffPackage; format: 'md' | 'json' }>();
  readonly sent = output<HandoffSendRequest>();
  readonly saved = output<HandoffPackage>();
  readonly cancelled = output<void>();

  /**
   * A package whose evidence fields are all empty still sends, but the receiving Agent gets
   * nothing to act on — the user is told before spending a turn on it.
   */
  protected readonly previewIsThin = computed(() => {
    const handoff = this.editedPreview();
    return !!handoff && !hasSubstantiveContext(handoff);
  });

  protected readonly mobilePane = signal<'build' | 'preview'>('build');
  protected readonly taskDraft = signal('');
  protected readonly nextDraft = signal('');
  protected readonly dirty = computed(() => {
    const preview = this.preview();
    return (
      !!preview && (this.taskDraft() !== preview.task || this.nextDraft() !== preview.nextAction)
    );
  });
  protected readonly confirmDiscard = signal(false);
  private pendingAction: (() => void) | null = null;
  protected readonly editedPreview = computed(() => {
    const original = this.preview();
    if (!original) return null;
    try {
      return updateHandoffInstructions(original, this.taskDraft(), this.nextDraft());
    } catch (error) {
      if (error instanceof HandoffBudgetError) return null;
      throw error;
    }
  });
  protected readonly editOverBudget = computed(() => !!this.preview() && !this.editedPreview());

  protected readonly scope = signal<'terminal' | 'workspace'>('terminal');
  protected readonly tokenBudget = signal(8_000);
  protected readonly targetSelection = signal('');
  protected readonly sourceTerminal = computed(() =>
    this.terminals().find((terminal) => terminal.id === this.activeTerminalId()),
  );
  protected readonly targetTerminals = computed(() => {
    const sourceId = this.preview()?.sourceTerminalId;
    return this.terminals().filter((terminal) => terminal.id !== sourceId);
  });

  constructor() {
    effect(() => {
      const preview = this.preview();
      this.taskDraft.set(preview?.task ?? '');
      this.nextDraft.set(preview?.nextAction ?? '');
      this.confirmDiscard.set(false);
      this.pendingAction = null;
      if (preview) this.mobilePane.set('preview');
    });
    effect(() => {
      const terminals = this.targetTerminals();
      const agents = this.availableAgents();
      const current = this.targetSelection();
      const valid =
        (current.startsWith('new:') && agents.includes(current.slice(4) as NativeAgentType)) ||
        (current.startsWith('terminal:') &&
          terminals.some((terminal) => terminal.id === current.slice(9)));
      if (!valid) {
        const activeAgent = this.sourceTerminal()?.agentType;
        const otherTerminal = terminals.find((t) => t.id !== this.activeTerminalId());
        const preferredNewAgent = agents.find((agent) => agent !== activeAgent) ?? agents[0];
        if (preferredNewAgent) {
          this.targetSelection.set(`new:${preferredNewAgent}`);
        } else if (otherTerminal) {
          this.targetSelection.set(`terminal:${otherTerminal.id}`);
        } else if (terminals[0]) {
          this.targetSelection.set(`terminal:${terminals[0].id}`);
        } else {
          this.targetSelection.set('');
        }
      }
    });
  }

  protected agentDisplayName(agentType: NativeAgentType): string {
    return AGENT_DISPLAY_NAMES[agentType] ?? agentType;
  }

  protected emitSend(handoff: HandoffPackage): void {
    if (this.editOverBudget()) return;
    const selection = this.targetSelection();
    if (selection.startsWith('new:')) {
      const agentType = selection.slice(4) as NativeAgentType;
      if (this.availableAgents().includes(agentType)) {
        this.sent.emit({ mode: 'new-agent', agentType, handoff });
      }
      return;
    }
    if (selection.startsWith('terminal:')) {
      const terminalId = selection.slice(9);
      if (this.targetTerminals().some((terminal) => terminal.id === terminalId)) {
        this.sent.emit({ mode: 'terminal', terminalId, handoff });
      }
    }
  }

  private requestAction(action: () => void): void {
    if (this.busy()) return;
    if (this.dirty()) {
      this.pendingAction = action;
      this.confirmDiscard.set(true);
    } else {
      action();
    }
  }

  protected requestClose(): void {
    this.requestAction(() => this.cancelled.emit());
  }

  protected selectRecord(record: HandoffRecord): void {
    if (record.id === this.preview()?.id) {
      this.mobilePane.set('preview');
      return;
    }
    this.requestAction(() => {
      this.recordSelected.emit(record);
      this.mobilePane.set('preview');
    });
  }

  protected requestImport(): void {
    this.requestAction(() => this.imported.emit());
  }

  protected deleteRecord(record: HandoffRecord): void {
    if (this.busy()) return;
    if (record.id === this.preview()?.id) this.requestAction(() => this.recordDeleted.emit(record));
    else this.recordDeleted.emit(record);
  }

  protected keepEditing(): void {
    this.pendingAction = null;
    this.confirmDiscard.set(false);
    this.mobilePane.set('preview');
  }

  protected discardChanges(): void {
    if (this.busy()) return;
    const action = this.pendingAction;
    this.pendingAction = null;
    this.confirmDiscard.set(false);
    this.taskDraft.set(this.preview()?.task ?? '');
    this.nextDraft.set(this.preview()?.nextAction ?? '');
    action?.();
  }

  protected saveChanges(): void {
    const handoff = this.editedPreview();
    if (!this.busy() && this.dirty() && handoff?.task && handoff.nextAction)
      this.saved.emit(handoff);
  }

  protected generate(): void {
    this.requestAction(() =>
      this.generated.emit({
        scope: this.scope(),
        tokenBudget: Math.min(32_000, Math.max(512, this.tokenBudget() || 8_000)),
      }),
    );
  }
}
