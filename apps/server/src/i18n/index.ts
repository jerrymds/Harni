import type * as http from 'node:http';
import {
  DEFAULT_LOCALE,
  detectPreferredLocale,
  isSupportedLocale,
  parseAcceptLanguage,
  type AppLocale,
} from '@harni/types';
import type { DBService } from '../services/dbService.js';
import { en, type ServerMessageCatalog, type ServerMessageKey } from './en.js';
import { zhTW } from './zh-TW.js';
import { zhCN } from './zh-CN.js';

export type { ServerMessageCatalog, ServerMessageKey };

export const SERVER_MESSAGES: Record<AppLocale, ServerMessageCatalog> = {
  en,
  'zh-TW': zhTW,
  'zh-CN': zhCN,
};

function tryResolveLocaleCandidate(candidate: unknown): AppLocale | undefined {
  if (typeof candidate !== 'string') {
    return undefined;
  }
  const trimmed = candidate.trim();
  if (!trimmed) {
    return undefined;
  }
  if (isSupportedLocale(trimmed)) {
    return trimmed;
  }
  const withEnFallback = detectPreferredLocale([trimmed], 'en');
  const withTwFallback = detectPreferredLocale([trimmed], 'zh-TW');
  return withEnFallback === withTwFallback ? withEnFallback : undefined;
}

/**
 * Resolves the effective locale for an HTTP request.
 * Priority:
 * 1. `X-Harni-Locale` header
 * 2. `?lang=` query parameter
 * 3. DB `locale` setting
 * 4. `Accept-Language` header
 * 5. Fallback (`'en'`)
 */
export function resolveRequestLocale(
  req: http.IncomingMessage,
  url?: URL | null,
  dbService?: DBService,
): AppLocale {
  const headerVal = req.headers['x-harni-locale'];
  const rawHeader = typeof headerVal === 'string' ? headerVal : Array.isArray(headerVal) ? headerVal[0] : undefined;
  const fromHeader = tryResolveLocaleCandidate(rawHeader);
  if (fromHeader) {
    return fromHeader;
  }

  const fromQuery = tryResolveLocaleCandidate(url?.searchParams.get('lang'));
  if (fromQuery) {
    return fromQuery;
  }

  const fromDb = tryResolveLocaleCandidate(dbService?.getSetting('locale'));
  if (fromDb) {
    return fromDb;
  }

  const acceptLang = req.headers['accept-language'];
  if (typeof acceptLang === 'string' && acceptLang.trim()) {
    const parsed = parseAcceptLanguage(acceptLang);
    if (parsed.length > 0) {
      return detectPreferredLocale(parsed, DEFAULT_LOCALE);
    }
  }

  return DEFAULT_LOCALE;
}

/**
 * Looks up a localized server message and interpolates `{param}` placeholders.
 */
export function st(
  locale: AppLocale,
  key: ServerMessageKey,
  params?: Record<string, string | number>,
): string {
  const catalog = SERVER_MESSAGES[locale] ?? SERVER_MESSAGES.en;
  const template = catalog[key] ?? SERVER_MESSAGES.en[key];
  if (!params) {
    return template;
  }
  return template.replace(/\{(\w+)\}/g, (match, name: string) =>
    Object.prototype.hasOwnProperty.call(params, name) ? String(params[name]) : match,
  );
}
