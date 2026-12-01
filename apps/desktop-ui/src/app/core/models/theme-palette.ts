import { DEFAULT_WORKSPACE_THEME_COLOR, normalizeWorkspaceThemeColor } from './workspace.models';

export const THEME_PRESETS = {
  tide: { inset: '#0d151e', raised: '#21303e', accent: '#75dfc1', text: '#e6eef4' },
  amber: { inset: '#191615', raised: '#38312e', accent: '#efbc81', text: '#f2eae1' },
  iris: { inset: '#171421', raised: '#343043', accent: '#c3abf5', text: '#efeaf8' },
  pine: { inset: '#101a15', raised: '#293b31', accent: '#afd798', text: '#e7efe5' },
} as const;

export type ThemeId = keyof typeof THEME_PRESETS;
export const DEFAULT_THEME: ThemeId = 'tide';
export const THEME_IDS = Object.keys(THEME_PRESETS) as ThemeId[];

export interface AppThemePalette {
  accent: string;
  surface0: string;
  surface1: string;
  surface2: string;
  surfaceRaised: string;
  surfaceInset: string;
  sidebar: string;
  primarySoft: string;
  text: string;
}

interface RgbColor {
  red: number;
  green: number;
  blue: number;
}

function parseHex(color: string): RgbColor {
  const normalized = normalizeWorkspaceThemeColor(color).slice(1);
  return {
    red: Number.parseInt(normalized.slice(0, 2), 16),
    green: Number.parseInt(normalized.slice(2, 4), 16),
    blue: Number.parseInt(normalized.slice(4, 6), 16),
  };
}

function toHex(value: number): string {
  return Math.round(value).toString(16).padStart(2, '0');
}

export function mixThemeColor(base: string, accent: string, accentRatio: number): string {
  const baseRgb = parseHex(base);
  const accentRgb = parseHex(accent);
  const ratio = Math.min(1, Math.max(0, accentRatio));
  return `#${toHex(baseRgb.red + (accentRgb.red - baseRgb.red) * ratio)}${toHex(
    baseRgb.green + (accentRgb.green - baseRgb.green) * ratio,
  )}${toHex(baseRgb.blue + (accentRgb.blue - baseRgb.blue) * ratio)}`;
}

function luminance(hex: string): number {
  const { red, green, blue } = parseHex(hex);
  const linear = (byte: number) => {
    const channel = byte / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * linear(red) + 0.7152 * linear(green) + 0.0722 * linear(blue);
}

export function createAppThemePalette(
  color?: string,
  theme: ThemeId = DEFAULT_THEME,
): AppThemePalette {
  const preset = THEME_PRESETS[theme];
  const workspace = normalizeWorkspaceThemeColor(color);
  // Legacy workspaces store the original emerald hex even when no color was chosen.
  let accent: string = workspace === DEFAULT_WORKSPACE_THEME_COLOR ? preset.accent : workspace;
  const surface2 = mixThemeColor(preset.raised, accent, 0.03);
  const minLuminance = 4.5 * (luminance(surface2) + 0.05) - 0.05;
  while (luminance(accent) < minLuminance) {
    accent = mixThemeColor(accent, '#ffffff', 0.12);
  }
  const inset =
    workspace === DEFAULT_WORKSPACE_THEME_COLOR
      ? preset.inset
      : mixThemeColor(preset.inset, accent, 0.035);
  const surface1 = mixThemeColor(inset, preset.raised, 0.46);
  return {
    accent,
    surface0: mixThemeColor(inset, preset.raised, 0.2),
    surface1,
    surface2,
    surfaceRaised: preset.raised,
    surfaceInset: inset,
    sidebar: mixThemeColor(inset, preset.raised, 0.32),
    primarySoft: mixThemeColor(surface1, accent, 0.12),
    text: preset.text,
  };
}
