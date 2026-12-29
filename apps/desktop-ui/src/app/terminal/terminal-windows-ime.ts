import type { Terminal } from '@xterm/xterm';

// The IME may consume the physical keydown. Only keep a canceled-looking
// composition long enough to pair it with the release of that same key.
const RELEASE_WINDOW_MS = 180;
// Sogou also commits identifiers, filenames and addresses as a single token.
// Never reconstruct whitespace, a terminal control sequence, or just punctuation.
const LATIN_COMMIT = /^(?=[\x21-\x7e]*[A-Za-z])[\x21-\x7e]+$/;
type CommitSource = 'input' | 'shift' | 'composition';

function isShift(event: KeyboardEvent): boolean {
  if (event.ctrlKey || event.altKey || event.metaKey) return false;
  return (
    event.key === 'Shift' ||
    event.code === 'ShiftLeft' ||
    event.code === 'ShiftRight' ||
    event.keyCode === 16 ||
    (event.shiftKey &&
      ['', 'Process', 'Unidentified'].includes(event.code) &&
      (event.key === 'Process' || event.keyCode === 229))
  );
}

/**
 * A Shift commit can clear the WebView2 textarea before xterm's deferred read.
 * Let xterm finish first and recover only a lost ASCII token containing letters.
 */
export function installWindowsIme(
  textarea: HTMLTextAreaElement,
  terminal: Pick<Terminal, 'input' | 'onData'>,
): () => void {
  const listeners = new AbortController();
  const options = { signal: listeners.signal };
  let composing = false;
  let draft = '';
  let shift = false;
  let waitingForRelease = '';
  let shiftHeld = false;
  let recoveredDraft = '';
  let pendingCommit: { text: string; source: CommitSource } | undefined;
  let pending: number | undefined;
  const reset = () => {
    composing = false;
    draft = '';
    shift = false;
    waitingForRelease = '';
    shiftHeld = false;
    recoveredDraft = '';
    pendingCommit = undefined;
    window.clearTimeout(pending);
    pending = undefined;
  };
  const flushCommit = () => {
    if (!pendingCommit) return;
    const { text, source } = pendingCommit;
    reset();
    terminal.input(text);
    if (source === 'shift') {
      // Some IMEs report the very same commit once more as insertText after Shift-up.
      recoveredDraft = text;
      pending = window.setTimeout(reset, RELEASE_WINDOW_MS);
    }
  };
  const recover = (text: string, source: CommitSource) => {
    reset();
    pendingCommit = { text, source };
    // xterm queues its read first. Its onData cancels this deferred fallback.
    pending = window.setTimeout(flushCommit, 0);
  };
  const data = terminal.onData((text) => {
    if (text) reset();
    // An immediate Enter forces xterm to drain the composition synchronously.
    // An empty read means the WebView already cleared it. Restore it before Enter.
    else if (pendingCommit) flushCommit();
  });
  // xterm captures keydown and input on the textarea. Observe the parent first.
  const host = textarea.parentElement ?? textarea;
  const capture = { ...options, capture: true };
  host.addEventListener('keydown', (event) => {
    if (event.target !== textarea) return;
    if (pendingCommit?.source === 'input') flushCommit();
    if (recoveredDraft) reset();
    shiftHeld = isShift(event);
    // Outside composition xterm interprets 229 as a request to diff the textarea
    // next tick. For an IME Shift toggle that can resend the commit, or send DEL
    // after Enter clears the textarea. Let the native input event deliver it instead.
    if (shiftHeld && !composing && event.keyCode === 229) event.stopPropagation();
  }, capture);
  host.addEventListener('input', (event) => {
    if (event.target !== textarea || !recoveredDraft || !(event instanceof InputEvent)) return;
    if (!event.isComposing && event.inputType === 'insertText' && event.data === recoveredDraft) {
      event.stopPropagation();
    }
    reset();
  }, capture);
  textarea.addEventListener('blur', reset, options);
  textarea.addEventListener(
    'compositionstart',
    () => {
      reset();
      composing = true;
    },
    options,
  );
  textarea.addEventListener(
    'compositionupdate',
    (event) => {
      if (composing && event.data) draft = event.data;
    },
    options,
  );
  const rememberInput = (event: Event) => {
    if (!(event instanceof InputEvent)) return;
    if (composing && event.inputType === 'insertCompositionText' && event.data) draft = event.data;
    // Windows Sogou can commit Latin text without any composition events. While
    // Shift is down xterm can ignore composed insertText. If xterm did send it,
    // onData already cleared shiftHeld before this listener runs.
    if (event.type === 'input' && shiftHeld && !composing && !event.isComposing &&
        event.inputType === 'insertText' && event.data && LATIN_COMMIT.test(event.data)) {
      recover(event.data, 'input');
    }
  };
  textarea.addEventListener('beforeinput', rememberInput, options);
  textarea.addEventListener('input', rememberInput, options);
  textarea.addEventListener(
    'keydown',
    (event) => {
      if (waitingForRelease && !isShift(event)) reset();
      if (!composing) return;
      // Esc and deleting the last letter both produce an empty compositionend.
      if (
        ['Escape', 'Backspace', 'Delete'].some((key) => event.key === key || event.code === key)
      ) {
        draft = '';
        shift = false;
      } else if (isShift(event)) {
        shift = true;
      } else if (event.keyCode !== 229 && event.key !== 'Process') {
        shift = false;
      }
    },
    { ...options, capture: true },
  );
  textarea.addEventListener(
    'keyup',
    (event) => {
      if (!isShift(event)) return;
      shiftHeld = false;
      if (composing) shift = true;
      else if (waitingForRelease) recover(waitingForRelease, 'shift');
    },
    options,
  );
  textarea.addEventListener(
    'compositionend',
    (event) => {
      if (!composing) return;
      const text = event.data || draft;
      const viaShift = shift;
      const expectInsert = shiftHeld && !text;
      reset();
      shiftHeld = expectInsert;
      if (!LATIN_COMMIT.test(text)) return;
      if (viaShift || event.data) recover(text, viaShift ? 'shift' : 'composition');
      else {
        waitingForRelease = text;
        pending = window.setTimeout(reset, RELEASE_WINDOW_MS);
      }
    },
    options,
  );
  return () => {
    reset();
    data.dispose();
    listeners.abort();
  };
}
