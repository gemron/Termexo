import { createAppThemePalette, THEME_IDS, THEME_PRESETS } from '../core/models/theme-palette';
import { createTerminalTheme } from './terminal-theme';

describe('terminal theme', () => {
  it('uses the workspace accent for the cursor and terminal surfaces', () => {
    const orange = createTerminalTheme('#e4a35a');
    const violet = createTerminalTheme('#a78bfa');

    expect(orange.cursor).toBe('#e4a35a');
    expect(violet.cursor).toBe('#a78bfa');
    expect(orange.background).not.toBe(violet.background);
    expect(orange.selectionBackground).not.toBe(violet.selectionBackground);
  });

  it.each(THEME_IDS)('applies the %s preset when no workspace override is set', (theme) => {
    const preset = THEME_PRESETS[theme];
    const palette = createAppThemePalette(undefined, theme);
    const terminalTheme = createTerminalTheme(undefined, theme);

    expect(terminalTheme.background).toBe(preset.inset);
    expect(terminalTheme.foreground).toBe(preset.text);
    expect(terminalTheme.cursor).toBe(palette.accent);
    expect(terminalTheme.cursor).toBe(preset.accent);
  });

  it('produces distinct terminal backgrounds across all presets', () => {
    const backgrounds = THEME_IDS.map((theme) => createTerminalTheme(undefined, theme).background);

    expect(new Set(backgrounds).size).toBe(THEME_IDS.length);
  });
});
