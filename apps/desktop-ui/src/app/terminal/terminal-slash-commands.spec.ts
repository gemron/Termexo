import {
  AGENT_SLASH_COMMANDS,
  filterSlashCommands,
  isSingleLineSlashCommand,
} from './terminal-slash-commands';

describe('terminal slash commands', () => {
  it('returns per-agent slash commands and filters by prefix or description', () => {
    expect(filterSlashCommands('claude', '/').length).toBe(AGENT_SLASH_COMMANDS.claude.length);
    expect(filterSlashCommands('claude', '/co').map((item) => item.command)).toEqual([
      '/compact',
      '/context',
      '/cost',
    ]);
    expect(filterSlashCommands('opencode', '/un').map((item) => item.command)).toEqual(['/undo']);
    expect(filterSlashCommands('antigravity', '/gr').map((item) => item.command)).toEqual([
      '/grill-me',
    ]);
    expect(filterSlashCommands('grok', '/mo').map((item) => item.command)).toEqual(['/model']);
    expect(filterSlashCommands('claude', '/压缩').map((item) => item.command)).toEqual(['/compact']);
    expect(filterSlashCommands('shell', '/')).toEqual([]);
  });

  it('stops suggesting once arguments, whitespace, or non-slash text are typed', () => {
    expect(filterSlashCommands('claude', 'hello')).toEqual([]);
    expect(filterSlashCommands('claude', '/compact now')).toEqual([]);
    expect(filterSlashCommands('claude', '/compact\nnext')).toEqual([]);
  });

  it('detects single-line slash commands for non-bracketed submission', () => {
    expect(isSingleLineSlashCommand('/compact')).toBe(true);
    expect(isSingleLineSlashCommand(' /model sonnet ')).toBe(true);
    expect(isSingleLineSlashCommand('/')).toBe(false);
    expect(isSingleLineSlashCommand('/compact\nmore')).toBe(false);
    expect(isSingleLineSlashCommand('hello /compact')).toBe(false);
  });
});
