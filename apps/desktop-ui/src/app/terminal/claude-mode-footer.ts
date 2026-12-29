import type { NativePermissionMode } from '../core/models/approval.models';

const footerModes: Record<string, NativePermissionMode> = {
  'manual mode': 'default',
  'accept edits': 'acceptEdits',
  'plan mode': 'plan',
  'auto mode': 'auto',
  "don't ask": 'dontAsk',
  'bypass permissions': 'bypassPermissions',
};

/** Only inspect the rendered footer after a local mode shortcut.
 * Never scan scrollback, arbitrary PTY chunks or tool output for permission grants. */
export function claudeModeFooter(rows: readonly string[]): NativePermissionMode | undefined {
  for (const row of rows) {
    const match = /^\s*(?:⏵⏵|▸▸|▶▶|⏸)[\ufe0e\ufe0f]?\s+([a-z ’']+) on\s+(.+)$/i.exec(row);
    if (!match) continue;
    const label = match[1].toLowerCase().replace('’', "'");
    if (!Object.hasOwn(footerModes, label)) continue;
    const hint = match[2].trim();
    if (/^\(shift\+tab to cycle\)(?:\s+·.*)?$/i.test(hint) ||
        (label === 'manual mode' && /^·\s+\? for shortcuts(?:\s+·.*)?$/i.test(hint))) {
      return footerModes[label];
    }
  }
  return undefined;
}
