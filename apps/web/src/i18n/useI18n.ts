import { useCallback, useEffect } from 'react';
import { useAgentStore, useShallow } from '../store/useAgentStore.js';
import { setCurrentLocale, t } from './index.js';
import type { TranslationKey, TranslationParams } from './types.js';

export function useI18n() {
  const { locale, setLocale } = useAgentStore(
    useShallow((s) => ({
      locale: s.locale,
      setLocale: s.setLocale,
    })),
  );

  useEffect(() => {
    setCurrentLocale(locale);
  }, [locale]);

  const translate = useCallback(
    (key: TranslationKey, params?: TranslationParams) => t(key, params, locale),
    [locale],
  );

  return {
    locale,
    setLocale,
    t: translate,
  };
}
