import type { Terminal } from '@xterm/xterm';

// The IME may consume the physical keydown. Only keep a canceled-looking
// composition long enough to pair it with the release of that same key.
const RELEASE_WINDOW_MS = 180;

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
 * Let xterm finish first and recover only a lost, plain Latin composition.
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
  let pendingCommit = '';
  let pending: number | undefined;
  const reset = () => {
    composing = false;
    draft = '';
    shift = false;
    waitingForRelease = '';
    pendingCommit = '';
    window.clearTimeout(pending);
    pending = undefined;
  };
  const flushCommit = () => {
    const text = pendingCommit;
    reset();
    if (text) terminal.input(text);
  };
  const recover = (text: string) => {
    reset();
    pendingCommit = text;
    // xterm queues its read first. Its onData cancels this deferred fallback.
    pending = window.setTimeout(flushCommit, 0);
  };
  const data = terminal.onData((text) => {
    if (text) reset();
    // An immediate Enter forces xterm to drain the composition synchronously.
    // An empty read means the WebView already cleared it. Restore it before Enter.
    else if (pendingCommit) flushCommit();
  });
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
    if (!composing || !(event instanceof InputEvent)) return;
    if (event.inputType === 'insertCompositionText' && event.data) draft = event.data;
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
      if (composing) shift = true;
      else if (waitingForRelease) recover(waitingForRelease);
    },
    options,
  );
  textarea.addEventListener(
    'compositionend',
    (event) => {
      if (!composing) return;
      const text = event.data || draft;
      const committed = shift || !!event.data;
      reset();
      if (!/^[a-zA-Z][a-zA-Z0-9]*$/.test(text)) return;
      if (committed) recover(text);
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
