import { Component, computed, effect, ElementRef, inject, input, signal, viewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';

import { I18nService, registerTranslations } from '../core/i18n/i18n.service';
import { TranslatePipe } from '../core/i18n/translate.pipe';
import type { AgentType } from '../core/models/workspace.models';
import {
  AGENT_SLASH_COMMANDS,
  filterSlashCommands,
  type TerminalSlashCommand,
} from './terminal-slash-commands';

registerTranslations({
  en: {
    'terminal.mobileMessage': 'Command, /slash, or message',
    'terminal.mobileSend': 'Send',
    'terminal.mobileHint': 'Enter to send · Type / for commands · Shift+Enter for new line',
    'terminal.mobileSendFailed': 'Could not send. Check the connection and try again.',
    'terminal.mobileSlashTitle': 'Slash commands',
    'terminal.mobileSlashButton': 'Insert / command',
    'terminal.mobileSlashLive': 'Open CLI / menu',
    'terminal.mobileSlashSendNow': 'Send now',
  },
  'zh-CN': {
    'terminal.mobileMessage': '输入 / 命令或消息',
    'terminal.mobileSend': '发送',
    'terminal.mobileHint': 'Enter 发送 · 输入 / 查看命令提示 · Shift+Enter 换行',
    'terminal.mobileSendFailed': '发送失败，请检查连接后重试。',
    'terminal.mobileSlashTitle': '斜杠命令提示',
    'terminal.mobileSlashButton': '输入 / 命令',
    'terminal.mobileSlashLive': '直发 / 到终端',
    'terminal.mobileSlashSendNow': '立即发送',
  },
  de: {
    'terminal.mobileMessage': 'Befehl, /Slash oder Nachricht',
    'terminal.mobileSend': 'Senden',
    'terminal.mobileHint': 'Enter zum Senden · / für Befehle · Shift+Enter für neue Zeile',
    'terminal.mobileSendFailed': 'Senden fehlgeschlagen. Verbindung prüfen und erneut versuchen.',
    'terminal.mobileSlashTitle': 'Slash-Befehle',
    'terminal.mobileSlashButton': '/ Befehl einfügen',
    'terminal.mobileSlashLive': 'CLI / Menü öffnen',
    'terminal.mobileSlashSendNow': 'Sofort senden',
  },
});

/** This field belongs to the page, never to xterm's moving cursor or output renderer. */
@Component({
  selector: 'app-terminal-mobile-input',
  imports: [FormsModule, TranslatePipe],
  template: `
    @if (slashMenuOpen()) {
      <div
        class="slash-popup"
        role="listbox"
        [attr.aria-label]="'terminal.mobileSlashTitle' | t"
        (mousedown)="$event.preventDefault(); $event.stopPropagation()"
      >
        <div class="slash-popup-head">
          <span>{{ 'terminal.mobileSlashTitle' | t }} ({{ slashSuggestions().length }})</span>
          @if (sendRaw()) {
            <button
              type="button"
              class="slash-live-btn"
              data-testid="mobile-slash-live"
              [disabled]="disabled() || sending()"
              (click)="triggerNativeSlashMenu()"
            >
              {{ 'terminal.mobileSlashLive' | t }}
            </button>
          }
        </div>
        <div class="slash-list">
          @for (item of slashSuggestions(); track item.command; let index = $index) {
            <div
              class="slash-row"
              role="option"
              [class.active]="index === activeIndex()"
              [attr.aria-selected]="index === activeIndex()"
            >
              <button
                type="button"
                class="slash-pick"
                (click)="applyCommand(item)"
              >
                <code>{{ item.command }}</code>
                <span>{{ commandDescription(item) }}</span>
              </button>
              <button
                type="button"
                class="slash-run"
                [attr.aria-label]="('terminal.mobileSlashSendNow' | t) + ' ' + item.command"
                [title]="'terminal.mobileSlashSendNow' | t"
                [disabled]="disabled() || sending()"
                (click)="runCommandNow(item)"
              >
                ↵
              </button>
            </div>
          }
        </div>
      </div>
    }
    <form (submit)="$event.preventDefault(); send()" (mousedown)="$event.stopPropagation()">
      @if (supportsSlashCommands()) {
        <button
          type="button"
          class="slash-toggle"
          data-testid="mobile-slash-trigger"
          [class.active]="slashMenuOpen()"
          [disabled]="disabled()"
          [attr.aria-label]="'terminal.mobileSlashButton' | t"
          [title]="'terminal.mobileSlashButton' | t"
          (mousedown)="$event.preventDefault()"
          (click)="toggleSlashTrigger()"
        >
          /
        </button>
      }
      <textarea
        #messageInput
        name="terminalMessage"
        rows="2"
        maxlength="32000"
        spellcheck="false"
        autocomplete="off"
        autocapitalize="off"
        enterkeyhint="send"
        [attr.aria-label]="'terminal.mobileMessage' | t"
        [placeholder]="'terminal.mobileMessage' | t"
        [ngModel]="text()"
        (ngModelChange)="onTextChange($event)"
        [disabled]="disabled()"
        (keydown)="onKeydown($event)"
      ></textarea>
      <button
        type="submit"
        class="send-btn"
        [disabled]="disabled() || sending() || !text()"
      >
        {{ 'terminal.mobileSend' | t }}
      </button>
      <small>{{ (failed() ? 'terminal.mobileSendFailed' : 'terminal.mobileHint') | t }}</small>
    </form>
  `,
  styles: `
    :host {
      position: relative;
      display: block;
      min-width: 0;
      border-top: 1px solid var(--border);
      background: var(--surface-1);
    }
    .slash-popup {
      position: absolute;
      left: 8px;
      right: 8px;
      bottom: calc(100% + 6px);
      z-index: 20;
      display: flex;
      flex-direction: column;
      border: 1px solid var(--border-strong, var(--border));
      border-radius: 10px;
      background: var(--surface-raised, var(--surface-1));
      box-shadow: 0 12px 28px rgb(0 0 0 / 42%);
      overflow: hidden;
    }
    .slash-popup-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding: 6px 10px;
      border-bottom: 1px solid var(--border);
      font-size: var(--ui-text-11);
      color: var(--text-muted);
    }
    .slash-live-btn {
      padding: 2px 8px;
      border: 1px solid var(--border);
      border-radius: 999px;
      background: var(--surface-2);
      color: var(--accent, var(--text));
      font-size: var(--ui-text-11);
      font-weight: 600;
      line-height: 1.4;
    }
    .slash-list {
      max-height: 210px;
      overflow-y: auto;
      overscroll-behavior: contain;
    }
    .slash-row {
      display: grid;
      grid-template-columns: minmax(0, 1fr) auto;
      align-items: center;
      border-bottom: 1px solid color-mix(in srgb, var(--border) 55%, transparent);
    }
    .slash-row:last-child {
      border-bottom: 0;
    }
    .slash-row.active {
      background: color-mix(in srgb, var(--accent, #58c7a0) 14%, transparent);
    }
    .slash-pick {
      display: flex;
      align-items: baseline;
      gap: 10px;
      min-width: 0;
      padding: 9px 10px;
      border: 0;
      background: transparent;
      color: var(--text);
      text-align: left;
    }
    .slash-pick code {
      flex: 0 0 auto;
      font: 600 var(--ui-text-13)/1.2 var(--mono);
      color: var(--accent, #58c7a0);
    }
    .slash-pick span {
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      font-size: var(--ui-text-12);
      color: var(--text-muted);
    }
    .slash-run {
      min-width: 34px;
      height: 100%;
      padding: 0 10px;
      border: 0;
      border-left: 1px solid color-mix(in srgb, var(--border) 55%, transparent);
      background: transparent;
      color: var(--text-muted);
      font-size: var(--ui-text-13);
    }
    .slash-run:active {
      background: var(--surface-2);
      color: var(--text);
    }
    form {
      display: grid;
      grid-template-columns: auto minmax(0, 1fr) auto;
      gap: 6px 8px;
      padding: 8px 10px;
    }
    form:not(:has(.slash-toggle)) {
      grid-template-columns: minmax(0, 1fr) auto;
    }
    .slash-toggle {
      align-self: stretch;
      min-width: 36px;
      padding: 0 10px;
      border: 1px solid var(--border);
      border-radius: 6px;
      background: var(--surface-0);
      color: var(--accent, var(--text));
      font: 700 var(--ui-text-16)/1 var(--mono);
    }
    .slash-toggle.active {
      border-color: var(--accent, #58c7a0);
      background: color-mix(in srgb, var(--accent, #58c7a0) 14%, var(--surface-0));
    }
    textarea {
      min-width: 0;
      width: 100%;
      min-height: 46px;
      max-height: 110px;
      resize: none;
      font: var(--ui-text-16)/1.4 var(--mono);
      color: var(--text);
      background: var(--surface-0);
      padding: 7px 9px;
      border: 1px solid var(--border);
      border-radius: 6px;
    }
    .send-btn {
      align-self: stretch;
      padding: 0 12px;
      border-radius: 6px;
      color: var(--text);
      background: var(--surface-2);
    }
    button:disabled {
      opacity: 0.45;
    }
    small {
      grid-column: 1 / -1;
      color: var(--text-muted);
      font-size: var(--ui-text-10);
    }
  `,
})
export class TerminalMobileInputComponent {
  private readonly i18n = inject(I18nService);
  private readonly messageInput = viewChild<ElementRef<HTMLTextAreaElement>>('messageInput');

  readonly agentType = input<AgentType>('claude');
  readonly disabled = input(false);
  readonly sendText = input.required<(text: string) => Promise<void>>();
  readonly sendRaw = input<((data: string) => Promise<void>) | null>(null);

  protected readonly text = signal('');
  protected readonly sending = signal(false);
  protected readonly failed = signal(false);
  protected readonly slashDismissed = signal(false);
  protected readonly activeIndex = signal(0);

  protected readonly supportsSlashCommands = computed(
    () => (AGENT_SLASH_COMMANDS[this.agentType()]?.length ?? 0) > 0,
  );
  protected readonly slashSuggestions = computed(() =>
    filterSlashCommands(this.agentType(), this.text()),
  );
  protected readonly slashMenuOpen = computed(
    () => !this.disabled() && !this.slashDismissed() && this.slashSuggestions().length > 0,
  );

  constructor() {
    effect(() => {
      const count = this.slashSuggestions().length;
      if (this.activeIndex() >= count) {
        this.activeIndex.set(0);
      }
    });
  }

  protected onTextChange(value: string): void {
    this.text.set(value);
    this.slashDismissed.set(false);
    this.activeIndex.set(0);
  }

  protected toggleSlashTrigger(): void {
    if (this.disabled()) return;
    if (this.slashMenuOpen()) {
      this.slashDismissed.set(true);
      if (this.text() === '/') {
        this.text.set('');
      }
      return;
    }
    this.slashDismissed.set(false);
    if (!this.text().startsWith('/')) {
      this.text.set('/' + this.text().replace(/^\s+/, ''));
    }
    this.activeIndex.set(0);
    this.messageInput()?.nativeElement.focus();
  }

  protected commandDescription(item: TerminalSlashCommand): string {
    return this.i18n.activeLanguage().startsWith('zh') ? item.descriptionZh : item.descriptionEn;
  }

  protected applyCommand(item: TerminalSlashCommand): void {
    this.text.set(item.acceptsArgs ? `${item.command} ` : item.command);
    this.slashDismissed.set(true);
    this.messageInput()?.nativeElement.focus();
  }

  protected async runCommandNow(item: TerminalSlashCommand): Promise<void> {
    if (this.disabled() || this.sending()) return;
    this.slashDismissed.set(true);
    this.text.set(item.command);
    await this.send();
  }

  protected async triggerNativeSlashMenu(): Promise<void> {
    const raw = this.sendRaw();
    if (!raw || this.disabled() || this.sending()) return;
    this.sending.set(true);
    this.failed.set(false);
    try {
      await raw('/');
      this.slashDismissed.set(true);
      if (this.text().startsWith('/')) {
        this.text.set('');
      }
    } catch {
      this.failed.set(true);
    } finally {
      this.sending.set(false);
    }
  }

  protected onKeydown(event: KeyboardEvent): void {
    if (event.isComposing || event.keyCode === 229) return;
    if (this.slashMenuOpen()) {
      const suggestions = this.slashSuggestions();
      if (event.key === 'ArrowDown') {
        event.preventDefault();
        this.activeIndex.set((this.activeIndex() + 1) % suggestions.length);
        return;
      }
      if (event.key === 'ArrowUp') {
        event.preventDefault();
        this.activeIndex.set((this.activeIndex() - 1 + suggestions.length) % suggestions.length);
        return;
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        this.slashDismissed.set(true);
        return;
      }
      if (event.key === 'Tab') {
        const picked = suggestions[this.activeIndex()];
        if (picked) {
          event.preventDefault();
          this.applyCommand(picked);
        }
        return;
      }
      if (event.key === 'Enter' && !event.shiftKey) {
        const picked = suggestions[this.activeIndex()];
        if (picked && this.text().toLowerCase() !== picked.command.toLowerCase()) {
          event.preventDefault();
          this.applyCommand(picked);
          return;
        }
      }
    }
    if (event.key !== 'Enter' || event.shiftKey) return;
    event.preventDefault();
    void this.send();
  }

  protected async send(): Promise<void> {
    const text = this.text();
    if (!text || this.disabled() || this.sending()) return;
    this.sending.set(true);
    this.failed.set(false);
    try {
      await this.sendText()(text);
      if (this.text() === text) {
        this.text.set('');
        this.slashDismissed.set(false);
      }
    } catch {
      this.failed.set(true);
    } finally {
      this.sending.set(false);
    }
  }
}
