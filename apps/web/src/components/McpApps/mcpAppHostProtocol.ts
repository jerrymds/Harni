import type { AppLocale } from '@harni/types';

export type McpAppSurface = 'inline' | 'aux_pane' | 'global';

export interface McpAppHostContext {
  theme: 'light' | 'dark';
  platform: 'web';
  displayMode: 'inline';
  locale: string;
  timeZone: string;
  styles: {
    variables: Record<string, string>;
  };
  containerDimensions?: {
    maxHeight: number;
  };
}

export interface McpAppHostCapabilities {
  serverTools: Record<string, never>;
  openLinks: Record<string, never>;
  logging: Record<string, never>;
  message?: Record<string, never>;
}

interface ThemePaletteTokens {
  isDark: boolean;
  bgPrimary: string;
  bgSecondary: string;
  bgTertiary: string;
  bgInverse: string;
  bgDisabled: string;
  textPrimary: string;
  textSecondary: string;
  textTertiary: string;
  textInverse: string;
  textDisabled: string;
  borderPrimary: string;
  borderSecondary: string;
  borderInverse: string;
  ringPrimary: string;
}

const THEME_PALETTES: Record<string, ThemePaletteTokens> = {
  slate: {
    isDark: false,
    bgPrimary: '#ffffff',
    bgSecondary: '#f8fafc',
    bgTertiary: '#f1f5f9',
    bgInverse: '#1e293b',
    bgDisabled: '#e2e8f0',
    textPrimary: '#334155',
    textSecondary: '#64748b',
    textTertiary: '#94a3b8',
    textInverse: '#f8fafc',
    textDisabled: '#94a3b8',
    borderPrimary: '#cbd5e1',
    borderSecondary: '#e2e8f0',
    borderInverse: '#475569',
    ringPrimary: '#475569',
  },
  lavender: {
    isDark: false,
    bgPrimary: '#ffffff',
    bgSecondary: '#fdfcff',
    bgTertiary: '#f9f7fe',
    bgInverse: '#334155',
    bgDisabled: '#f1eef9',
    textPrimary: '#334155',
    textSecondary: '#64748b',
    textTertiary: '#94a3b8',
    textInverse: '#fdfcff',
    textDisabled: '#94a3b8',
    borderPrimary: '#e4def5',
    borderSecondary: '#f1eef9',
    borderInverse: '#6d5cb8',
    ringPrimary: '#b2a8e6',
  },
  grass: {
    isDark: false,
    bgPrimary: '#ffffff',
    bgSecondary: '#fafdfb',
    bgTertiary: '#f4faf7',
    bgInverse: '#334155',
    bgDisabled: '#e8f3ed',
    textPrimary: '#334155',
    textSecondary: '#64748b',
    textTertiary: '#94a3b8',
    textInverse: '#fafdfb',
    textDisabled: '#94a3b8',
    borderPrimary: '#d6e8df',
    borderSecondary: '#e8f3ed',
    borderInverse: '#2f7e66',
    ringPrimary: '#7ac3aa',
  },
  khaki: {
    isDark: false,
    bgPrimary: '#ffffff',
    bgSecondary: '#fffffc',
    bgTertiary: '#fefdf6',
    bgInverse: '#334155',
    bgDisabled: '#f7f3e7',
    textPrimary: '#334155',
    textSecondary: '#64748b',
    textTertiary: '#94a3b8',
    textInverse: '#fffffc',
    textDisabled: '#94a3b8',
    borderPrimary: '#efe7d3',
    borderSecondary: '#f7f3e7',
    borderInverse: '#9a6520',
    ringPrimary: '#e2b272',
  },
  indigo: {
    isDark: false,
    bgPrimary: '#ffffff',
    bgSecondary: '#f9fbfe',
    bgTertiary: '#f3f7fc',
    bgInverse: '#334155',
    bgDisabled: '#e8eff7',
    textPrimary: '#334155',
    textSecondary: '#64748b',
    textTertiary: '#94a3b8',
    textInverse: '#f9fbfe',
    textDisabled: '#94a3b8',
    borderPrimary: '#d5e3f3',
    borderSecondary: '#e8eff7',
    borderInverse: '#3a66b7',
    ringPrimary: '#7da4e8',
  },
  dark: {
    isDark: true,
    bgPrimary: '#0f172a',
    bgSecondary: '#1e293b',
    bgTertiary: '#334155',
    bgInverse: '#f8fafc',
    bgDisabled: '#1e293b',
    textPrimary: '#f8fafc',
    textSecondary: '#cbd5e1',
    textTertiary: '#94a3b8',
    textInverse: '#0f172a',
    textDisabled: '#64748b',
    borderPrimary: '#475569',
    borderSecondary: '#334155',
    borderInverse: '#cbd5e1',
    ringPrimary: '#38bdf8',
  },
};

export function isDarkTheme(theme: string): boolean {
  return theme === 'dark' || theme === 'charcoal';
}

function resolvePalette(theme: string): ThemePaletteTokens {
  if (isDarkTheme(theme)) return THEME_PALETTES.dark!;
  return THEME_PALETTES[theme] ?? THEME_PALETTES.slate!;
}

/** Map Harni's active theme to standard SEP-1865 MCP Apps CSS custom properties. */
export function buildMcpAppHostStyleVariables(theme: string): Record<string, string> {
  const p = resolvePalette(theme);
  const dark = p.isDark;

  return {
    '--color-background-primary': p.bgPrimary,
    '--color-background-secondary': p.bgSecondary,
    '--color-background-tertiary': p.bgTertiary,
    '--color-background-inverse': p.bgInverse,
    '--color-background-disabled': p.bgDisabled,
    '--color-background-info': dark ? 'rgba(56, 189, 248, 0.16)' : '#eff6ff',
    '--color-background-danger': dark ? 'rgba(244, 63, 94, 0.16)' : '#fff1f2',
    '--color-background-success': dark ? 'rgba(16, 185, 129, 0.16)' : '#ecfdf5',
    '--color-background-warning': dark ? 'rgba(245, 158, 11, 0.16)' : '#fffbeb',

    '--color-text-primary': p.textPrimary,
    '--color-text-secondary': p.textSecondary,
    '--color-text-tertiary': p.textTertiary,
    '--color-text-inverse': p.textInverse,
    '--color-text-disabled': p.textDisabled,
    '--color-text-info': dark ? '#7dd3fc' : '#0369a1',
    '--color-text-danger': dark ? '#fda4af' : '#be123c',
    '--color-text-success': dark ? '#6ee7b7' : '#047857',
    '--color-text-warning': dark ? '#fcd34d' : '#b45309',

    '--color-border-primary': p.borderPrimary,
    '--color-border-secondary': p.borderSecondary,
    '--color-border-inverse': p.borderInverse,
    '--color-border-info': dark ? 'rgba(56, 189, 248, 0.45)' : '#bae6fd',
    '--color-border-danger': dark ? 'rgba(244, 63, 94, 0.45)' : '#fecdd3',
    '--color-border-success': dark ? 'rgba(16, 185, 129, 0.45)' : '#a7f3d0',
    '--color-border-warning': dark ? 'rgba(245, 158, 11, 0.45)' : '#fde68a',

    '--color-ring-primary': p.ringPrimary,
    '--color-ring-info': dark ? '#38bdf8' : '#0284c7',
    '--color-ring-danger': dark ? '#fb7185' : '#e11d48',
    '--color-ring-success': dark ? '#34d399' : '#059669',
    '--color-ring-warning': dark ? '#fbbf24' : '#d97706',

    '--font-sans': 'Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
    '--font-mono': '"Fira Code", "JetBrains Mono", Consolas, monospace',
  };
}

/** Build the `hostCapabilities` object advertised during `ui/initialize`. */
export function buildMcpAppHostCapabilities(surface: McpAppSurface): McpAppHostCapabilities {
  const caps: McpAppHostCapabilities = {
    serverTools: {},
    openLinks: {},
    logging: {},
  };
  if (surface === 'inline' || surface === 'aux_pane') {
    caps.message = {};
  }
  return caps;
}

/** Build the `hostContext` payload for `ui/initialize` and `host-context-changed`. */
export function buildMcpAppHostContext(options: {
  theme: string;
  locale: AppLocale | string;
  surface: McpAppSurface;
  scrollable?: boolean;
}): McpAppHostContext {
  let timeZone = 'UTC';
  try {
    timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    timeZone = 'UTC';
  }

  const context: McpAppHostContext = {
    theme: isDarkTheme(options.theme) ? 'dark' : 'light',
    platform: 'web',
    displayMode: 'inline',
    locale: options.locale || 'en',
    timeZone,
    styles: {
      variables: buildMcpAppHostStyleVariables(options.theme),
    },
  };

  if (options.surface === 'inline') {
    context.containerDimensions = {
      maxHeight: options.scrollable === false ? 10000 : 800,
    };
  }

  return context;
}

/** Extract plain text content from a `ui/message` JSON-RPC params payload. */
export function extractTextFromUiMessage(params: unknown): string {
  if (!params || typeof params !== 'object') return '';
  const record = params as { content?: unknown };
  if (typeof record.content === 'string') {
    return record.content.trim();
  }
  if (!Array.isArray(record.content)) return '';

  const parts: string[] = [];
  for (const item of record.content) {
    if (!item || typeof item !== 'object') continue;
    const block = item as { type?: unknown; text?: unknown };
    if (block.type === 'text' && typeof block.text === 'string' && block.text.trim().length > 0) {
      parts.push(block.text.trim());
    }
  }
  return parts.join('\n');
}

/** Convert a `file://` URI into a local filesystem path (handles Windows drive letters and POSIX). */
export function parseFileUriToPath(uri: string): string | null {
  if (typeof uri !== 'string' || !uri.trim()) return null;
  let parsed: URL;
  try {
    parsed = new URL(uri.trim());
  } catch {
    return null;
  }
  if (parsed.protocol !== 'file:') return null;

  let pathname: string;
  try {
    pathname = decodeURIComponent(parsed.pathname);
  } catch {
    return null;
  }
  if (!pathname || pathname.includes('\0')) return null;

  // Strip leading slash on Windows drive paths like `/D:/Work/file.ts` -> `D:/Work/file.ts`
  if (/^\/[A-Za-z]:[\\/]/.test(pathname)) {
    return pathname.slice(1);
  }
  return pathname;
}

/** Strictly allow only `http:` and `https:` external links. */
export function isSafeExternalHttpUrl(rawUrl: string): boolean {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return false;
  try {
    const parsed = new URL(rawUrl.trim());
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}
