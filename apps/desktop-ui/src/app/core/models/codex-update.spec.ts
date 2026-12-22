import { describe, expect, it } from 'vitest';

import { CodexUpdateDetector } from './codex-update';

const begin = 'Updating Codex via \x60npm install -g @openai/codex\x60...';
const end = '🎉 Update ran successfully! Please restart Codex.';
const shell = '\r\nPS C:\\Users\\demo> ';

describe('Codex update output', () => {
  it('handles the Windows cleanup warnings and split ANSI output exactly once', () => {
    const tracker = new CodexUpdateDetector();
    expect(tracker.ingest('\x1b[2K\r\nUpda')).toBeUndefined();
    expect(tracker.ingest('ting Codex via \x60npm ins')).toBeUndefined();
    expect(tracker.ingest('tall -g @openai/codex\x60...\r\n')).toBe('installing');
    expect(tracker.ingest('npm WARN cleanup \x1b[33mEPERM: operation not permitted, unlink codex.exe\x1b[0m\r\n'.repeat(40))).toBeUndefined();
    expect(tracker.ingest('changed 2 packages in 1m\r\n🎉 Update ran suc\x1b[')).toBeUndefined();
    expect(tracker.ingest('0mcessfully! Please rest')).toBeUndefined();
    expect(tracker.ingest('art Codex.' + shell)).toBe('restarting');
    expect(tracker.ingest(end + shell)).toBeUndefined();
  });

  it('accepts a combined frame and handles every read boundary', () => {
    const output = begin + '\r\n' + end + shell;
    for (let i = 0; i < output.length; i++) {
      const tracker = new CodexUpdateDetector();
      const events = [tracker.ingest(output.slice(0, i)), tracker.ingest(output.slice(i))];
      expect(events.filter((phase) => phase === 'restarting')).toHaveLength(1);
    }
  });

  it('matches an ANSI-split narrow terminal banner even after earlier errors', () => {
    const tracker = new CodexUpdateDetector();
    const banner = begin.replace('Updating', 'Up\x1b[0mdating').replace('via ', 'via\r\n');
    const phases = [...('Update failed\r\n' + banner + '\r\n' + end)].map((c) => tracker.ingest(c));
    expect(phases.filter(Boolean)).toEqual(['installing', 'restarting']);
  });

  it.each([
    end, shell, 'Update available! 1. Update now', 'changed 2 packages in 1m', 'npm install -g @openai/codex',
    begin.replace('@openai/codex', 'unrelated') + end, begin.replace('/codex', '/codex-helper') + end,
  ])(
    'ignores ordinary shell output and isolated %s', (output) => {
      expect(new CodexUpdateDetector().ingest(output)).toBeUndefined();
    },
  );

  it.each(['npm ERR! code EACCES', 'npm error code ENETWORK', 'Update failed', shell])(
    'never restarts after %s', (error) => {
      const tracker = new CodexUpdateDetector();
      expect(tracker.ingest(begin)).toBe('installing');
      expect(tracker.ingest(error)).toBe('failed');
      expect(tracker.ingest(end + shell)).toBeUndefined();
    },
  );
});
