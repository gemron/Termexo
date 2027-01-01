import { afterNextRender, Component, ElementRef, input, output, viewChild } from '@angular/core';
import type { TodoProject, TodoTask } from '../core/models/todo.models';
import { TranslatePipe } from '../core/i18n/translate.pipe';
import { PersonalMemoryEditorComponent } from '../project/personal-memory-editor';
import { IconComponent } from './icon/icon';
import { ModalFocusDirective } from './modal-focus.directive';

@Component({
  selector: 'app-memory-editor-dialog',
  imports: [PersonalMemoryEditorComponent, IconComponent, TranslatePipe, ModalFocusDirective],
  template: `
    <dialog
      #box
      aria-labelledby="personal-title"
      appModal
      (dismissModal)="close()"
      (cancel)="$event.preventDefault(); close()"
      (keydown)="$event.stopPropagation()"
      (mousedown)="$event.stopPropagation()"
    >
      <header>
        <strong id="personal-title">{{ 'project.personal' | t }}</strong>
        <button
          type="button"
          class="btn btn-square btn-ghost btn-sm"
          (click)="close()"
          [attr.aria-label]="'common.close' | t"
        >
          <app-icon name="x" [size]="16" />
        </button>
      </header>
      <app-personal-memory-editor
        [projects]="projects()"
        [initialProject]="initialProject()"
        [lesson]="lesson()"
      />
    </dialog>
  `,
  styles: [
    `
      dialog {
        padding: 0;
        margin: auto;
        width: min(760px, calc(100vw - 20px));
        height: min(560px, calc(100dvh - 24px));
        border-radius: 12px;
        border: 1px solid var(--border-strong);
        color: var(--text);
        background: var(--surface-raised);
        box-shadow: 0 22px 65px #0004;
      }
      dialog[open] {
        display: flex;
        flex-direction: column;
      }
      dialog::backdrop {
        background: #0006;
      }
      header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        font-size: var(--ui-text-13);
        padding: 9px 14px;
        border-bottom: 1px solid var(--border);
      }
      @media (max-width: 640px) {
        button {
          min-height: 44px;
          min-width: 44px;
        }
      }
    `,
  ],
})
export class MemoryEditorDialogComponent {
  readonly projects = input<readonly TodoProject[]>([]);
  readonly initialProject = input<string>();
  readonly lesson = input<TodoTask>();
  readonly closed = output<void>();
  private readonly box = viewChild.required<ElementRef<HTMLDialogElement>>('box');
  private readonly editor = viewChild.required(PersonalMemoryEditorComponent);

  constructor() {
    afterNextRender(() => this.box().nativeElement.showModal());
  }

  protected close(): void {
    if (!this.editor().allowLeave()) return;
    this.box().nativeElement.close();
    this.closed.emit();
  }
}
