import {
  DEFAULT_LOCALE,
  detectPreferredLocale,
  isSupportedLocale,
  LOCALE_OPTIONS,
  normalizeLocale,
  SUPPORTED_LOCALES,
  type AppLocale,
} from '@harni/types';
import enMessages from './locales/en/index.js';
import zhTwMessages from './locales/zh-TW/index.js';
import zhCnMessages from './locales/zh-CN/index.js';
import type { TranslationDictionary, TranslationKey, TranslationParams } from './types.js';

export const LOCALE_STORAGE_KEY = 'harni_web_locale';

export const dictionaries: Record<AppLocale, TranslationDictionary> = {
  en: enMessages,
  'zh-TW': zhTwMessages,
  'zh-CN': zhCnMessages,
};

export function detectBrowserLocale(): AppLocale {
  if (typeof navigator === 'undefined') {
    return DEFAULT_LOCALE;
  }

  const candidates: Array<string | null | undefined> = [];
  if (Array.isArray(navigator.languages)) {
    candidates.push(...navigator.languages);
  }
  if (typeof navigator.language === 'string' && navigator.language.trim().length > 0) {
    candidates.push(navigator.language);
  }

  return detectPreferredLocale(candidates, 'en');
}

export function getInitialLocale(): AppLocale {
  try {
    if (typeof localStorage !== 'undefined') {
      const saved = localStorage.getItem(LOCALE_STORAGE_KEY);
      if (isSupportedLocale(saved)) {
        return saved;
      }
    }
  } catch {
    // Ignore storage access errors in restricted environments
  }
  return detectBrowserLocale();
}

let currentLocale: AppLocale = getInitialLocale();

export function getCurrentLocale(): AppLocale {
  return currentLocale;
}

export function setCurrentLocale(locale: AppLocale): AppLocale {
  const normalized = normalizeLocale(locale, DEFAULT_LOCALE);
  currentLocale = normalized;
  return normalized;
}

function resolveTranslationValue(dict: TranslationDictionary, key: string): string | undefined {
  const segments = key.split('.');
  let cursor: unknown = dict;
  for (const segment of segments) {
    if (!cursor || typeof cursor !== 'object') {
      return undefined;
    }
    cursor = (cursor as Record<string, unknown>)[segment];
  }
  return typeof cursor === 'string' ? cursor : undefined;
}

export function t(
  key: TranslationKey,
  params?: TranslationParams,
  localeOverride?: AppLocale,
): string {
  const targetLocale = localeOverride ?? currentLocale;
  const dict = dictionaries[targetLocale] ?? dictionaries[DEFAULT_LOCALE];
  const template =
    resolveTranslationValue(dict, key) ??
    resolveTranslationValue(dictionaries[DEFAULT_LOCALE], key) ??
    key;

  if (!params) {
    return template;
  }

  return template.replace(/\{([a-zA-Z0-9_]+)\}/g, (match, paramKey: string) => {
    if (Object.prototype.hasOwnProperty.call(params, paramKey)) {
      return String(params[paramKey]);
    }
    return match;
  });
}

export function applyDocumentLocale(locale: AppLocale): void {
  if (typeof document === 'undefined') {
    return;
  }
  if (document.documentElement) {
    document.documentElement.lang = locale;
  }
  document.title = t('common.appTitle', undefined, locale);
}

export {
  DEFAULT_LOCALE,
  detectPreferredLocale,
  isSupportedLocale,
  LOCALE_OPTIONS,
  normalizeLocale,
  SUPPORTED_LOCALES,
};
export type { AppLocale, TranslationDictionary, TranslationKey, TranslationParams };
