import {
  AfterViewInit,
  Component,
  computed,
  ElementRef,
  input,
  OnDestroy,
  signal,
  viewChild,
} from '@angular/core';
import { TranslatePipe } from '../core/i18n/translate.pipe';
import { IconComponent } from '../shared/icon/icon';
import './terminal-remote.i18n';
import type { ImagePreview, TerminalPastedImages } from './terminal-pasted-images';

@Component({
  selector: 'app-terminal-image-hover',
  imports: [TranslatePipe],
  template: `
    <div
      #peek
      popover="manual"
      class="image-peek"
      aria-hidden="true"
      [style.left.px]="left()"
      [style.top.px]="top()"
    >
      @if (preview().group; as images) {
        <div class="image-group" [class.pair]="images.length === 2">
          @for (image of images.slice(0, 4); track image) {
            <img [src]="image.src" alt="" />
          }
          @if (images.length > 4) {
            <span>+{{ images.length - 4 }}</span>
          }
        </div>
      } @else {
        <img [src]="preview().image.src" [alt]="'terminal.pastedImages' | t" />
      }
    </div>
  `,
  styleUrl: './terminal-image-viewer.scss',
})
export class TerminalImageHover implements AfterViewInit {
  readonly preview = input.required<ImagePreview>();
  private readonly peek = viewChild.required<ElementRef<HTMLElement>>('peek');
  protected readonly left = computed(() =>
    Math.max(8, Math.min(this.preview().x + 14, window.innerWidth - 340)),
  );
  protected readonly top = computed(() => {
    const y = this.preview().y;
    return y + 244 < window.innerHeight ? y + 16 : Math.max(8, y - 244);
  });

  ngAfterViewInit(): void {
    // Escape the clipping and stacking contexts of split panes without taking focus.
    this.peek().nativeElement.showPopover?.();
  }
}

@Component({
  selector: 'app-terminal-image-viewer',
  imports: [IconComponent, TranslatePipe],
  templateUrl: './terminal-image-viewer.html',
  styleUrl: './terminal-image-viewer.scss',
})
export class TerminalImageViewer implements AfterViewInit, OnDestroy {
  readonly gallery = input.required<TerminalPastedImages>();
  private readonly dialog = viewChild.required<ElementRef<HTMLDialogElement>>('dialog');
  private readonly previousFocus = document.activeElement;
  protected readonly index = computed(() =>
    this.gallery().viewerItems().indexOf(this.gallery().selected()!),
  );
  protected readonly actualSize = signal(false);
  protected readonly failed = signal(false);
  protected readonly dimensions = signal('');

  ngAfterViewInit(): void {
    this.dialog().nativeElement.showModal();
  }

  ngOnDestroy(): void {
    this.dialog().nativeElement.close();
    // Angular can detach the dialog before close(), preventing native focus restoration.
    const previous = this.previousFocus;
    queueMicrotask(() => {
      if (
        document.activeElement === document.body &&
        previous instanceof HTMLElement &&
        previous.isConnected
      ) {
        previous.focus({ preventScroll: true });
      }
    });
  }

  protected step(offset: number): void {
    const image = this.gallery().viewerItems()[this.index() + offset];
    if (!image) return;
    this.actualSize.set(false);
    this.failed.set(false);
    this.dimensions.set('');
    this.gallery().selected.set(image);
  }

  protected key(event: KeyboardEvent): void {
    event.stopPropagation();
    if (event.isComposing || event.altKey || event.ctrlKey || event.metaKey) return;
    if (event.key === 'Escape') this.gallery().dismiss();
    else if (event.key === 'ArrowLeft') this.step(-1);
    else if (event.key === 'ArrowRight') this.step(1);
    else return;
    event.preventDefault();
  }
}
