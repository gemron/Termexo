import type { Terminal } from '@xterm/xterm';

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
  let draft = '';
  let shift = false;
  let pending: number | undefined;
  const reset = () => {
    draft = '';
    shift = false;
    window.clearTimeout(pending);
    pending = undefined;
  };
  const data = terminal.onData(reset);
  textarea.addEventListener('blur', reset, options);
  textarea.addEventListener('compositionstart', reset, options);
  textarea.addEventListener(
    'compositionupdate',
    (event) => {
      if (event.data) draft = event.data;
    },
    options,
  );
  textarea.addEventListener(
    'keydown',
    (event) => {
      shift =
        !!draft &&
        !event.altKey &&
        !event.ctrlKey &&
        !event.metaKey &&
        (event.key === 'Shift' || event.code === 'ShiftLeft' || event.code === 'ShiftRight');
    },
    { ...options, capture: true },
  );
  textarea.addEventListener(
    'compositionend',
    (event) => {
      const text = event.data || draft;
      const recover = shift && /^[a-zA-Z][a-zA-Z0-9]*$/.test(text);
      reset();
      if (!recover) return;
      // Registered after terminal.open(), so a successful xterm read cancels this timer.
      pending = window.setTimeout(() => terminal.input(text), 0);
    },
    options,
  );
  return () => {
    reset();
    data.dispose();
    listeners.abort();
  };
}
