import { describe, expect, it } from 'vitest';
import { claudeModeFooter } from './claude-mode-footer';

describe('Claude mode footer', () => {
  it.each([
    ['⏵⏵ auto mode', 'auto'],
    ['⏵⏵ accept edits', 'acceptEdits'],
    ['⏸ plan mode', 'plan'],
    ['⏸ manual mode', 'default'],
    ['⏵⏵ don’t ask', 'dontAsk'],
    ['⏵⏵ bypass permissions', 'bypassPermissions'],
  ])('recognizes %s in the rendered shortcut row', (label, mode) => {
    expect(claudeModeFooter(['', '  ' + label + ' on (shift+tab to cycle) · ← for agents'])).toBe(mode);
  });

  it('ignores prose, examples, incomplete redraws and unsupported labels', () => {
    expect(claudeModeFooter([
      'bypass permissions on (shift+tab to cycle)',
      'message: ⏵⏵ bypass permissions on (shift+tab to cycle)',
      '⏵⏵ bypass permissions on (shift+tab',
      '⏵⏵ other mode on (shift+tab to cycle)',
      '⏵⏵ auto mode on (shift+tab to cycle) This is an example',
    ])).toBeUndefined();
  });

  it('recognizes the alternate manual help hint without accepting unrelated output', () => {
    expect(claudeModeFooter(['  ⏸ manual mode on · ? for shortcuts · ← for agents'])).toBe('default');
    expect(claudeModeFooter(['  ⏸ manual mode on · ? for shortcuts'])).toBe('default');
    expect(claudeModeFooter(['  ⏵⏵ auto mode on · ? for shortcuts'])).toBeUndefined();
    expect(claudeModeFooter(['  ⏸ manual mode on · some text'])).toBeUndefined();
  });
});
