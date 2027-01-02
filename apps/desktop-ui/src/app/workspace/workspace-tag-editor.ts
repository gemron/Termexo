import {
  Component,
  computed,
  ElementRef,
  input,
  linkedSignal,
  signal,
  viewChild,
} from '@angular/core';
import '../core/i18n/workspace-organization.i18n';
import { TranslatePipe } from '../core/i18n/translate.pipe';
import { IconComponent } from '../shared/icon/icon';

const delimiters = /[,，、;；\r\n]+/u;

@Component({
  selector: 'app-workspace-tag-editor',
  imports: [IconComponent, TranslatePipe],
  template: `
    <div class="tag-box">
      @for (tag of chosen(); track tag) {
        <button
          type="button"
          class="chip"
          [attr.aria-label]="'organization.removeTag' | t: { tag }"
          [title]="tag"
          (click)="remove(tag)"
        >
          <span>{{ tag }}</span
          ><app-icon name="x" [size]="11" />
        </button>
      }
      <input
        #field
        type="text"
        autocomplete="off"
        [attr.aria-label]="'workspace.tags' | t"
        [value]="draft()"
        [placeholder]="'organization.addTag' | t"
        (input)="onInput(field, $event)"
        (compositionend)="onInput(field)"
        (paste)="paste($event)"
        (keydown)="keyDown($event)"
      />
      @if (draft().trim()) {
        <button
          type="button"
          class="add"
          [title]="'organization.addTag' | t"
          [attr.aria-label]="'organization.addTag' | t"
          (click)="add(draft())"
        >
          <app-icon name="plus" [size]="13" />
        </button>
      }
    </div>
    @if (suggestions().length) {
      <div class="suggestions">
        @for (tag of suggestions(); track tag) {
          <button type="button" class="chip" [title]="tag" (click)="add(tag)">
            <app-icon name="plus" [size]="10" /><span>{{ tag }}</span>
          </button>
        }
      </div>
    }
  `,
  styleUrl: './workspace-tag-editor.scss',
})
export class WorkspaceTagEditorComponent {
  readonly tags = input.required<string[]>();
  readonly available = input<string[]>([]);
  private readonly field = viewChild.required<ElementRef<HTMLInputElement>>('field');
  protected readonly chosen = linkedSignal(() => this.tags());
  protected readonly draft = signal('');
  protected readonly suggestions = computed(() => {
    const query = this.draft().trim().toLocaleLowerCase();
    return this.available()
      .filter((tag) => !this.chosen().includes(tag) && tag.toLocaleLowerCase().includes(query))
      .slice(0, 8);
  });

  focus(): void {
    this.field().nativeElement.focus();
  }

  value(): string[] {
    return [...new Set([...this.chosen(), ...this.tokens(this.draft())])];
  }

  private tokens(text: string): string[] {
    return text
      .split(delimiters)
      .map((tag) => tag.trim())
      .filter(Boolean);
  }

  protected add(text: string): void {
    this.chosen.update((tags) => [...new Set([...tags, ...this.tokens(text)])]);
    this.draft.set('');
    this.focus();
  }

  protected remove(tag: string): void {
    this.chosen.update((tags) => tags.filter((t) => t !== tag));
    this.focus();
  }

  protected onInput(field: HTMLInputElement, event?: Event): void {
    if ((event as InputEvent | undefined)?.isComposing) return;
    if (delimiters.test(field.value)) {
      this.add(field.value);
      field.value = '';
    } else this.draft.set(field.value);
  }

  protected paste(event: ClipboardEvent): void {
    const text = event.clipboardData?.getData('text/plain');
    if (!text || !delimiters.test(text)) return;
    event.preventDefault();
    const field = this.field().nativeElement;
    field.setRangeText(
      text.replace(/[\r\n]+/g, ','),
      field.selectionStart ?? 0,
      field.selectionEnd ?? 0,
    );
    this.onInput(field);
  }

  protected keyDown(event: KeyboardEvent): void {
    if (event.isComposing || event.keyCode === 229) return;
    if (event.key === 'Enter') {
      event.preventDefault();
      event.stopPropagation();
      this.add(this.draft());
    } else if (event.key === 'Backspace' && !this.draft() && this.chosen().length) {
      this.chosen.update((tags) => tags.slice(0, -1));
    }
  }
}
