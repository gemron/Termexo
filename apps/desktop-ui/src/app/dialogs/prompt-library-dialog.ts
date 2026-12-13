import { DatePipe, NgTemplateOutlet } from '@angular/common';
import { afterNextRender, Component, computed, ElementRef, inject, Injector, input, linkedSignal, output, signal } from '@angular/core';

import '../core/i18n/prompt-library.i18n';
import { I18nService } from '../core/i18n/i18n.service';
import { TranslatePipe } from '../core/i18n/translate.pipe';
import { MAX_PROMPT_BYTES, promptAssetMatches, redactSensitiveContent, type PromptAsset } from '../core/models/prompt-assets';
import { AGENT_LABELS } from '../core/models/workspace.models';
import { IconComponent } from '../shared/icon/icon';
import { ModalFocusDirective } from '../shared/modal-focus.directive';

type AssetFilter = 'all' | 'draft' | 'history' | 'favorite' | 'pinned';
type Destination = 'list' | 'close';
const PAGE_SIZE = 40;
type Confirmation =
  | { kind: 'discard'; destination: Destination }
  | { kind: 'replace'; content: string; targetName: string }
  | { kind: 'delete'; asset: PromptAsset };

@Component({
  selector: 'app-prompt-library-dialog',
  imports: [DatePipe, IconComponent, ModalFocusDirective, NgTemplateOutlet, TranslatePipe],
  templateUrl: './prompt-library-dialog.html',
  styleUrls: ['./dialog.scss', './prompt-library-dialog.scss'],
})
export class PromptLibraryDialogComponent {
  readonly assets = input.required<PromptAsset[]>();
  readonly canUse = input(false);
  readonly canSave = input(false);
  readonly hasDraft = input(false);
  readonly targetName = input('');
  readonly fillPrompt = input.required<(content: string) => Promise<void>>();
  readonly saveFavorite = input.required<(content: string) => Promise<string>>();
  readonly favoriteToggled = output<PromptAsset>();
  readonly pinToggled = output<PromptAsset>();
  readonly deleted = output<PromptAsset>();
  readonly cancelled = output<void>();

  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  private readonly injector = inject(Injector);
  private readonly i18n = inject(I18nService);
  private readonly encoder = new TextEncoder();
  private confirmTrigger: HTMLElement | null = null;

  protected readonly labels = AGENT_LABELS;
  protected readonly examples = ['review', 'debug', 'tests'] as const;
  protected readonly filters: AssetFilter[] = ['all', 'draft', 'history', 'favorite', 'pinned'];
  protected readonly query = signal('');
  protected readonly filter = signal<AssetFilter>('all');
  protected readonly filtering = computed(() => !!this.query().trim() || this.filter() !== 'all');
  protected readonly filteredAssets = computed(() => {
    const filter = this.filter();
    return this.assets().filter((asset) =>
      (filter === 'all' || (asset.kind === filter && asset.agentType !== 'manual') ||
        (filter === 'favorite' && asset.favorite) || (filter === 'pinned' && asset.pinned)) &&
      promptAssetMatches(asset, this.query()),
    );
  });
  // Keep searching the entire library, but only build button groups for the current page.
  private readonly limit = linkedSignal({
    source: () => [this.query(), this.filter()],
    computation: () => PAGE_SIZE,
  });
  protected readonly visibleAssets = computed(() => this.filteredAssets().slice(0, this.limit()));
  protected readonly remaining = computed(() => this.filteredAssets().length - this.visibleAssets().length);

  protected showMore(): void {
    const firstNew = this.filteredAssets()[this.limit()];
    this.limit.update(count => count + PAGE_SIZE);
    if (firstNew) afterNextRender(() => this.focusRow(firstNew.id), { injector: this.injector });
  }

  protected navigate(event: KeyboardEvent, index = -1): void {
    if (event.defaultPrevented || event.isComposing || event.keyCode === 229 ||
        event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
    if (index === -1 && event.key === 'Escape' && this.query()) {
      event.preventDefault();
      event.stopPropagation();
      this.query.set('');
      return;
    }
    const assets = this.filteredAssets();
    if (!assets.length) return;
    if (index === -1 && event.key === 'Enter') {
      event.preventDefault();
      if (!event.repeat) this.openEditor(assets[0]);
      return;
    }
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    event.preventDefault();
    const next = index + (event.key === 'ArrowDown' ? 1 : -1);
    if (next >= this.limit() && this.remaining()) this.showMore();
    else if (next < assets.length) this.focusRow(assets[next]?.id);
  }

  protected editorKey(event: KeyboardEvent): void {
    if (event.key !== 'Enter' || !event.ctrlKey || event.altKey || event.shiftKey ||
        event.metaKey || event.isComposing || event.keyCode === 229) return;
    event.preventDefault();
    if (!event.repeat) this.requestFill(this.content());
  }

  protected readonly editor = signal<{ initial: string; source?: PromptAsset } | null>(null);
  protected readonly content = signal('');
  protected readonly tooLong = computed(() => this.encoder.encode(this.content()).length > MAX_PROMPT_BYTES);
  protected readonly hasCredentials = computed(() =>
    this.canSave() && !this.tooLong() && redactSensitiveContent(this.content()).redactions > 0,
  );
  protected readonly confirmation = signal<Confirmation | null>(null);
  protected readonly busy = signal<'save' | 'fill' | null>(null);
  protected readonly error = signal('');
  protected readonly savedId = signal('');
  protected readonly saved = computed(() => {
    const id = this.savedId();
    return !!id && this.filter() === 'favorite' && !this.query() &&
      this.filteredAssets().some(asset => asset.id === id);
  });

  protected openEditor(source?: PromptAsset, initialText = ''): void {
    this.error.set('');
    this.savedId.set('');
    this.content.set(source?.content ?? initialText);
    this.editor.set({ initial: source?.content ?? '', source });
    this.focusAfterRender('textarea');
  }

  protected useExample(example: (typeof this.examples)[number]): void {
    this.openEditor(undefined, this.i18n.t('promptLibrary.' + example + 'Text'));
  }

  protected updateContent(value: string): void {
    this.content.set(value);
    this.error.set('');
  }

  protected reset(): void {
    this.query.set('');
    this.filter.set('all');
    this.focusAfterRender('input[type="search"]');
  }

  protected escape(): void {
    if (this.confirmation()) this.cancelConfirmation();
    else this.requestLeave(this.editor() ? 'list' : 'close');
  }

  protected requestLeave(destination: Destination): void {
    if (this.busy() || this.confirmation()) return;
    const editor = this.editor();
    if (editor && editor.initial !== this.content()) {
      this.ask({ kind: 'discard', destination });
      return;
    }
    this.leave(destination);
  }

  private leave(destination: Destination): void {
    if (destination === 'close') {
      this.cancelled.emit();
      return;
    }
    const sourceId = this.editor()?.source?.id;
    this.editor.set(null);
    this.content.set('');
    this.error.set('');
    afterNextRender(() => this.focusRow(sourceId), { injector: this.injector });
  }

  protected ask(confirmation: Confirmation): void {
    this.error.set('');
    this.confirmTrigger = this.host.ownerDocument.activeElement as HTMLElement | null;
    this.confirmation.set(confirmation);
    this.focusAfterRender('.confirm-cancel');
  }

  protected cancelConfirmation(): void {
    this.confirmation.set(null);
    const trigger = this.confirmTrigger;
    this.confirmTrigger = null;
    afterNextRender(() => {
      if (trigger?.isConnected) trigger.focus();
    }, { injector: this.injector });
  }

  protected confirm(): void {
    const decision = this.confirmation();
    if (!decision || this.busy()) return;
    this.confirmation.set(null);
    this.confirmTrigger = null;
    if (decision.kind === 'discard') this.leave(decision.destination);
    if (decision.kind === 'delete') {
      this.deleted.emit(decision.asset);
      this.focusAfterRender('input[type="search"]');
    }
    if (decision.kind === 'replace') {
      if (decision.targetName !== this.targetName()) this.requestFill(decision.content);
      else void this.perform('fill', decision.content);
    }
  }

  protected requestFill(content: string): void {
    if (this.busy() || this.confirmation() || !this.canUse() || !content.trim()) return;
    if (this.hasDraft()) {
      this.ask({ kind: 'replace', content, targetName: this.targetName() });
    } else {
      void this.perform('fill', content);
    }
  }

  protected async perform(action: 'save' | 'fill', value: string): Promise<void> {
    if (this.busy() || !value.trim() || this.confirmation()) return;
    this.error.set('');
    if ((action === 'save' && !this.canSave()) || (action === 'fill' && !this.canUse())) {
      this.error.set(this.i18n.t(action === 'save' ? 'promptLibrary.saveUnavailable' : 'promptLibrary.unavailable'));
      return;
    }
    if (this.encoder.encode(value).length > MAX_PROMPT_BYTES) {
      this.error.set(this.i18n.t('promptLibrary.tooLong'));
      return;
    }
    this.busy.set(action);
    try {
      if (action === 'fill') {
        await this.fillPrompt()(value);
      } else {
        const id = await this.saveFavorite()(value);
        this.filter.set('favorite');
        this.query.set('');
        this.editor.set(null);
        this.content.set('');
        this.savedId.set(id);
        afterNextRender(() => {
          const index = this.filteredAssets().findIndex(asset => asset.id === id);
          if (index >= this.limit()) {
            this.limit.set(index + 1);
            afterNextRender(() => this.focusRow(id), { injector: this.injector });
          } else {
            this.focusRow(id);
          }
        }, { injector: this.injector });
      }
    } catch (error) {
      this.error.set(error instanceof Error && error.message ? error.message : this.i18n.t('promptLibrary.error'));
    } finally {
      this.busy.set(null);
    }
  }

  private focusRow(id?: string): void {
    const row = id && Array.from(this.host.querySelectorAll<HTMLButtonElement>('.asset-content'))
      .find((button) => button.dataset['id'] === id);
    (row || this.host.querySelector<HTMLElement>('input[type="search"]'))?.focus();
  }

  private focusAfterRender(selector: string): void {
    afterNextRender(() => this.host.querySelector<HTMLElement>(selector)?.focus(), { injector: this.injector });
  }
}
