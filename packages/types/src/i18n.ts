export type AppLocale = 'en' | 'zh-TW' | 'zh-CN';

export const SUPPORTED_LOCALES: readonly AppLocale[] = ['en', 'zh-TW', 'zh-CN'] as const;

export const DEFAULT_LOCALE: AppLocale = 'en';

export interface LocaleOption {
  code: AppLocale;
  label: string;
  htmlLang: string;
}

export const LOCALE_OPTIONS: readonly LocaleOption[] = [
  { code: 'en', label: 'English', htmlLang: 'en' },
  { code: 'zh-TW', label: '中文(繁體)', htmlLang: 'zh-TW' },
  { code: 'zh-CN', label: '中文(简体)', htmlLang: 'zh-CN' },
] as const;

export function isSupportedLocale(value: unknown): value is AppLocale {
  return typeof value === 'string' && (SUPPORTED_LOCALES as readonly string[]).includes(value);
}

function matchSupportedLocale(input?: string | null): AppLocale | undefined {
  if (typeof input !== 'string') {
    return undefined;
  }
  const normalized = input.trim().replace(/_/g, '-').toLowerCase();
  if (!normalized) {
    return undefined;
  }

  if (normalized === 'en' || normalized.startsWith('en-')) {
    return 'en';
  }

  if (
    normalized === 'zh-tw' ||
    normalized === 'zh-hk' ||
    normalized === 'zh-mo' ||
    normalized === 'zh-hant' ||
    normalized.startsWith('zh-hant-')
  ) {
    return 'zh-TW';
  }

  if (
    normalized === 'zh-cn' ||
    normalized === 'zh-sg' ||
    normalized === 'zh-hans' ||
    normalized.startsWith('zh-hans-') ||
    normalized === 'zh'
  ) {
    return 'zh-CN';
  }

  return undefined;
}

export function normalizeLocale(
  input?: string | null,
  fallback: AppLocale = DEFAULT_LOCALE,
): AppLocale {
  return matchSupportedLocale(input) ?? fallback;
}

export function detectPreferredLocale(
  candidates: ReadonlyArray<string | null | undefined>,
  fallback: AppLocale = DEFAULT_LOCALE,
): AppLocale {
  for (const candidate of candidates) {
    if (typeof candidate !== 'string' || candidate.trim().length === 0) {
      continue;
    }
    const matched = matchSupportedLocale(candidate);
    if (matched) {
      return matched;
    }
  }
  return fallback;
}

export function parseAcceptLanguage(header?: string | null): string[] {
  if (typeof header !== 'string' || header.trim().length === 0) {
    return [];
  }

  const entries: Array<{ tag: string; q: number; index: number }> = [];
  const parts = header.split(',');

  for (let i = 0; i < parts.length; i++) {
    const rawPart = parts[i].trim();
    if (!rawPart) {
      continue;
    }

    const segments = rawPart.split(';');
    const tag = segments[0]?.trim() ?? '';
    if (!tag || tag === '*') {
      continue;
    }

    let q = 1;
    for (let j = 1; j < segments.length; j++) {
      const param = segments[j].trim();
      const match = /^q\s*=\s*(\d+(?:\.\d+)?|\.\d+)$/i.exec(param);
      if (match) {
        const parsedQ = Number.parseFloat(match[1]);
        if (Number.isFinite(parsedQ)) {
          q = parsedQ;
        }
        break;
      }
    }

    entries.push({ tag, q, index: i });
  }

  entries.sort((a, b) => {
    if (b.q !== a.q) {
      return b.q - a.q;
    }
    return a.index - b.index;
  });

  return entries.map((entry) => entry.tag);
}
