/**
 * Canonical canvas theme registry — single source of truth for every layer
 * that validates, stores, or renders a theme name (client shell, HTML
 * surfaces, json-render viewer, CLI/env plumbing, persistence).
 *
 * Adding a theme: add the name here, author its variable blocks in
 * src/client/theme/global.css AND src/client/theme/surface-theme.css (guarded
 * by tests/unit/surface-theme-tokens.test.ts), and give it meta below. The
 * theme picker, server validation, and surface documents pick it up from this
 * list.
 */

export const CANVAS_THEMES = [
  'harbor',
  'daylight',
  'high-contrast',
  'midnight',
  'sepia',
  'arctic',
  'ember',
  'forest',
  'volt',
] as const;

export type CanvasThemeName = (typeof CANVAS_THEMES)[number];

export function isCanvasTheme(value: unknown): value is CanvasThemeName {
  return typeof value === 'string' && (CANVAS_THEMES as readonly string[]).includes(value);
}

export function normalizeCanvasThemeName(value: unknown, fallback: CanvasThemeName = 'harbor'): CanvasThemeName {
  return isCanvasTheme(value) ? value : fallback;
}

export interface CanvasThemeMeta {
  /** Human label shown in the theme picker. */
  label: string;
  /** Whether embedded viewers that only know dark/light should treat it as light. */
  scheme: 'dark' | 'light';
  /** Picker swatch colors — MUST match --c-bg / --c-accent in global.css. */
  swatchBg: string;
  swatchAccent: string;
}

export const CANVAS_THEME_META: Record<CanvasThemeName, CanvasThemeMeta> = {
  harbor: { label: 'Harbor', scheme: 'dark', swatchBg: '#081524', swatchAccent: '#4BBCFF' },
  daylight: { label: 'Daylight', scheme: 'light', swatchBg: '#F6F7F9', swatchAccent: '#1A7ABF' },
  'high-contrast': { label: 'High contrast', scheme: 'dark', swatchBg: '#000000', swatchAccent: '#00ffff' },
  midnight: { label: 'Midnight', scheme: 'dark', swatchBg: '#0A0D1C', swatchAccent: '#8B96FF' },
  sepia: { label: 'Sepia', scheme: 'light', swatchBg: '#F2E7D5', swatchAccent: '#B4632C' },
  arctic: { label: 'Arctic', scheme: 'dark', swatchBg: '#20242E', swatchAccent: '#7FC8DE' },
  ember: { label: 'Ember', scheme: 'dark', swatchBg: '#0B0B0C', swatchAccent: '#F34E1C' },
  forest: { label: 'Forest', scheme: 'dark', swatchBg: '#0C1712', swatchAccent: '#5CCF8F' },
  volt: { label: 'Volt', scheme: 'dark', swatchBg: '#0B0D0B', swatchAccent: '#DFDFC1' },
};

/** Collapse a theme to the dark/light scheme embedded dark|light-only viewers understand. */
export function canvasThemeScheme(value: unknown): 'dark' | 'light' {
  return CANVAS_THEME_META[normalizeCanvasThemeName(value)].scheme;
}

/** The workbench tab follows its theme; the standalone icon follows browser chrome. */
export function canvasFaviconSvg(theme?: CanvasThemeName): string {
  const palette = theme && CANVAS_THEME_META[theme];
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" color="${palette?.swatchAccent ?? '#eff0f1'}">
  ${palette ? '' : '<style>@media (prefers-color-scheme: dark) { svg { color: #292c2f } .tile { fill: #eff0f1 } }</style>'}
  <rect class="tile" width="64" height="64" rx="14" fill="${palette?.swatchBg ?? '#292c2f'}"/>
  <g fill="none" stroke="currentColor" stroke-width="4">
    <rect x="6" y="6" width="52" height="52" rx="8" opacity="0.80"/>
    <rect x="14" y="14" width="36" height="36" rx="6" opacity="0.92"/>
    <rect x="22" y="22" width="20" height="20" rx="4"/>
  </g>
  <rect x="28" y="28" width="8" height="8" rx="1" fill="currentColor"/>
</svg>`;
}
