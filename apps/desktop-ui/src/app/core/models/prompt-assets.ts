import { AGENT_LABELS, type AgentType } from './workspace.models';

export type PromptAssetKind = 'draft' | 'history';
/** The native store limits UTF-8 bytes, not the number of characters in the editor. */
export const MAX_PROMPT_BYTES = 256 * 1024;

export interface PromptAsset {
  id: string;
  workspaceId: string;
  terminalId?: string;
  terminalName: string;
  /** A manually authored favorite belongs to a workspace and was never submitted to an agent. */
  agentType: Exclude<AgentType, 'shell'> | 'manual';
  kind: PromptAssetKind;
  content: string;
  redacted: boolean;
  favorite: boolean;
  pinned: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface PromptCaptureResult {
  draft: string;
  submitted: string[];
  changed: boolean;
}

const BRACKETED_PASTE_START = '\u001b[200~';
const BRACKETED_PASTE_END = '\u001b[201~';
const MAX_PROMPT_LENGTH = 256 * 1024;

/**
 * Mirrors the common readline controls used by coding agents without touching the PTY.
 * The capture is deliberately independent per terminal, so output in another xterm cannot move
 * or overwrite the draft currently being composed.
 */
export class TerminalPromptCapture {
  // Keep a paste as a single string. The cursor is a UTF-16 offset for slicing, while the
  // existing history limit and readline cursor movement count Unicode code points.
  private content = '';
  private length = 0;
  private cursor = 0;
  private bracketedPaste = false;

  get draft(): string {
    return this.content;
  }

  get needsSeparatorAtCursor(): boolean {
    return this.cursor > 0 && /\S/.test(this.content[this.cursor - 1]);
  }

  restore(value: string): void {
    this.content = '';
    this.cursor = 0;
    this.length = 0;
    this.bracketedPaste = false;
    if (value) this.insert(value);
  }

  consume(data: string): PromptCaptureResult {
    const before = this.draft;
    const submitted: string[] = [];
    let index = 0;

    while (index < data.length) {
      if (data.startsWith(BRACKETED_PASTE_START, index)) {
        this.bracketedPaste = true;
        index += BRACKETED_PASTE_START.length;
        continue;
      }
      if (data.startsWith(BRACKETED_PASTE_END, index)) {
        this.bracketedPaste = false;
        index += BRACKETED_PASTE_END.length;
        continue;
      }

      if (this.bracketedPaste) {
        // Insert a paste in one pass. Splicing every character into the middle of an existing
        // draft repeatedly moves its entire suffix. Only the draft mirror has a size limit.
        const end = data.indexOf(BRACKETED_PASTE_END, index);
        const stop = end === -1 ? data.length : end;
        this.insert(data.slice(index, stop));
        index = stop;
        continue;
      }

      const codePoint = data.codePointAt(index);
      if (codePoint === undefined) {
        break;
      }
      const character = String.fromCodePoint(codePoint);
      index += character.length;

      if (character === '\r' || character === '\n') {
        const prompt = this.draft.trim();
        if (prompt) {
          submitted.push(prompt);
        }
        this.restore('');
        continue;
      }
      if (character === '\u0003') {
        this.restore('');
        continue;
      }
      if (character === '\u0001') {
        this.cursor = 0;
        continue;
      }
      if (character === '\u0005') {
        this.cursor = this.content.length;
        continue;
      }
      if (character === '\u000b') {
        this.remove(this.cursor, this.content.length);
        continue;
      }
      if (character === '\u0015') {
        this.remove(0, this.cursor);
        continue;
      }
      if (character === '\u0017') {
        this.deletePreviousWord();
        continue;
      }
      if (character === '\b' || character === '\u007f') {
        this.remove(this.previous(), this.cursor);
        continue;
      }
      if (character === '\u001b') {
        index = this.consumeEscapeSequence(data, index);
        continue;
      }
      if (codePoint >= 0x20 && codePoint !== 0x7f) {
        const start = index - character.length;
        while (index < data.length && data.charCodeAt(index) >= 0x20 && data.charCodeAt(index) !== 0x7f) index++;
        this.insert(data.slice(start, index));
      }
    }

    const draft = this.draft;
    return { draft, submitted, changed: before !== draft || submitted.length > 0 };
  }

  private insert(value: string): void {
    let end = 0;
    while (end < value.length && this.length < MAX_PROMPT_LENGTH) {
      end += value.codePointAt(end)! > 0xffff ? 2 : 1;
      this.length++;
    }
    if (!end) return;
    this.content = this.content.slice(0, this.cursor) + value.slice(0, end) + this.content.slice(this.cursor);
    this.cursor += end;
  }

  private remove(start: number, end: number): void {
    if (start >= end) return;
    let index = start;
    while (index < end) {
      index += this.content.codePointAt(index)! > 0xffff ? 2 : 1;
      this.length--;
    }
    this.content = this.content.slice(0, start) + this.content.slice(end);
    this.cursor = start;
  }

  private previous(): number {
    if (this.cursor >= 2 && this.content.codePointAt(this.cursor - 2)! > 0xffff) return this.cursor - 2;
    return Math.max(0, this.cursor - 1);
  }

  private next(): number {
    if (this.cursor === this.content.length) return this.cursor;
    return this.cursor + (this.content.codePointAt(this.cursor)! > 0xffff ? 2 : 1);
  }

  private consumeEscapeSequence(data: string, start: number): number {
    if (data[start] !== '[') {
      return Math.min(data.length, start + 1);
    }
    let end = start + 1;
    while (end < data.length && !/[A-Za-z~]/.test(data[end])) {
      end += 1;
    }
    if (end >= data.length) {
      return data.length;
    }

    const sequence = data.slice(start, end + 1);
    switch (sequence) {
      case '[D':
        this.cursor = this.previous();
        break;
      case '[C':
        this.cursor = this.next();
        break;
      case '[H':
      case '[1~':
        this.cursor = 0;
        break;
      case '[F':
      case '[4~':
        this.cursor = this.content.length;
        break;
      case '[3~':
        this.remove(this.cursor, this.next());
        break;
    }
    return end + 1;
  }

  private deletePreviousWord(): void {
    let start = this.cursor;
    while (start > 0 && /\s/.test(this.content[start - 1])) start--;
    while (start > 0 && !/\s/.test(this.content[start - 1])) start--;
    this.remove(start, this.cursor);
  }
}

export interface RedactionResult {
  content: string;
  redactions: number;
}

/** Removes common credentials before a draft, history item, or handoff package is persisted. */
export function redactSensitiveContent(value: string): RedactionResult {
  let redactions = 0;
  const replace = (
    pattern: RegExp,
    replacement: string | ((...args: string[]) => string),
  ): void => {
    value = value.replace(pattern, (...args: string[]) => {
      redactions += 1;
      return typeof replacement === 'string' ? replacement : replacement(...args);
    });
  };

  replace(/\bBearer\s+[A-Za-z0-9._~+/=-]{12,}/gi, 'Bearer [REDACTED]');
  replace(/\b(?:sk|gh[opusr]|xox[baprs])-?[A-Za-z0-9_-]{16,}\b/g, '[REDACTED]');
  replace(/\bAKIA[0-9A-Z]{16}\b/g, '[REDACTED]');
  replace(
    /\b(api[_-]?key|access[_-]?token|auth[_-]?token|secret|password)\b(\s*[:=]\s*)(["']?)(?!\[REDACTED\])[^\s,"']{6,}\3/gi,
    (_match, label, separator) => `${label}${separator}[REDACTED]`,
  );

  return { content: value, redactions };
}

export function promptAssetMatches(asset: PromptAsset, query: string): boolean {
  const normalized = query.trim().toLocaleLowerCase();
  if (!normalized) return true;
  const agent = asset.agentType === 'manual' ? '' : AGENT_LABELS[asset.agentType];
  const source = [asset.terminalName, asset.agentType, agent].join(' ').toLocaleLowerCase();
  let content: string | undefined;
  return normalized.split(/\s+/).every((word) =>
    source.includes(word) || (content ??= asset.content.toLocaleLowerCase()).includes(word),
  );
}
