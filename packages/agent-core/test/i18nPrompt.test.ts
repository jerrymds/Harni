import { describe, it, expect } from 'vitest';
import {
  DEFAULT_LOCALE,
  LOCALE_OPTIONS,
  SUPPORTED_LOCALES,
  SystemPromptBuilder,
  detectPreferredLocale,
  isSupportedLocale,
  normalizeLocale,
  parseAcceptLanguage,
} from '../src/index.js';

describe('@harni/types i18n helpers', () => {
  it('exposes supported locales, default locale, and locale options', () => {
    expect(SUPPORTED_LOCALES).toEqual(['en', 'zh-TW', 'zh-CN']);
    expect(DEFAULT_LOCALE).toBe('en');
    expect(LOCALE_OPTIONS).toEqual([
      { code: 'en', label: 'English', htmlLang: 'en' },
      { code: 'zh-TW', label: '中文(繁體)', htmlLang: 'zh-TW' },
      { code: 'zh-CN', label: '中文(简体)', htmlLang: 'zh-CN' },
    ]);
  });

  it('validates supported locales with isSupportedLocale', () => {
    expect(isSupportedLocale('en')).toBe(true);
    expect(isSupportedLocale('zh-TW')).toBe(true);
    expect(isSupportedLocale('zh-CN')).toBe(true);

    expect(isSupportedLocale('zh-tw')).toBe(false);
    expect(isSupportedLocale('ja-JP')).toBe(false);
    expect(isSupportedLocale('')).toBe(false);
    expect(isSupportedLocale(null)).toBe(false);
    expect(isSupportedLocale(undefined)).toBe(false);
    expect(isSupportedLocale(123)).toBe(false);
  });

  it('normalizes locale variants and falls back cleanly', () => {
    expect(normalizeLocale('en')).toBe('en');
    expect(normalizeLocale('en-US')).toBe('en');
    expect(normalizeLocale('en_GB')).toBe('en');
    expect(normalizeLocale('  EN-au  ')).toBe('en');

    expect(normalizeLocale('zh-TW')).toBe('zh-TW');
    expect(normalizeLocale('zh_TW')).toBe('zh-TW');
    expect(normalizeLocale('zh-Hant')).toBe('zh-TW');
    expect(normalizeLocale('zh-Hant-TW')).toBe('zh-TW');
    expect(normalizeLocale('zh-HK')).toBe('zh-TW');
    expect(normalizeLocale('zh-MO')).toBe('zh-TW');

    expect(normalizeLocale('zh-CN')).toBe('zh-CN');
    expect(normalizeLocale('zh_CN')).toBe('zh-CN');
    expect(normalizeLocale('zh-SG')).toBe('zh-CN');
    expect(normalizeLocale('zh-Hans')).toBe('zh-CN');
    expect(normalizeLocale('zh-Hans-CN')).toBe('zh-CN');
    expect(normalizeLocale('zh')).toBe('zh-CN');

    expect(normalizeLocale('ja-JP')).toBe('en');
    expect(normalizeLocale('')).toBe('en');
    expect(normalizeLocale(null)).toBe('en');
    expect(normalizeLocale(undefined)).toBe('en');
    expect(normalizeLocale('fr-FR', 'zh-TW')).toBe('zh-TW');
  });

  it('detects first matching candidate without prematurely falling back', () => {
    expect(detectPreferredLocale(['ja-JP', 'zh-Hant-TW', 'en-US'])).toBe('zh-TW');
    expect(detectPreferredLocale([null, undefined, '  ', 'fr-FR', 'zh-SG'])).toBe('zh-CN');
    expect(detectPreferredLocale(['de-DE', 'en-GB', 'zh-TW'])).toBe('en');
    expect(detectPreferredLocale(['ja-JP', 'ko-KR'])).toBe('en');
    expect(detectPreferredLocale([null, undefined, ''])).toBe('en');
    expect(detectPreferredLocale(['ja-JP'], 'zh-CN')).toBe('zh-CN');
  });

  it('parses Accept-Language headers sorted by quality descending', () => {
    expect(parseAcceptLanguage('zh-TW,zh;q=0.9,en;q=0.8')).toEqual(['zh-TW', 'zh', 'en']);
    expect(parseAcceptLanguage('en;q=0.7, *, zh-CN;q=0.9, ja-JP')).toEqual([
      'ja-JP',
      'zh-CN',
      'en',
    ]);
    expect(parseAcceptLanguage('fr-FR;q=0.8, zh-HK;q=0.8, en-US;q=0.8')).toEqual([
      'fr-FR',
      'zh-HK',
      'en-US',
    ]);
    expect(parseAcceptLanguage('*')).toEqual([]);
    expect(parseAcceptLanguage('')).toEqual([]);
    expect(parseAcceptLanguage(null)).toEqual([]);
    expect(parseAcceptLanguage(undefined)).toEqual([]);
  });
});

describe('SystemPromptBuilder i18n', () => {
  it('omits RESPONSE LANGUAGE section and preserves legacy Traditional Chinese example when locale is omitted', () => {
    const prompt = SystemPromptBuilder.build({
      workspaceRoot: '/workspace/project',
      mode: 'code',
    });

    expect(prompt).not.toContain('==== RESPONSE LANGUAGE ====');
    expect(prompt).toContain('已完成調研並制定實作與測試計劃，請確認是否批准執行？');
  });

  it('injects English response language instructions and English ask_question example for locale "en"', () => {
    const prompt = SystemPromptBuilder.build({
      workspaceRoot: '/workspace/project',
      mode: 'code',
      locale: 'en',
    });

    expect(prompt).toContain('==== RESPONSE LANGUAGE ====');
    expect(prompt).toContain('Respond by default in clear, natural English');
    expect(prompt).toContain('Keep code identifiers, file paths, and command names exact.');
    expect(prompt).toContain(
      'Research and implementation/verification plan are ready. Do you approve proceeding with execution?',
    );
    expect(prompt).toContain('"(Recommended) Proceed with Plan"');
  });

  it('injects Traditional Chinese response language instructions and TW ask_question example for locale "zh-TW"', () => {
    const prompt = SystemPromptBuilder.build({
      workspaceRoot: '/workspace/project',
      mode: 'code',
      locale: 'zh-TW',
    });

    expect(prompt).toContain('==== RESPONSE LANGUAGE ====');
    expect(prompt).toContain('Traditional Chinese (繁體中文，台灣慣用技術術語)');
    expect(prompt).toContain('Keep code identifiers, file paths, and command names exact.');
    expect(prompt).toContain('已完成調研並制定實作與測試計劃，請確認是否批准執行？');
    expect(prompt).toContain('"(Recommended) 批准執行 (Proceed with Plan)"');
  });

  it('injects Simplified Chinese response language instructions and CN ask_question example for locale "zh-CN"', () => {
    const prompt = SystemPromptBuilder.build({
      workspaceRoot: '/workspace/project',
      mode: 'code',
      locale: 'zh-CN',
    });

    expect(prompt).toContain('==== RESPONSE LANGUAGE ====');
    expect(prompt).toContain('Simplified Chinese (简体中文，中国大陆常用技术术语)');
    expect(prompt).toContain('Keep code identifiers, file paths, and command names exact.');
    expect(prompt).toContain('已完成调研并制定实现与测试计划，请确认是否批准执行？');
    expect(prompt).toContain('"(Recommended) 批准执行 (Proceed with Plan)"');
  });
});
