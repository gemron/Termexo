export interface SourceEdit {
  at: number;
  removed: string;
  inserted: string;
}

/** Use the post-input caret to disambiguate insertions in repeated text. */
export function sourceEdit(before: string, after: string, caret: number): SourceEdit {
  let at = 0;
  const common = Math.min(before.length, after.length);
  const bound = Math.min(common, caret);
  while (at < bound && before[at] === after[at]) at++;
  let tail = 0;
  while (tail < common - at && before[before.length - tail - 1] === after[after.length - tail - 1]) tail++;
  return {
    at,
    removed: before.slice(at, before.length - tail),
    inserted: after.slice(at, after.length - tail),
  };
}

function inverse({ at, inserted, removed }: SourceEdit): SourceEdit {
  return { at, removed: inserted, inserted: removed };
}

function join(previous: SourceEdit, edit: SourceEdit, type: string): SourceEdit | undefined {
  if (type === 'insertText' && !edit.removed && previous.at + previous.inserted.length === edit.at)
    return { ...previous, inserted: previous.inserted + edit.inserted };
  if (type === 'insertCompositionText' && edit.at >= previous.at &&
      edit.at + edit.removed.length <= previous.at + previous.inserted.length) {
    const i = edit.at - previous.at;
    return { ...previous, inserted: previous.inserted.slice(0, i) + edit.inserted +
      previous.inserted.slice(i + edit.removed.length) };
  }
  if (type === 'deleteContentBackward' && edit.at + edit.removed.length === previous.at)
    return { ...edit, removed: edit.removed + previous.removed };
  if (type === 'deleteContentForward' && edit.at === previous.at)
    return { ...edit, removed: previous.removed + edit.removed };
  return undefined;
}

/**
 * Setting textarea.value to a folded projection erases native undo. Keep a
 * bounded log of document edits, but leave shortcuts native until that happens.
 * Folding, navigating and saving are never edits.
 */
export class SourceHistory {
  private past: SourceEdit[] = [];
  private future: SourceEdit[] = [];
  private lastType = '';
  private lastTime = 0;
  private size = 0;
  detached = false;

  project(): void {
    this.detached = true;
    this.lastType = '';
  }

  record(edit: SourceEdit, type: string): void {
    if (!edit.removed && !edit.inserted) return;
    if (type === 'historyUndo' || type === 'historyRedo') {
      // Native undo may group keystrokes differently. Keep only a known
      // continuous history when the browser reports a different transaction.
      const redo = type === 'historyRedo';
      const stack = redo ? this.future : this.past;
      const step = redo ? edit : inverse(edit);
      const last = stack.at(-1);
      if (last?.at === step.at && last.inserted === step.inserted && last.removed === step.removed)
        this.take(redo);
      else {
        this.past = redo ? [step] : [];
        this.future = redo ? [] : [step];
        this.size = step.removed.length + step.inserted.length;
        this.lastType = '';
      }
      return;
    }
    for (const step of this.future) this.size -= step.removed.length + step.inserted.length;
    this.future = [];
    const now = Date.now();
    const last = this.past.at(-1);
    const merged = last && type === this.lastType && (now - this.lastTime < 1000 || type === 'insertCompositionText')
      ? join(last, edit, type) : undefined;
    if (last && merged) {
      this.past.pop();
      this.size -= last.removed.length + last.inserted.length;
    }
    const step = merged ?? edit;
    this.past.push(step);
    this.size += step.removed.length + step.inserted.length;
    this.lastType = type;
    this.lastTime = now;
    while (this.past.length > 1 && (this.past.length > 200 || this.size > 2_000_000)) {
      const oldest = this.past.shift()!;
      this.size -= oldest.removed.length + oldest.inserted.length;
    }
  }

  take(redo: boolean): SourceEdit | undefined {
    const step = (redo ? this.future : this.past).pop();
    if (!step) return;
    (redo ? this.past : this.future).push(step);
    this.lastType = '';
    return redo ? step : inverse(step);
  }
}
