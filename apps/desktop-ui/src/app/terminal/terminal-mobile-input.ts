import { Component, computed, effect, ElementRef, inject, input, output, signal, viewChild } from '@angular/core';

import { I18nService, registerTranslations } from '../core/i18n/i18n.service';
import { TranslatePipe } from '../core/i18n/translate.pipe';
import { TERMINAL_SUBMIT_KEY } from '../core/models/terminal-input';
import type { AgentType } from '../core/models/workspace.models';
import { clipboardImage } from './terminal-clipboard';
import type { QuickKey } from './terminal-key-sequences';
import {
  AGENT_SLASH_COMMANDS,
  filterSlashCommands,
  type TerminalSlashCommand,
} from './terminal-slash-commands';

interface InlineQuickKey {
  readonly key: QuickKey;
  readonly label: string;
  readonly destructive?: boolean;
}

const INLINE_QUICK_KEYS: readonly InlineQuickKey[] = [
  { key: 'escape', label: 'Esc' },
  { key: 'backspace', label: '⌫' },
  { key: 'tab', label: 'Tab' },
  { key: 'shiftTab', label: '⇧Tab' },
  { key: 'up', label: '↑' },
  { key: 'down', label: '↓' },
  { key: 'enter', label: '↵' },
  { key: 'ctrlC', label: 'Ctrl+C', destructive: true },
];

const MAX_HISTORY_ENTRIES = 30;
const QUICK_BAR_STORAGE_KEY = 'termexo.mobileQuickBarOpen';

function readQuickBarOpen(): boolean {
  try {
    return localStorage.getItem(QUICK_BAR_STORAGE_KEY) !== 'false';
  } catch {
    return true;
  }
}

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
    'terminal.mobileHistoryPrev': 'Previous message',
    'terminal.mobileHistoryLabel': 'Prev',
    'terminal.mobileQuickBar': 'Terminal shortcut keys',
    'terminal.mobileQuickBarShow': 'Show shortcut keys',
    'terminal.mobileQuickBarHide': 'Hide shortcut keys',
    'terminal.mobileBackspace': 'Backspace',
    'terminal.mobileChooseImage': 'Choose an image',
    'terminal.mobileImageLabel': 'Image',
    'terminal.mobileImageReady': 'Image pasted. Tap Send to submit.',
    'terminal.mobileImageFailed': 'Could not paste the image: {error}',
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
    'terminal.mobileHistoryPrev': '填入上一条已发送消息',
    'terminal.mobileHistoryLabel': '上一条',
    'terminal.mobileQuickBar': '终端常用快捷键',
    'terminal.mobileQuickBarShow': '展开快捷键栏',
    'terminal.mobileQuickBarHide': '收起快捷键栏',
    'terminal.mobileBackspace': '退格',
    'terminal.mobileChooseImage': '选择要粘贴的图片',
    'terminal.mobileImageLabel': '图片',
    'terminal.mobileImageReady': '图片已粘贴，点击发送提交。',
    'terminal.mobileImageFailed': '无法粘贴图片：{error}',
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
    'terminal.mobileHistoryPrev': 'Vorherige Nachricht',
    'terminal.mobileHistoryLabel': 'Zurück',
    'terminal.mobileQuickBar': 'Terminal-Kurztasten',
    'terminal.mobileQuickBarShow': 'Kurztasten einblenden',
    'terminal.mobileQuickBarHide': 'Kurztasten ausblenden',
    'terminal.mobileChooseImage': 'Bild auswählen',
    'terminal.mobileImageLabel': 'Bild',
    'terminal.mobileImageReady': 'Bild eingefügt. Zum Abschicken auf Senden tippen.',
    'terminal.mobileImageFailed': 'Bild konnte nicht eingefügt werden: {error}',
  },
});

/** This field belongs to the page, never to xterm's moving cursor or output renderer. */
@Component({
  selector: 'app-terminal-mobile-input',
  imports: [TranslatePipe],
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
    @if (quickBarOpen()) {
    <div
      class="quick-bar"
      role="toolbar"
      [attr.aria-label]="'terminal.mobileQuickBar' | t"
      (mousedown)="$event.preventDefault(); $event.stopPropagation()"
    >
      @if (pasteImage()) {
        <input
          #imagePicker
          type="file"
          accept="image/png,image/jpeg,image/webp,image/gif"
          hidden
          (change)="onImageSelected(imagePicker)"
        />
        <button
          type="button"
          class="quick-chip"
          [disabled]="disabled() || sending()"
          [attr.aria-label]="'terminal.mobileChooseImage' | t"
          (click)="imagePicker.click()"
        >
          {{ 'terminal.mobileImageLabel' | t }}
        </button>
      }
      @for (item of inlineQuickKeys; track item.key) {
        <button
          type="button"
          class="quick-chip"
          [class.destructive]="item.destructive"
          [attr.data-quick-key]="item.key"
          [attr.aria-label]="item.key === 'backspace' ? ('terminal.mobileBackspace' | t) : null"
          [disabled]="disabled()"
          (mousedown)="$event.preventDefault()"
          (click)="onQuickKey(item.key)"
        >
          {{ item.label }}
        </button>
      }
      @if (hasHistory()) {
        <button
          type="button"
          class="quick-chip history-chip"
          data-testid="mobile-history-prev"
          [disabled]="disabled()"
          [attr.aria-label]="'terminal.mobileHistoryPrev' | t"
          [title]="'terminal.mobileHistoryPrev' | t"
          (mousedown)="$event.preventDefault()"
          (click)="recallPreviousHistory()"
        >
          ↺ {{ 'terminal.mobileHistoryLabel' | t }}
        </button>
      }
    </div>
    }
    <form (submit)="$event.preventDefault(); send()" (mousedown)="$event.stopPropagation()">
      <button
        type="button"
        class="quick-bar-toggle"
        data-testid="mobile-quickbar-toggle"
        [class.active]="quickBarOpen()"
        [attr.aria-expanded]="quickBarOpen()"
        [attr.aria-label]="(quickBarOpen() ? 'terminal.mobileQuickBarHide' : 'terminal.mobileQuickBarShow') | t"
        [title]="(quickBarOpen() ? 'terminal.mobileQuickBarHide' : 'terminal.mobileQuickBarShow') | t"
        (mousedown)="$event.preventDefault()"
        (click)="toggleQuickBar()"
      >
        {{ quickBarOpen() ? '⌄' : '⌃' }}
      </button>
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
        rows="1"
        maxlength="32000"
        spellcheck="false"
        autocomplete="off"
        autocapitalize="off"
        enterkeyhint="send"
        [attr.aria-label]="'terminal.mobileMessage' | t"
        [placeholder]="'terminal.mobileMessage' | t"
        [disabled]="disabled() && !copyOnly()"
        [readOnly]="copyOnly()"
        (input)="onInput($event)"
        (paste)="onPaste($event)"
        (beforeinput)="onBeforeInput($event)"
        (compositionstart)="onCompositionStart()"
        (compositionend)="onCompositionEnd($event)"
        (keydown)="onKeydown($event)"
        (keyup)="onKeyup($event)"
      ></textarea>
      <button
        type="submit"
        class="send-btn"
        [disabled]="disabled() || sending() || (!text() && !imageReady())"
        (mousedown)="$event.preventDefault()"
      >
        {{ 'terminal.mobileSend' | t }}
      </button>
      @if (failed()) {
        <small class="send-error" role="alert">{{ 'terminal.mobileSendFailed' | t }}</small>
      }
      @if (imageError()) {
        <small class="send-error" role="alert">{{ imageError() }}</small>
      } @else if (imageReady()) {
        <small class="image-status" role="status">{{ 'terminal.mobileImageReady' | t }}</small>
      }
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
      min-height: 44px;
      min-width: 44px;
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
    .quick-bar {
      display: flex;
      align-items: center;
      gap: 4px;
      overflow-x: auto;
      scrollbar-width: none;
      padding: 4px 8px 0;
      -webkit-overflow-scrolling: touch;
    }
    .quick-bar::-webkit-scrollbar {
      display: none;
    }
    .quick-chip {
      flex: 0 0 auto;
      min-width: 32px;
      height: 30px;
      padding: 0 7px;
      border: 1px solid var(--border);
      border-radius: 5px;
      background: var(--surface-0);
      color: var(--text-secondary, var(--text));
      font: 600 var(--ui-text-11)/1 var(--mono);
      touch-action: manipulation;
      user-select: none;
    }
    .quick-chip:active:enabled {
      border-color: var(--accent, var(--border));
      color: var(--accent, var(--text));
      background: color-mix(in srgb, var(--accent, #58c7a0) 14%, var(--surface-0));
    }
    .quick-chip.destructive {
      color: var(--danger, var(--color-error));
    }
    .history-chip {
      margin-left: auto;
      font-family: inherit;
      font-weight: 500;
    }
    form {
      display: grid;
      grid-template-columns: auto auto minmax(0, 1fr) auto;
      gap: 4px 6px;
      padding: 5px 8px max(6px, env(safe-area-inset-bottom));
    }
    form:not(:has(.slash-toggle)) {
      grid-template-columns: auto minmax(0, 1fr) auto;
    }
    .quick-bar-toggle,
    .slash-toggle {
      align-self: stretch;
      min-width: 34px;
      min-height: 36px;
      padding: 0 8px;
      border: 1px solid var(--border);
      border-radius: 6px;
      background: var(--surface-0);
      color: var(--text-secondary, var(--text));
      font: 700 max(15px, var(--ui-text-15))/1 var(--mono);
      touch-action: manipulation;
    }
    .slash-toggle {
      color: var(--accent, var(--text));
      font: 700 max(16px, var(--ui-text-16))/1 var(--mono);
    }
    .quick-bar-toggle.active {
      color: var(--text);
    }
    .slash-toggle.active {
      border-color: var(--accent, #58c7a0);
      background: color-mix(in srgb, var(--accent, #58c7a0) 14%, var(--surface-0));
    }
    textarea {
      min-width: 0;
      width: 100%;
      min-height: 36px;
      max-height: 96px;
      resize: none;
      overflow-y: auto;
      scrollbar-width: thin;
      font: max(16px, var(--ui-text-16))/1.35 var(--mono);
      color: var(--text);
      background: var(--surface-0);
      padding: 6px 8px;
      border: 1px solid var(--border);
      border-radius: 6px;
    }
    .send-btn {
      min-width: 44px;
      min-height: 36px;
      align-self: stretch;
      padding: 0 12px;
      border: 1px solid color-mix(in srgb, var(--accent, #58c7a0) 35%, var(--border));
      border-radius: 6px;
      color: var(--text);
      background: color-mix(in srgb, var(--accent, #58c7a0) 18%, var(--surface-2));
      font-weight: 600;
      font-size: var(--ui-text-13);
      touch-action: manipulation;
    }
    .send-btn:active:enabled {
      background: color-mix(in srgb, var(--accent, #58c7a0) 30%, var(--surface-2));
    }
    button:disabled {
      opacity: 0.45;
    }
    .send-error {
      grid-column: 1 / -1;
      color: var(--danger, var(--color-error, #e06c75));
      font-size: var(--ui-text-11);
    }
    .image-status {
      grid-column: 1 / -1;
      color: var(--text-muted);
      font-size: var(--ui-text-11);
    }
  `,
})
export class TerminalMobileInputComponent {
  private readonly i18n = inject(I18nService);
  private readonly messageInput = viewChild<ElementRef<HTMLTextAreaElement>>('messageInput');

  readonly agentType = input<AgentType>('claude');
  readonly disabled = input(false);
  readonly copyOnly = input(false);
  readonly sendText = input.required<(text: string) => Promise<void>>();
  readonly sendRaw = input<((data: string) => Promise<void>) | null>(null);
  readonly pasteImage = input<((image: Blob) => Promise<void>) | null>(null);
  readonly quickKey = output<QuickKey>();

  protected readonly inlineQuickKeys = INLINE_QUICK_KEYS;
  protected readonly quickBarOpen = signal(readQuickBarOpen());
  protected readonly text = signal('');
  protected readonly sending = signal(false);
  protected readonly failed = signal(false);
  protected readonly imageReady = signal(false);
  protected readonly imageError = signal('');
  protected readonly slashDismissed = signal(false);
  protected readonly activeIndex = signal(0);
  private readonly history = signal<readonly string[]>([]);
  private historyCursor = -1;
  protected readonly hasHistory = computed(() => this.history().length > 0);
  private composing = false;
  private shiftHeld = false;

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
    // Mirror programmatic draft changes (slash selection, clear after send, tests) into the DOM
    // without touching `textarea.value` while a mobile IME composition is active.
    effect(() => {
      const value = this.text();
      const input = this.messageInput()?.nativeElement;
      if (input && !this.composing && input.value !== value) {
        input.value = value;
        this.resizeTextarea(input);
      }
    });
  }

  protected toggleQuickBar(): void {
    const next = !this.quickBarOpen();
    this.quickBarOpen.set(next);
    try {
      localStorage.setItem(QUICK_BAR_STORAGE_KEY, String(next));
    } catch {
      // Optional UI preference; keep working in-memory if storage is unavailable.
    }
  }

  protected onInput(event: Event): void {
    const target = event.target as HTMLTextAreaElement;
    this.onTextChange(target.value);
    this.resizeTextarea(target);
  }

  protected onPaste(event: ClipboardEvent): void {
    if (!this.pasteImage()) return;
    const image = clipboardImage(event.clipboardData);
    if (!image) return;
    event.preventDefault();
    void this.insertImage(image);
  }

  protected onImageSelected(picker: HTMLInputElement): void {
    const image = picker.files?.item(0);
    picker.value = '';
    if (image) void this.insertImage(image);
  }

  private async insertImage(image: Blob): Promise<void> {
    const paste = this.pasteImage();
    if (!paste || this.disabled() || this.sending()) return;
    this.sending.set(true);
    this.failed.set(false);
    this.imageError.set('');
    try {
      await paste(image);
      this.imageReady.set(true);
    } catch (error) {
      this.imageError.set(this.i18n.t('terminal.mobileImageFailed', {
        error: error instanceof Error ? error.message : String(error),
      }));
    } finally {
      this.sending.set(false);
    }
  }

  protected onQuickKey(key: QuickKey): void {
    if (key === 'backspace') {
      if (this.composing) return;
      const input = this.messageInput()?.nativeElement;
      if (input?.value) {
        this.deleteDraftCharacter(input);
        return;
      }
    }
    if (key === 'enter' || key === 'ctrlC') {
      this.imageReady.set(false);
      this.imageError.set('');
    }
    this.quickKey.emit(key);
  }

  private deleteDraftCharacter(input: HTMLTextAreaElement): void {
    const { selectionStart, selectionEnd } = input;
    if (selectionEnd === 0) return;
    const start = selectionStart === selectionEnd
      ? new Intl.Segmenter().segment(input.value).containing(selectionStart - 1)!.index
      : selectionStart;
    input.setRangeText('', start, selectionEnd, 'end');
    this.onTextChange(input.value);
    this.resizeTextarea(input);
  }

  protected onCompositionStart(): void {
    this.composing = true;
  }

  protected onCompositionEnd(event: Event): void {
    this.composing = false;
    const target = event.target as HTMLTextAreaElement;
    this.onTextChange(target.value);
    this.resizeTextarea(target);
  }

  protected onBeforeInput(event: Event): void {
    const inputEvent = event as InputEvent;
    // Android virtual keyboards with enterkeyhint="send" frequently send keydown(keyCode=229)
    // and then dispatch beforeinput(insertLineBreak) when tapping the Send/Enter key.
    if (
      inputEvent.inputType === 'insertLineBreak' &&
      !this.composing &&
      !inputEvent.isComposing &&
      !this.shiftHeld
    ) {
      inputEvent.preventDefault();
      if (this.tryAcceptSlashSuggestion()) {
        return;
      }
      void this.send();
    }
  }

  protected onTextChange(value: string): void {
    this.text.set(value);
    this.slashDismissed.set(false);
    this.activeIndex.set(0);
    this.historyCursor = -1;
  }

  protected recallPreviousHistory(): void {
    const entries = this.history();
    if (!entries.length || this.disabled()) return;
    const nextCursor = this.historyCursor < 0 ? entries.length - 1 : Math.max(0, this.historyCursor - 1);
    this.historyCursor = nextCursor;
    this.setDraft(entries[nextCursor]);
    this.slashDismissed.set(true);
    const input = this.messageInput()?.nativeElement;
    if (input) {
      input.focus();
      input.setSelectionRange(input.value.length, input.value.length);
    }
  }

  protected toggleSlashTrigger(): void {
    if (this.disabled()) return;
    if (this.slashMenuOpen()) {
      this.slashDismissed.set(true);
      if (this.text() === '/') {
        this.setDraft('');
      }
      return;
    }
    this.slashDismissed.set(false);
    if (!this.text().startsWith('/')) {
      this.setDraft('/' + this.text().replace(/^\s+/, ''));
    }
    this.activeIndex.set(0);
    this.messageInput()?.nativeElement.focus();
  }

  protected commandDescription(item: TerminalSlashCommand): string {
    return this.i18n.activeLanguage().startsWith('zh') ? item.descriptionZh : item.descriptionEn;
  }

  protected applyCommand(item: TerminalSlashCommand): void {
    this.setDraft(item.acceptsArgs ? `${item.command} ` : item.command);
    this.slashDismissed.set(true);
    this.messageInput()?.nativeElement.focus();
  }

  protected async runCommandNow(item: TerminalSlashCommand): Promise<void> {
    if (this.disabled() || this.sending()) return;
    this.slashDismissed.set(true);
    this.setDraft(item.command);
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
        this.setDraft('');
      }
    } catch {
      this.failed.set(true);
    } finally {
      this.sending.set(false);
    }
  }

  protected onKeydown(event: KeyboardEvent): void {
    this.shiftHeld = event.shiftKey;
    if (event.isComposing || this.composing || event.keyCode === 229) return;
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
        if (this.tryAcceptSlashSuggestion()) {
          event.preventDefault();
          return;
        }
      }
    }
    if (event.key !== 'Enter' || event.shiftKey) return;
    event.preventDefault();
    void this.send();
  }

  protected onKeyup(event: KeyboardEvent): void {
    this.shiftHeld = event.shiftKey;
  }

  protected async send(): Promise<void> {
    const input = this.messageInput()?.nativeElement;
    const wasComposing = this.composing;
    const text = input && wasComposing ? input.value : this.text() || input?.value || '';
    const submitImage = this.imageReady() ? this.sendRaw() : null;
    if ((!text && !submitImage) || this.disabled() || this.sending()) return;
    this.sending.set(true);
    this.failed.set(false);
    this.imageError.set('');
    if (text) this.recordHistory(text);

    // Clear optimistically so tapping Send feels immediate like a desktop terminal or native chat
    // app; if delivery fails, the unsent draft is restored automatically unless the user moved on.
    this.composing = false;
    this.text.set('');
    this.slashDismissed.set(false);
    this.historyCursor = -1;
    if (input) {
      input.value = '';
      this.resizeTextarea(input);
      if (wasComposing && document.activeElement === input) {
        // Reset Android IME's active composing span so the next tap starts fresh.
        input.blur();
        input.focus();
      }
    }

    try {
      if (text) await this.sendText()(text);
      else await submitImage?.(TERMINAL_SUBMIT_KEY);
      this.imageReady.set(false);
    } catch {
      this.failed.set(true);
      const current = input && this.composing ? input.value : this.text();
      if (!current) {
        this.setDraft(text);
      }
    } finally {
      this.sending.set(false);
    }
  }

  private recordHistory(entry: string): void {
    this.history.update((entries) => {
      if (entries[entries.length - 1] === entry) {
        return entries;
      }
      const next = [...entries, entry];
      return next.length > MAX_HISTORY_ENTRIES ? next.slice(next.length - MAX_HISTORY_ENTRIES) : next;
    });
  }

  private tryAcceptSlashSuggestion(): boolean {
    if (!this.slashMenuOpen()) return false;
    const picked = this.slashSuggestions()[this.activeIndex()];
    if (picked && this.text().toLowerCase() !== picked.command.toLowerCase()) {
      this.applyCommand(picked);
      return true;
    }
    return false;
  }

  private setDraft(value: string): void {
    this.composing = false;
    this.text.set(value);
    const input = this.messageInput()?.nativeElement;
    if (input && input.value !== value) {
      input.value = value;
      this.resizeTextarea(input);
    }
  }

  private resizeTextarea(element: HTMLTextAreaElement): void {
    element.style.height = 'auto';
    element.style.height = `${Math.min(Math.max(element.scrollHeight, 44), 110)}px`;
  }
}
