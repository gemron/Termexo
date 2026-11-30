import { installWebKitIme } from './terminal-webkit-ime';

describe('WebKitGTK terminal IME', () => {
  let textarea: HTMLTextAreaElement;
  const sendInput = vi.fn<(text: string) => void>();
  let dispose: () => void;

  beforeEach(() => {
    textarea = document.createElement('textarea');
    sendInput.mockClear();
    dispose = installWebKitIme(textarea, sendInput);
  });

  afterEach(() => dispose());

  function beforeInput(inputType: string, data: string, cancelable = true): boolean {
    return textarea.dispatchEvent(
      new InputEvent('beforeinput', { inputType, data, cancelable, isComposing: true }),
    );
  }

  it('sends each direct commit once and keeps its compositionend away from xterm', () => {
    const onCompositionEnd = vi.fn();
    textarea.addEventListener('compositionend', onCompositionEnd);

    for (const text of ['你好', '世界', '世界']) {
      expect(beforeInput('insertFromComposition', text)).toBe(false);
      textarea.dispatchEvent(new CompositionEvent('compositionend', { data: text }));
    }

    expect(sendInput.mock.calls).toEqual([['你好'], ['世界'], ['世界']]);
    expect(onCompositionEnd).not.toHaveBeenCalled();
  });

  it('keeps xterm in charge of normal compositions and restores direct commits afterward', () => {
    const onCompositionEnd = vi.fn();
    textarea.addEventListener('compositionend', onCompositionEnd);

    textarea.dispatchEvent(new CompositionEvent('compositionstart'));
    expect(beforeInput('insertCompositionText', 'nihao')).toBe(true);
    expect(beforeInput('insertFromComposition', '你好')).toBe(true);
    textarea.dispatchEvent(new CompositionEvent('compositionend', { data: '你好' }));
    expect(onCompositionEnd).toHaveBeenCalledTimes(1);
    expect(sendInput).not.toHaveBeenCalled();

    expect(beforeInput('insertFromComposition', '世界')).toBe(false);
    expect(sendInput).toHaveBeenCalledExactlyOnceWith('世界');
  });

  it('only takes over cancelable direct commits with text', () => {
    expect(beforeInput('insertText', 'a')).toBe(true);
    expect(beforeInput('insertFromPaste', '世界')).toBe(true);
    expect(beforeInput('insertFromComposition', '')).toBe(true);
    expect(beforeInput('insertFromComposition', '世界', false)).toBe(true);
    expect(sendInput).not.toHaveBeenCalled();
  });

  it('removes the handlers when the terminal is disposed', () => {
    const onCompositionEnd = vi.fn();
    textarea.addEventListener('compositionend', onCompositionEnd);
    dispose();

    expect(beforeInput('insertFromComposition', '世界')).toBe(true);
    textarea.dispatchEvent(new CompositionEvent('compositionend', { data: '世界' }));
    expect(sendInput).not.toHaveBeenCalled();
    expect(onCompositionEnd).toHaveBeenCalledTimes(1);
  });
});
