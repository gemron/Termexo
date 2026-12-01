import { createAppThemePalette, mixThemeColor, THEME_PRESETS } from './theme-palette';

describe('theme palette', () => {
  it('creates tinted dark application surfaces from the workspace color', () => {
    const green = createAppThemePalette('#58c7a0');
    const blue = createAppThemePalette('#68a9e8');

    expect(green.accent).toBe(THEME_PRESETS.tide.accent);
    expect(blue.accent).toBe('#68a9e8');
    expect(blue.surface0).not.toBe(green.surface0);
    expect(blue.sidebar).not.toBe(green.sidebar);
  });

  it('normalizes invalid colors and clamps mix ratios', () => {
    expect(createAppThemePalette('invalid').accent).toBe(THEME_PRESETS.tide.accent);
    expect(mixThemeColor('#000000', '#ffffff', -1)).toBe('#000000');
    expect(mixThemeColor('#000000', '#ffffff', 2)).toBe('#ffffff');
  });

  it('uses the chosen palette for legacy default workspaces and lifts unreadable custom accents', () => {
    expect(createAppThemePalette('#58c7a0', 'iris').accent).toBe(THEME_PRESETS.iris.accent);
    expect(createAppThemePalette('#000000', 'iris').accent).not.toBe('#000000');
  });
});
