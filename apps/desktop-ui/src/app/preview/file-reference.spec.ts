import { agentReference, selectionLines } from './file-reference';

describe('file references for agent input', () => {
  it('uses the agent directory, preserving case and separating directories from files', () => {
    expect(agentReference({ path: 'D:\\Repo\\src\\Main.php' }, 'd:/repo/src/')).toBe('@Main.php');
    expect(agentReference({ path: '/repo/src', directory: true }, '/repo')).toBe('@src/');
    expect(agentReference({ path: '/repo/src', directory: true }, '/repo/src')).toBe('@./');
    expect(agentReference({ path: '/repo/src2/a.log' }, '/repo/src')).toBe('@/repo/src2/a.log');
    expect(agentReference({ path: '/repo/订单 详情.php', lines: 'L2-4' }, '/repo')).toBe(
      '@"订单 详情.php"#L2-4',
    );
  });

  it('counts selected lines without including a trailing newline or splitting emoji', () => {
    const content = 'a\n😀中\nend';
    expect(selectionLines(content, 0, 0)).toBeUndefined();
    expect(selectionLines(content, 0, 2)).toBe('L1');
    expect(selectionLines(content, 2, 6)).toBe('L2');
    expect(selectionLines(content, 0, 6)).toBe('L1-2');
    expect(selectionLines(content, 2, content.length)).toBe('L2-3');
  });

  it('refuses control characters, bracketed paste terminators and invalid ranges', () => {
    for (const path of ['/repo/\x1b[201~', '/repo/\r', '/repo/a\nb', '/repo/\u009b']) {
      expect(agentReference({ path }, '/repo')).toBeNull();
    }
    expect(agentReference({ path: '/repo/file', lines: 'L1\r' }, '/repo')).toBeNull();
  });
});
