/**
 * WebKitGTK can commit IME text without a compositionstart. xterm's keydown
 * and compositionend handlers then both read the helper textarea (xterm.js #6325).
 */
export function installWebKitIme(
  textarea: HTMLTextAreaElement,
  sendInput: (text: string) => void,
): () => void {
  const listeners = new AbortController();
  const options = { capture: true, signal: listeners.signal };
  let composing = false;

  textarea.addEventListener(
    'compositionstart',
    () => {
      composing = true;
    },
    options,
  );
  textarea.addEventListener(
    'compositionend',
    (event) => {
      if (!composing) event.stopImmediatePropagation();
      composing = false;
    },
    options,
  );
  textarea.addEventListener(
    'beforeinput',
    (event) => {
      // WebKitGTK sets isComposing even on a direct commit.
      if (
        composing ||
        event.inputType !== 'insertFromComposition' ||
        !event.cancelable ||
        !event.data
      ) {
        return;
      }
      event.preventDefault();
      sendInput(event.data);
    },
    options,
  );

  return () => listeners.abort();
}
