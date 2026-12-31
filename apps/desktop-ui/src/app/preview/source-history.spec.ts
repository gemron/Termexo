import { describe, expect, it } from 'vitest';
import { sourceEdit, SourceHistory } from './source-history';

describe('source edit history across folded views', () => {
  it('uses the caret when adjacent characters repeat', () => {
    expect(sourceEdit('aa', 'aaa', 1)).toEqual({ at: 1, removed: '', inserted: 'a' });
    expect(sourceEdit('aaa', 'aa', 0)).toEqual({ at: 0, removed: 'a', inserted: '' });
    expect(sourceEdit('hello 🐱', 'hello 你好', 8)).toEqual({ at: 6, removed: '🐱', inserted: '你好' });
  });

  it('groups adjacent typing but keeps the first edit after folding separate', () => {
    const history = new SourceHistory();
    history.record(sourceEdit('', 'a', 1), 'insertText');
    history.record(sourceEdit('a', 'ab', 2), 'insertText');
    history.project();
    history.record(sourceEdit('ab', 'abc', 3), 'insertText');
    expect(history.take(false)).toEqual({ at: 2, removed: 'c', inserted: '' });
    expect(history.take(false)).toEqual({ at: 0, removed: 'ab', inserted: '' });
    expect(history.take(true)?.inserted).toBe('ab');
    history.record(sourceEdit('ab', 'a', 1), 'deleteContentBackward');
    history.record(sourceEdit('a', '', 0), 'deleteContentBackward');
    expect(history.take(true)).toBeUndefined();
    expect(history.take(false)?.inserted).toBe('ab');
  });

  it('retains IME replacements as a single edit and synchronizes native undo before folding', () => {
    const history = new SourceHistory();
    history.record(sourceEdit('= ', '= ni', 4), 'insertCompositionText');
    history.record(sourceEdit('= ni', '= 你', 3), 'insertCompositionText');
    history.record(sourceEdit('= 你', '= ', 2), 'historyUndo');
    history.project();
    expect(history.take(false)).toBeUndefined();
    expect(history.take(true)).toEqual({ at: 2, inserted: '你', removed: '' });
    expect(history.take(false)).toEqual({ at: 2, inserted: '', removed: '你' });
  });
});
