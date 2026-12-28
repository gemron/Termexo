import {
  Component,
  computed,
  DestroyRef,
  effect,
  ElementRef,
  inject,
  input,
  output,
  signal,
  viewChild,
} from '@angular/core';

import { TranslatePipe } from '../core/i18n/translate.pipe';
import { primaryPointerIsTouch } from '../core/services/input-device';
import {
  ProjectPreviewService,
  type ProjectDirectory,
  type ProjectEntry,
} from '../core/services/project-preview.service';
import { AnchoredMenuDirective } from '../shared/anchored-menu.directive';
import { IconComponent } from '../shared/icon/icon';
import { fileRow } from '../workspace/project-file-entry';
import {
  previewBreadcrumbs,
  previewFilename,
  previewParentPath,
  relativeFilePath,
} from './preview-navigation';

interface Folder {
  name: string;
  path: string;
}
interface Picker {
  anchor: HTMLButtonElement;
  trail: Folder[];
  folder: Folder;
  ancestors?: boolean;
}

/** Lists siblings without replacing the file, changing its selection or navigating the project tree. */
@Component({
  selector: 'app-preview-path',
  imports: [AnchoredMenuDirective, IconComponent, TranslatePipe],
  templateUrl: './preview-path.html',
  styleUrl: './preview-path.scss',
})
export class PreviewPathComponent {
  readonly path = input.required<string>();
  readonly root = input.required<string>();
  readonly workspaceId = input.required<string>();
  readonly outsideProject = input(false);
  readonly openRequested = output<string>();
  private readonly preview = inject(ProjectPreviewService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly search = viewChild<ElementRef<HTMLInputElement>>('filterInput');
  protected readonly focusSearch = !primaryPointerIsTouch();

  protected readonly name = computed(() => previewFilename(this.path()));
  protected readonly folders = computed(() => {
    const folders = previewBreadcrumbs(
      previewParentPath(this.path()),
      this.root(),
      this.outsideProject(),
    );
    if (!this.outsideProject()) folders[0].name = previewFilename(this.root());
    return folders;
  });
  protected readonly picker = signal<Picker | null>(null);
  protected readonly directory = signal<ProjectDirectory | null>(null);
  protected readonly error = signal('');
  protected readonly filter = signal('');
  protected readonly current = computed(() => {
    if (this.picker()?.ancestors) return '';
    const path = this.picker()?.folder.path;
    return path ? relativeFilePath(this.path(), path).split(/[\\/]/)[0] : '';
  });
  protected readonly entries = computed(() => {
    const directory = this.directory();
    const query = this.filter().trim().toLocaleLowerCase();
    return (
      directory?.entries
        .filter((entry) => entry.name.toLocaleLowerCase().includes(query))
        .map((entry) => fileRow(entry, directory.path)) ?? []
    );
  });

  constructor() {
    effect(() => {
      this.workspaceId();
      this.folders();
      this.picker.set(null);
    });
  }

  protected toggle(anchor: HTMLButtonElement, index?: number): void {
    if (this.picker()?.anchor === anchor) {
      this.picker.set(null);
      return;
    }
    if (index === undefined) {
      // Use the existing keyboard-accessible picker for the compact breadcrumb.
      // The entire trail is already known, so opening it never needs a disk read.
      const folders = this.folders();
      const root = folders[0];
      this.picker.set({ anchor, trail: [root], folder: root, ancestors: true });
      this.filter.set('');
      this.error.set('');
      this.directory.set({
        path: root.path,
        entries: folders.map(folder => ({ ...folder, directory: true })),
        truncated: false,
      });
      return;
    }
    // The project (or filesystem) root lists its own children, never its parent.
    void this.load(anchor, this.folders().slice(0, Math.max(1, index)));
  }

  protected async load(anchor: HTMLButtonElement, trail: Folder[]): Promise<void> {
    const request = { anchor, trail, folder: trail[trail.length - 1] };
    this.picker.set(request);
    this.filter.set('');
    this.error.set('');
    this.directory.set(null);
    if (this.focusSearch) this.search()?.nativeElement.focus({ preventScroll: true });
    try {
      const directory = await this.preview.listPathOptions(this.workspaceId(), request.folder.path);
      if (!this.destroyRef.destroyed && this.picker() === request) this.directory.set(directory);
    } catch (error) {
      if (!this.destroyRef.destroyed && this.picker() === request) {
        this.error.set(error instanceof Error ? error.message : String(error));
      }
    }
  }

  protected select(entry: ProjectEntry, picker: Picker): void {
    if (entry.directory) {
      const trail = picker.ancestors
        ? this.folders().slice(0, this.folders().findIndex(folder => folder.path === entry.path) + 1)
        : [...picker.trail, entry];
      if (trail.length) void this.load(picker.anchor, trail);
      return;
    }
    this.picker.set(null);
    this.openRequested.emit(entry.path);
  }

  protected close(picker: Picker): void {
    this.picker.set(null);
    picker.anchor.focus({ preventScroll: true });
  }

  protected leave(event: FocusEvent, picker: Picker): void {
    const next = event.relatedTarget;
    // A second click first moves focus to the trigger. Let its click dismiss the existing menu.
    if (
      next instanceof Node &&
      next !== picker.anchor &&
      !(event.currentTarget as HTMLElement).contains(next)
    ) {
      this.picker.set(null);
    }
  }

  protected keydown(event: KeyboardEvent, panel: HTMLElement, picker: Picker): void {
    if (event.isComposing || event.altKey || event.ctrlKey || event.metaKey) return;
    const input = this.search()?.nativeElement;
    const typing = event.target === input;
    const items = Array.from(panel.querySelectorAll<HTMLButtonElement>('.path-option'));
    const index = items.indexOf(event.target as HTMLButtonElement);
    if (event.key === 'Escape') this.close(picker);
    else if (event.key === 'ArrowDown') (items[index + 1] ?? items[0])?.focus();
    else if (event.key === 'ArrowUp')
      (index === 0 ? input : (items[index - 1] ?? items.at(-1)))?.focus();
    else if (event.key === 'Enter' && typing && items.length) items[0].click();
    else if (event.key === 'Home' && !typing) items[0]?.focus();
    else if (event.key === 'End' && !typing) items.at(-1)?.focus();
    else if (event.key === 'ArrowRight' && !typing && this.entries()[index]?.directory)
      items[index].click();
    else if (
      picker.trail.length > 1 &&
      ((!typing && event.key === 'ArrowLeft') || (event.key === 'Backspace' && !this.filter()))
    ) {
      void this.load(picker.anchor, picker.trail.slice(0, -1));
    } else return;
    event.preventDefault();
    event.stopPropagation();
  }
}
