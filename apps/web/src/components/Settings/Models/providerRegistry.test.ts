import { describe, it, expect } from 'vitest';
import {
  BUILTIN_PROVIDERS,
  getProviderConfig,
  resolveAllProviders,
} from './providerRegistry.js';

describe('providerRegistry', () => {
  it('places Google Antigravity first and Gemini API directly below it without Cline', () => {
    expect(BUILTIN_PROVIDERS[0]?.id).toBe('antigravity');
    expect(BUILTIN_PROVIDERS[1]?.id).toBe('gemini');
    expect(BUILTIN_PROVIDERS[1]?.name).toBe('Gemini API');
    expect(BUILTIN_PROVIDERS[1]?.protocol).toBe('openai-compatible');
    expect(BUILTIN_PROVIDERS[1]?.defaultBaseUrl).toBe(
      'https://generativelanguage.googleapis.com/v1beta/openai',
    );
    expect(BUILTIN_PROVIDERS[1]?.defaultModel).toBe('gemini-2.5-flash');
    expect(BUILTIN_PROVIDERS[1]?.requiresApiKey).toBe(true);
    expect(BUILTIN_PROVIDERS[1]?.category).toBe('official');
    expect(BUILTIN_PROVIDERS.some((p) => p.id === 'cline')).toBe(false);
  });

  it('resolves Gemini API config via getProviderConfig and resolveAllProviders', () => {
    const all = resolveAllProviders();
    expect(all[0]?.id).toBe('antigravity');
    expect(all[1]?.id).toBe('gemini');

    const geminiConfig = getProviderConfig('gemini');
    expect(geminiConfig.name).toBe('Gemini API');
    expect(geminiConfig.defaultModel).toBe('gemini-2.5-flash');
    expect(geminiConfig.isBuiltin).toBe(true);
  });
});
