import { signal } from '@angular/core';
import type { ILink, IMarker, Terminal } from '@xterm/xterm';
import type { TerminalLineText } from './terminal-links';

const LABEL = /\[(?:pasted\s+)?(?:image|图片)(?:\s*#?\s*\d+)?(?:\s*:\s*[^\]\r\n]{1,96})?\]/gi;
const FILE = /\bimage-[\w-]+\.(?:png|jpe?g|webp|gif)\b/gi;
const MAX_COUNT = 16;
const MAX_ENCODED_CHARS = 32 * 1024 * 1024;

interface Location {
  text: string;
  row: number;
  occurrence: number;
  alternate: boolean;
  marker?: IMarker;
}

export interface PastedImage {
  name: string;
  src: string;
  location?: Location;
}

interface Pending {
  image: PastedImage;
  before: Map<string, number>;
}

function sameLocation(a: Location | undefined, b: Location): boolean {
  return (
    !!a &&
    a.text === b.text &&
    a.alternate === b.alternate &&
    (a.marker?.line ?? a.row) === b.row &&
    a.occurrence === b.occurrence
  );
}

/** One viewer, one PTY launch. No disk lookups, transcript storage or clipboard re-reads. */
export class TerminalPastedImages {
  readonly items = signal<PastedImage[]>([]);
  readonly selected = signal<PastedImage | null>(null);
  readonly hover = signal<{ image: PastedImage; x: number; y: number } | null>(null);
  private drafts: Pending[] = [];
  private submitted = false;
  private watchUntil = 0;

  constructor(private readonly terminal: Terminal) {}

  /** An agent can start numbering at 1 again in the very next message. */
  beforePaste(): Map<string, number> {
    const labels = this.labels();
    const { baseY, type } = this.terminal.buffer.active;
    // Some TUIs erase the composer in place after submit or backspace. An xterm
    // marker follows its row, not the text, so it can outlive the attachment.
    // Retire only vanished labels on this screen. Keep scrollback and the gallery.
    for (const image of this.items()) {
      const location = image.location;
      if (!location || location.alternate !== (type === 'alternate')) continue;
      const row = location.marker?.line ?? location.row;
      if (row >= 0 && row < baseY) continue;
      if (labels.some((label) => sameLocation(location, label))) continue;
      location.marker?.dispose();
      delete image.location;
      this.drafts = this.drafts.filter((draft) => draft.image !== image);
      if (this.hover()?.image === image) this.hover.set(null);
    }
    const counts = new Map<string, number>();
    for (const { text } of labels) counts.set(text, (counts.get(text) ?? 0) + 1);
    return counts;
  }

  remember(name: string | null, base64: string, before: Map<string, number>): void {
    const ext = name?.split('.').pop()?.toLowerCase();
    const mime = ext === 'jpg' ? 'jpeg' : ext;
    const type = mime && ['png', 'jpeg', 'gif', 'webp'].includes(mime) ? mime : 'png';
    const image: PastedImage = {
      name: name ?? '',
      src: 'data:image/' + type + ';base64,' + base64,
    };
    const items = [...this.items(), image];
    let size = items.reduce((total, item) => total + item.src.length, 0);
    while (items.length > 1 && (items.length > MAX_COUNT || size > MAX_ENCODED_CHARS)) {
      const oldest = items.shift()!;
      oldest.location?.marker?.dispose();
      size -= oldest.src.length;
      if (this.selected() === oldest || this.hover()?.image === oldest) this.dismiss();
    }
    this.items.set(items);
    this.drafts = this.submitted ? [] : this.drafts.filter((d) => items.includes(d.image));
    this.drafts.push({ image, before });
    this.submitted = false;
    this.watchUntil = Date.now() + 5000;
    this.bindLabels();
  }

  submit(): void {
    if (!this.drafts.length || this.submitted) return;
    // A TUI may move the composer into scrollback when Enter is pressed.
    this.bindLabels(true);
    this.submitted = true;
    this.watchUntil = Date.now() + 2000;
  }

  /** Watch only the prompt around a paste or submit, never scan the scrollback on output. */
  bindLabels(force = false): void {
    if (!this.watchUntil || (!force && Date.now() > this.watchUntil)) return;
    const labels = this.labels();
    const { baseY, cursorY } = this.terminal.buffer.active;
    for (const { image, before } of this.drafts) {
      if (labels.some((label) => sameLocation(image.location, label))) continue;
      const row = image.location?.marker?.line ?? image.location?.row;
      if (row !== undefined && row >= 0 && row < baseY) continue;
      const seen = new Map<string, number>();
      const label = labels.find((candidate) => {
        const count = (seen.get(candidate.text) ?? 0) + 1;
        seen.set(candidate.text, count);
        return (
          count > (before.get(candidate.text) ?? 0) &&
          (!image.location || candidate.text === image.location.text) &&
          !this.items().some((other) => sameLocation(other.location, candidate))
        );
      });
      if (!label) continue;
      image.location?.marker?.dispose();
      image.location = {
        ...label,
        marker: label.alternate
          ? undefined
          : this.terminal.registerMarker(label.row - baseY - cursorY),
      };
    }
  }

  private labels(): Location[] {
    const buffer = this.terminal.buffer.active;
    const alternate = buffer.type === 'alternate';
    const labels: Location[] = [];
    for (let row = buffer.baseY; row < buffer.length; row++) {
      let text = buffer.getLine(row)?.translateToString(!buffer.getLine(row + 1)?.isWrapped) ?? '';
      const first = row;
      while (buffer.getLine(row + 1)?.isWrapped) {
        row++;
        text += buffer.getLine(row)?.translateToString(!buffer.getLine(row + 1)?.isWrapped);
      }
      let occurrence = 0;
      for (const match of text.matchAll(LABEL)) {
        labels.push({ text: match[0], row: first, occurrence: occurrence++, alternate });
      }
    }
    return labels;
  }

  fromPath(path: string): PastedImage | undefined {
    const name = path.match(/(?:^|[\\/])termexo-clipboard-[\w-]+[\\/]([^\\/]+)$/)?.[1];
    return name ? this.items().find((item) => item.name === name) : undefined;
  }

  links(line: TerminalLineText, row: number): ILink[] {
    if (!this.items().length || !line.positions.length) return [];
    const result: ILink[] = [];
    const alternate = this.terminal.buffer.active.type === 'alternate';
    const first = line.positions[0].y - 1;
    for (const pattern of [LABEL, FILE]) {
      let occurrence = 0;
      for (const match of line.text.matchAll(pattern)) {
        const text = match[0];
        const location = { text, row: first, occurrence: occurrence++, alternate };
        const image = this.items().find((item) =>
          pattern === FILE ? item.name === text : sameLocation(item.location, location),
        );
        const start = line.positions[match.index];
        const end = line.positions[match.index + text.length - 1];
        if (!image || start.y > row || end.y < row) continue;
        const valid = () =>
          this.items().includes(image) &&
          !this.terminal.hasSelection() &&
          (pattern === FILE || sameLocation(image.location, location));
        const leave = () => {
          if (this.hover()?.image === image) this.hover.set(null);
        };
        result.push({
          text,
          range: { start, end },
          decorations: { underline: true, pointerCursor: true },
          hover: (event) => {
            if (!event.buttons && valid()) this.peek(image, event);
          },
          leave,
          dispose: leave,
          activate: (event) => {
            if (event.button === 0 && valid()) this.open(image);
          },
        });
      }
    }
    return result;
  }

  peek(image: PastedImage, event: MouseEvent): void {
    if (!this.selected()) this.hover.set({ image, x: event.clientX, y: event.clientY });
  }

  open(image: PastedImage): void {
    this.hover.set(null);
    this.selected.set(image);
  }

  dismiss(): void {
    this.hover.set(null);
    this.selected.set(null);
  }

  reset(): void {
    this.dismiss();
    for (const item of this.items()) item.location?.marker?.dispose();
    this.items.set([]);
    this.drafts = [];
    this.submitted = false;
    this.watchUntil = 0;
  }
}
