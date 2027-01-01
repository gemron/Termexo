import {
  Component,
  computed,
  ElementRef,
  afterNextRender,
  inject,
  input,
  output,
  viewChild,
} from '@angular/core';

import { RemoteConnectionService } from '../core/services/remote-connection.service';
import { TodoService } from '../core/services/todo.service';
import { normalizedActionDirectory } from '../core/models/common-action';
import { MemoryAttachPickerComponent } from '../shared/memory-attach-picker';
import { isTauriRuntime } from '../core/services/tauri-runtime';
import { TranslatePipe } from '../core/i18n/translate.pipe';
import { AgentInstallation } from '../core/models/agent.models';
import { ModalFocusDirective } from '../shared/modal-focus.directive';
import { IconComponent } from '../shared/icon/icon';

/**
 * The frame shared by every "new agent session" dialog.
 *
 * Claude, Codex and OpenCode differ only in the fields they collect, but each one used to carry its
 * own copy of the header, installation banner and footer. The copies drifted, so the three windows
 * looked and behaved differently. Owning the frame here keeps them identical and leaves each dialog
 * with nothing but its own form.
 */
@Component({
  selector: 'app-launch-dialog-shell',
  imports: [ModalFocusDirective, IconComponent, TranslatePipe, MemoryAttachPickerComponent],
  template: `
    <div class="backdrop modal modal-open" (mousedown)="dismiss()">
      <section
        #dialog
        class="agent-dialog compact modal-box"
        appModal
        (dismissModal)="dismiss()"
        role="dialog"
        aria-modal="true"
        aria-labelledby="launch-dialog-title"
        (mousedown)="$event.stopPropagation()"
        (keydown)="handleKeydown($event)"
      >
        <header>
          <div class="dialog-title">
            <span class="title-icon"><app-icon [name]="icon()" [size]="17" /></span>
            <div>
              <h2 id="launch-dialog-title">{{ heading() }}</h2>
            </div>
          </div>
          <button
            type="button"
            class="btn btn-square btn-ghost btn-sm"
            [title]="'common.close' | t"
            [attr.aria-label]="'common.close' | t"
            [disabled]="launching()"
            (click)="dismiss()"
          >
            <app-icon name="x" [size]="15" />
          </button>
        </header>

        <div class="launch-body">
          <div class="installation-line" [class.unavailable]="!installation()?.healthy">
            <i></i>
            <span
              [attr.id]="blockedByInstallation() ? 'launch-blocked-reason' : null"
              [attr.role]="blockedByInstallation() ? 'status' : null"
              >{{ installation()?.diagnostic ?? detecting() }}</span
            >
            @if (offersInstall()) {
              <button type="button" class="install-link" (click)="installRequested.emit()">
                {{ 'launch.install' | t }}
              </button>
            }
            <code>{{ installation()?.version ?? '' }}</code>
          </div>

          <label class="launch-directory">
            <span class="launch-directory-label">{{ 'launch.workingDirectory' | t }}</span>
            <span class="launch-directory-row">
              <input
                type="text"
                class="launch-directory-input"
                [value]="workingDirectory()"
                [disabled]="launching()"
                [readonly]="directoryLocked()"
                [title]="'launch.workingDirectoryHint' | t"
                [attr.aria-label]="'launch.workingDirectory' | t"
                (blur)="commitWorkingDirectory(directoryInput)"
                #directoryInput
              />
              <button
                type="button"
                class="secondary btn btn-sm"
                [disabled]="launching() || directoryLocked()"
                (click)="directoryChangeRequested.emit()"
                [title]="'launch.changeDirectory' | t"
              >
                <app-icon name="folder" [size]="12" />
                {{ 'launch.changeDirectory' | t }}
              </button>
            </span>
          </label>
          @if (!resuming()) {
            <app-memory-attach-picker
              class="launch-memory"
              [projectId]="projectId()"
              [workspaceId]="workspaceId()"
              [agent]="installation()?.agentType"
              [disabled]="launching()"
            />
          }
          <ng-content />
        </div>

        @if (!canLaunch() && blockedReason() && !blockedByInstallation()) {
          <p class="launch-blocked-reason" id="launch-blocked-reason" role="status">
            {{ blockedReason() }}
          </p>
        }

        <footer>
          <button
            type="button"
            class="secondary btn btn-ghost btn-sm"
            [disabled]="launching()"
            (click)="dismiss()"
          >
            {{ 'common.cancel' | t }}
          </button>
          <button
            type="button"
            class="primary btn btn-primary btn-sm"
            [disabled]="!canLaunch() || launching() || unavailable()"
            [attr.title]="blockedReason() || null"
            [attr.aria-describedby]="
              !canLaunch() && blockedReason() ? 'launch-blocked-reason' : null
            "
            (click)="submit()"
          >
            @if (launching()) {
              <app-icon class="spinning" name="refresh" [size]="13" />{{ 'launch.starting' | t }}
            } @else {
              <app-icon name="play" [size]="13" />{{ 'launch.start' | t }}
            }
          </button>
        </footer>
      </section>
    </div>
  `,
  styleUrls: ['./agent-dialog.scss', './launch-dialog.scss'],
})
export class LaunchDialogShellComponent {
  readonly icon = input.required<string>();
  readonly heading = input.required<string>();
  /** Stands in for the installation banner until detection reports back. */
  readonly detecting = input.required<string>();
  readonly installation = input<AgentInstallation | null>(null);
  readonly workingDirectory = input('');
  readonly directoryLocked = input(false);
  readonly canLaunch = input(false);
  readonly launching = input(false);
  /** Visible next to the action as well as on its tooltip, including for touch and keyboard users. */
  readonly blockedReason = input('');
  /** Use the installation banner itself as the accessible reason when the text is identical. */
  protected readonly blockedByInstallation = computed(
    () =>
      !this.canLaunch() &&
      !!this.blockedReason() &&
      this.blockedReason() === (this.installation()?.diagnostic ?? this.detecting()),
  );
  readonly launched = output<string | undefined>();
  readonly resuming = input(false);
  readonly workspaceId = input<string>();
  private readonly todos = inject(TodoService);
  private readonly connection = inject(RemoteConnectionService);
  protected readonly unavailable = computed(
    () => this.connection.disconnected?.() || this.connection.readOnly?.(),
  );
  private readonly memory = viewChild(MemoryAttachPickerComponent);
  protected readonly projectId = computed(() => {
    const workspaceId = this.workspaceId();
    const directory = this.workingDirectory();
    if (!workspaceId || !directory) return undefined;
    const candidates = this.todos
      .projectsFor(workspaceId)
      .filter(
        (project) =>
          normalizedActionDirectory(project.path) === normalizedActionDirectory(directory),
      );
    return candidates.length === 1 ? candidates[0].id : undefined;
  });
  readonly cancelled = output<void>();
  /** Asks the workbench for the installer, which is the only way out of a missing CLI. */
  readonly installRequested = output<void>();
  readonly directoryChangeRequested = output<void>();
  /** A directory edit takes effect on Enter or focus leaving the field. */
  readonly directoryEdited = output<string>();
  private readonly directoryInput = viewChild<ElementRef<HTMLInputElement>>('directoryInput');

  protected commitWorkingDirectory(field: HTMLInputElement): void {
    if (this.directoryLocked() || this.launching()) return;
    const trimmed = field.value.trim();
    field.value = trimmed || this.workingDirectory();
    if (trimmed && trimmed !== this.workingDirectory()) {
      // Reconfirm even when neither directory belongs to a named project.
      this.memory()?.attachment.set(null);
      this.directoryEdited.emit(trimmed);
    }
  }

  /**
   * Whether to offer the installer, which is only once detection has actually answered.
   *
   * Offering it while detection is still running would put the button under a banner that is
   * about to say the CLI is there.
   */
  protected readonly offersInstall = computed(() => {
    const installation = this.installation();
    return isTauriRuntime() && installation !== null && !installation.healthy;
  });

  private readonly dialog = viewChild.required<ElementRef<HTMLElement>>('dialog');

  constructor() {
    // `autofocus` only applies while the document is being parsed, so a dialog created later never
    // receives it. The session-name fields mark themselves with `autofocus`, so the focus
    // directive (`appModal`) picks them up; we just need to ensure the section itself can be
    // focused as a fallback.
    afterNextRender(() => {
      this.dialog()
        .nativeElement.querySelector<HTMLElement>('.session-name-field input')
        ?.focus({ preventScroll: true });
    });
  }

  protected handleKeydown(event: KeyboardEvent): void {
    // An IME owns both Enter and Escape while a candidate list is open.
    if (event.isComposing || event.keyCode === 229) {
      event.stopPropagation();
      return;
    }
    if (event.key === 'Escape') {
      // The workbench listens for Escape on the window; an open dialog owns the key instead.
      event.stopPropagation();
      this.dismiss();
      return;
    }
    if (event.key !== 'Enter') return;
    const target = event.target;
    const directory = this.directoryInput()?.nativeElement;
    if (directory && target === directory) {
      event.preventDefault();
      event.stopPropagation();
      this.commitWorkingDirectory(directory);
      return;
    }
    if (
      target instanceof HTMLElement &&
      target.closest('button, textarea, select, input[type="checkbox"], app-memory-attach-picker')
    ) {
      return;
    }
    event.preventDefault();
    this.submit();
  }

  protected submit(): void {
    if (!this.canLaunch() || this.launching() || this.unavailable()) {
      return;
    }
    const directory = this.directoryInput()?.nativeElement;
    if (directory && directory.value.trim() !== this.workingDirectory()) {
      this.commitWorkingDirectory(directory);
      return;
    }
    const attachment = this.memory()?.current();
    this.launched.emit(
      !this.resuming() && attachment?.projectId === this.projectId() ? attachment?.text : undefined,
    );
  }

  /** Dismissal is refused mid-launch so the window stays until the result is known. */
  protected dismiss(): void {
    if (this.launching()) {
      return;
    }
    this.cancelled.emit();
  }
}
