import { describe, expect, it } from 'vitest';
import { codeFolds, foldedView } from './code-folding';

describe('source folds', () => {
  it('pairs nested blocks, HTML and indentation without folding independent siblings', () => {
    const lines = ['<main>', '<section>', 'x', '</section>', '</main>', 'def foo():', '  if x:', '    go()', '  end()', 'done()'];
    expect(codeFolds(lines)).toEqual(new Map([[1, 5], [2, 4], [6, 9], [7, 8]]));
  });

  it('maps multiple omissions, blank lines and wide characters back to the full draft', () => {
    const lines = ['if (ready) {', '  a();', '}', '', 'const list = [', '  "🐱",', '];', 'done()'];
    const source = lines.join('\n');
    const view = foldedView(source, lines, [{ start: 1, end: 3 }, { start: 5, end: 7 }]);
    expect(view.visible).toEqual([1, 4, 5, 8]);
    expect(view.text).toBe('if (ready) {\n\nconst list = [\ndone()');
    expect(view.original(view.text.indexOf('done'))).toBe(source.indexOf('done'));
    for (let i = 0; i <= view.text.length; i++) expect(view.displayed(view.original(i))).toBe(i);
  });
});
