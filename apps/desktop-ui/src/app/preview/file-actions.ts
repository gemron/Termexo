import { Component, computed, input, output } from '@angular/core';
import { TranslatePipe } from '../core/i18n/translate.pipe';
import { AnchoredMenuDirective } from '../shared/anchored-menu.directive';
import { IconComponent } from '../shared/icon/icon';
import {
  agentReference,
  type FileInsertion,
  type FileReference,
  type ReferenceTarget,
} from './file-reference';
import { relativeFilePath } from './preview-navigation';

export interface FileMenu {
  anchor: HTMLElement;
  point?: { x: number; y: number };
  file: FileReference;
  target: ReferenceTarget | null;
  selection?: string;
}

export function fileMenu(
  event: MouseEvent,
  file: FileReference,
  target: ReferenceTarget | null,
): FileMenu {
  event.preventDefault();
  event.stopPropagation();
  const point =
    event.type === 'contextmenu' && (event.clientX || event.clientY)
      ? { x: event.clientX, y: event.clientY }
      : undefined;
  return { anchor: event.currentTarget as HTMLElement, point, file, target };
}

@Component({
  selector: 'app-file-actions',
  imports: [AnchoredMenuDirective, IconComponent, TranslatePipe],
  template: `
    @let menu = context();
    @let agent = menu.target;
    <div
      class="file-actions"
      role="menu"
      [attr.aria-label]="'files.actions' | t"
      [appAnchoredMenu]="menu.anchor"
      [appAnchoredMenuPoint]="menu.point"
      [appAnchoredMenuAlign]="menu.point ? 'start' : 'end'"
      (keydown.escape)="$event.stopPropagation(); close()"
      (dismissed)="dismissed.emit()"
    >
      <div class="path" dir="rtl" [title]="reference() || menu.file.path">
        <bdi>{{ reference() || relative() }}</bdi>
      </div>
      @if (canReveal()) {
        <button type="button" role="menuitem" class="reveal"
          (click)="revealRequested.emit()">
          <app-icon name="locate" [size]="15" />{{ 'files.reveal' | t }}
        </button>
      }
      <button
        type="button"
        role="menuitem"
        class="insert"
        [disabled]="!agent || !reference()"
        [title]="agent ? ('files.insertHint' | t: { name: agent.name }) : ('files.noAgent' | t)"
        (click)="insert()"
      >
        <app-icon name="terminal" [size]="15" />
        <span
          >{{ 'files.reference' | t
          }}<small>{{ agent?.name || ('files.noAgent' | t) }}</small></span
        >
      </button>
      <hr />
      @if (menu.selection) {
        <button type="button" role="menuitem" (click)="copy(menu.selection)">
          <app-icon name="file-code" [size]="14" />{{ 'files.copySelection' | t }}
        </button>
      }
      <button type="button" role="menuitem" (click)="copy(relative())">
        <app-icon name="folder-tree" [size]="14" />{{ 'files.relative' | t }}
      </button>
      <button type="button" role="menuitem" (click)="copy(menu.file.path)">
        <app-icon name="copy" [size]="14" />{{ 'files.absolute' | t }}
      </button>
      @if (reference(); as value) {
        <button type="button" role="menuitem" (click)="copy(value)">
          <app-icon name="link" [size]="14" />{{ 'files.copyReference' | t }}
        </button>
      }
    </div>
  `,
  styles: `
    :host {
      display: contents;
    }
    .file-actions {
      position: fixed;
      z-index: var(--z-popover);
      inset: auto;
      display: grid;
      width: 244px;
      padding: 5px;
      margin: 0;
      gap: 2px;
      overflow: auto;
      font-size: var(--ui-text-12);
      color: var(--text);
      background: var(--surface-raised);
      border: 1px solid var(--border-strong);
      border-radius: var(--radius-box);
      box-shadow: 0 12px 32px rgb(0 0 0 / 32%);
    }
    .path,
    small,
    span {
      min-width: 0;
      display: block;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    small,
    .path {
      color: var(--text-muted);
      font-size: var(--ui-text-11);
    }
    .path {
      text-align: left;
      padding: 5px 8px;
      font-family: var(--mono);
    }
    button {
      display: flex;
      gap: 9px;
      padding: 6px 9px;
      min-height: 32px;
      align-items: center;
      text-align: start;
      border-radius: 6px;
      color: inherit;
      font: inherit;
    }
    .insert {
      color: var(--accent);
    }
    .insert:disabled {
      color: var(--text-muted);
    }
    button:hover:not(:disabled),
    button:focus-visible {
      background: color-mix(in srgb, var(--accent) 13%, transparent);
      outline: none;
    }
    hr {
      border: 0;
      border-top: 1px solid var(--border);
      margin: 2px 6px;
    }
    @media (pointer: coarse), (max-width: 640px) {
      button {
        min-height: 40px;
      }
    }
  `,
})
export class FileActionsComponent {
  readonly context = input.required<FileMenu>();
  readonly root = input.required<string>();
  readonly canReveal = input(false);
  readonly revealRequested = output<void>();
  readonly dismissed = output<void>();
  readonly copyRequested = output<string>();
  readonly insertRequested = output<FileInsertion>();
  protected readonly relative = computed(() =>
    relativeFilePath(this.context().file.path, this.root()),
  );
  protected readonly reference = computed(() =>
    agentReference(this.context().file, this.context().target?.workingDirectory || this.root()),
  );

  protected close(): void {
    this.context().anchor.focus({ preventScroll: true });
    this.dismissed.emit();
  }

  protected copy(value: string): void {
    this.copyRequested.emit(value);
    this.close();
  }

  protected insert(): void {
    const { target, file } = this.context();
    if (target && this.reference()) {
      this.dismissed.emit();
      this.insertRequested.emit({ target, file });
    }
  }
}
