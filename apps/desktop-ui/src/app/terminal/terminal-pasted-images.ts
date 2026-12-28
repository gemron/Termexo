import { computed, signal } from '@angular/core';
import type { ILink, IMarker, Terminal } from '@xterm/xterm';
import { detectTerminalLinks, type TerminalLineText } from './terminal-links';

const IMAGE = /\[(?:pasted\s+)?(?:image|图片)(?:\s*#?\s*\d+)?(?:\s*:\s*[^\]\r\n]{1,96})?\]/;
// agy renders one attachment row per message. Its wording and size change on submit.
// Keep the trailing "(ctrl+o to expand)" shortcut outside the link.
const GROUP = /📎\uFE0F?\s*(\d{1,3})\s+(?:image(?:\(s\)|s)?|media(?:\(s\))?\s+attached)(?=\s|$|[│┃])(?:\s+\((?!ctrl\+)[^()\r\n]{1,96}\))?/;
const LABEL = new RegExp(IMAGE.source + '|' + GROUP.source, 'gi');
const FILE = /\bimage-[\w-]+\.(?:png|jpe?g|webp|gif)\b/gi;
const MAX_COUNT = 16;
const MAX_ENCODED_CHARS = 32 * 1024 * 1024;

interface Location {
  text: string;
  groupSize?: number;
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

export interface ImagePreview {
  image: PastedImage;
  group?: readonly PastedImage[];
  x: number;
  y: number;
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
  readonly hover = signal<ImagePreview | null>(null);
  private readonly group = signal<readonly PastedImage[] | null>(null);
  readonly viewerItems = computed(() => this.group() ?? this.items());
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
      if (this.hover()?.image === image || this.hover()?.group?.includes(image)) this.hover.set(null);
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
      if (
        this.selected() === oldest || this.group()?.includes(oldest) ||
        this.hover()?.image === oldest || this.hover()?.group?.includes(oldest)
      ) this.dismiss();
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
    if (!this.drafts.length || (!force && Date.now() > this.watchUntil)) return;
    const labels = this.labels();
    const { baseY } = this.terminal.buffer.active;
    const group = this.findGroup(labels);
    if (group) {
      for (const { image } of this.drafts) {
        if (!sameLocation(image.location, group)) this.bind(image, group);
      }
      return;
    }
    for (const { image, before } of this.drafts) {
      if (labels.some((label) => sameLocation(image.location, label))) continue;
      const row = image.location?.marker?.line ?? image.location?.row;
      if (row !== undefined && row >= 0 && row < baseY) continue;
      const seen = new Map<string, number>();
      const label = labels.find((candidate) => {
        if (candidate.groupSize !== undefined) return false;
        const count = (seen.get(candidate.text) ?? 0) + 1;
        seen.set(candidate.text, count);
        return (
          count > (before.get(candidate.text) ?? 0) &&
          (!image.location || candidate.text === image.location.text) &&
          !this.items().some((other) => sameLocation(other.location, candidate))
        );
      });
      if (label) this.bind(image, label);
    }
  }

  private findGroup(labels: Location[]): Location | undefined {
    const size = this.drafts.length;
    if (!labels.some((label) => label.groupSize === size)) return undefined;
    const { before } = this.drafts[this.drafts.length - 1];
    // Keep a bound message when it scrolls away or later output quotes its text.
    const current = this.drafts[0].image.location;
    let draftVisible = false;
    if (current) {
      const row = current.marker?.line ?? current.row;
      if (row >= 0 && row < this.terminal.buffer.active.baseY) return undefined;
      const existing = labels.find((label) => sameLocation(current, label));
      if (existing && !existing.groupSize) return undefined;
      if (existing?.groupSize === size) {
        // agy sometimes prints the sent "image(s)" row before clearing "media attached".
        if (!this.submitted || !/\d\s+media/i.test(existing.text)) return existing;
        draftVisible = true;
      }
    }
    const seen = new Map<string, number>();
    for (const label of labels) {
      if (label.groupSize !== size || (draftVisible && !/\d\s+image/i.test(label.text))) continue;
      const occurrence = (seen.get(label.text) ?? 0) + 1;
      seen.set(label.text, occurrence);
      if (occurrence <= (before.get(label.text) ?? 0)) continue;
      // A matching count alone must never claim an older message, even after a redraw.
      if (this.items().some((item) => sameLocation(item.location, label) &&
        !this.drafts.some((draft) => draft.image === item))) continue;
      return label;
    }
    return undefined;
  }

  private bind(image: PastedImage, label: Location): void {
    const { baseY, cursorY } = this.terminal.buffer.active;
    image.location?.marker?.dispose();
    image.location = {
      ...label,
      marker: label.alternate ? undefined : this.terminal.registerMarker(label.row - baseY - cursorY),
    };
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
        labels.push({
          text: match[0], row: first, occurrence: occurrence++, alternate,
          groupSize: match[1] ? Number(match[1]) : undefined,
        });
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
    // Path-based CLIs echo the entire temporary path. Make its directory clickable too,
    // but only for a generated filename already cached by this running terminal.
    const paths = line.text.includes('termexo-clipboard-') ? detectTerminalLinks(line.text) : [];
    const alternate = this.terminal.buffer.active.type === 'alternate';
    const first = line.positions[0].y - 1;
    for (const pattern of [LABEL, FILE]) {
      let occurrence = 0;
      for (const match of line.text.matchAll(pattern)) {
        const text = match[0];
        const location = { text, row: first, occurrence: occurrence++, alternate };
        const matches = this.items().filter((item) =>
          pattern === FILE ? item.name === text : sameLocation(item.location, location),
        );
        const image = matches[0];
        if (!image) continue;
        const group = pattern === LABEL && match[1] ? matches : undefined;
        // A partially evicted group would show a different image at the same index.
        if (group && group.length !== Number(match[1])) continue;
        const path = pattern === FILE && paths.find((link) =>
          link.kind === 'path' && link.start <= match.index && link.end > match.index &&
          this.fromPath(link.text) === image,
        );
        const start = line.positions[path ? path.start : match.index];
        const end = line.positions[(path ? path.end : match.index + text.length) - 1];
        if (start.y > row || end.y < row) continue;
        const valid = () =>
          !this.terminal.hasSelection() &&
          matches.every((item) => this.items().includes(item) &&
            (pattern === FILE || sameLocation(item.location, location)));
        let preview: ImagePreview | null = null;
        const leave = () => {
          if (preview && this.hover() === preview) this.hover.set(null);
          preview = null;
        };
        result.push({
          text: path ? path.text : text,
          range: { start, end },
          decorations: { underline: true, pointerCursor: true },
          hover: (event) => {
            if (event.buttons || !valid()) return;
            this.peek(image, event, group);
            preview = this.hover();
          },
          leave,
          dispose: leave,
          activate: (event) => {
            if (event.button === 0 && valid()) this.open(image, group);
          },
        });
      }
    }
    return result;
  }

  peek(image: PastedImage, event: MouseEvent, group?: readonly PastedImage[]): void {
    if (!this.selected()) {
      this.hover.set({ image, group: group && group.length > 1 ? group : undefined, x: event.clientX, y: event.clientY });
    }
  }

  open(image: PastedImage, group?: readonly PastedImage[]): void {
    this.hover.set(null);
    this.group.set(group ?? null);
    this.selected.set(image);
  }

  dismiss(): void {
    this.hover.set(null);
    this.selected.set(null);
    this.group.set(null);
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
