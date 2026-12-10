import type { LLMProviderConfig } from '@harni/types';
import { t } from '../../../i18n/index.js';

/**
 * Built-in core providers shipped by default.
 * Adding or extending providers no longer requires hardcoding UI branches:
 * any entry in BUILTIN_PROVIDERS, PROVIDER_PRESETS, or user-added customProviders
 * is automatically rendered in the Settings Master-Detail panel and Header selector.
 */
export function getBuiltinProviders(): LLMProviderConfig[] {
  return [
    {
      id: 'antigravity',
      name: t('models.providers.builtin.antigravity.name'),
      icon: '🌌',
      description: t('models.providers.builtin.antigravity.description'),
      protocol: 'antigravity',
      defaultBaseUrl: 'agy://acp',
      defaultModel: 'gemini-3.8-flash',
      requiresApiKey: false,
      isBuiltin: true,
      enabled: true,
      badge: t('models.providers.builtin.antigravity.badge'),
      category: 'official',
    },
    {
      id: 'gemini',
      name: t('models.providers.builtin.gemini.name'),
      icon: '✨',
      description: t('models.providers.builtin.gemini.description'),
      protocol: 'openai-compatible',
      defaultBaseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
      defaultModel: 'gemini-2.5-flash',
      apiKeyPlaceholder: t('models.providers.builtin.gemini.apiKeyPlaceholder'),
      requiresApiKey: true,
      isBuiltin: true,
      enabled: true,
      badge: t('models.providers.builtin.gemini.badge'),
      category: 'official',
      docUrl: 'https://aistudio.google.com/apikey',
    },
    {
      id: 'anthropic',
      name: t('models.providers.builtin.anthropic.name'),
      icon: '🧠',
      description: t('models.providers.builtin.anthropic.description'),
      protocol: 'anthropic',
      defaultBaseUrl: 'https://api.anthropic.com/v1',
      defaultModel: 'claude-3-5-sonnet-20241022',
      apiKeyPlaceholder: t('models.providers.builtin.anthropic.apiKeyPlaceholder'),
      requiresApiKey: true,
      isBuiltin: true,
      enabled: true,
      badge: t('models.providers.builtin.anthropic.badge'),
      category: 'official',
    },
    {
      id: 'openai',
      name: t('models.providers.builtin.openai.name'),
      icon: '🤖',
      description: t('models.providers.builtin.openai.description'),
      protocol: 'openai-compatible',
      defaultBaseUrl: 'https://api.openai.com/v1',
      defaultModel: 'gpt-5.6-sol',
      apiKeyPlaceholder: t('models.providers.builtin.openai.apiKeyPlaceholder'),
      requiresApiKey: true,
      isBuiltin: true,
      enabled: true,
      badge: t('models.providers.builtin.openai.badge'),
      category: 'official',
    },
    {
      id: 'openrouter',
      name: t('models.providers.builtin.openrouter.name'),
      icon: '🌐',
      description: t('models.providers.builtin.openrouter.description'),
      protocol: 'openai-compatible',
      defaultBaseUrl: 'https://openrouter.ai/api/v1',
      defaultModel: 'anthropic/claude-3.5-sonnet',
      apiKeyPlaceholder: t('models.providers.builtin.openrouter.apiKeyPlaceholder'),
      requiresApiKey: true,
      isBuiltin: true,
      enabled: true,
      badge: t('models.providers.builtin.openrouter.badge'),
      category: 'aggregator',
    },
    {
      id: 'opencode',
      name: t('models.providers.builtin.opencode.name'),
      icon: '💻',
      description: t('models.providers.builtin.opencode.description'),
      protocol: 'openai-compatible',
      defaultBaseUrl: 'https://opencode.ai/zen/v1',
      defaultModel: 'claude-fable-5',
      apiKeyPlaceholder: t('models.providers.builtin.opencode.apiKeyPlaceholder'),
      requiresApiKey: true,
      isBuiltin: true,
      enabled: true,
      badge: t('models.providers.builtin.opencode.badge'),
      category: 'aggregator',
    },
    {
      id: 'ollama',
      name: t('models.providers.builtin.ollama.name'),
      icon: '🦙',
      description: t('models.providers.builtin.ollama.description'),
      protocol: 'ollama',
      defaultBaseUrl: 'http://localhost:11434',
      defaultModel: 'llama3.3',
      apiKeyPlaceholder: t('models.providers.builtin.ollama.apiKeyPlaceholder'),
      requiresApiKey: false,
      isBuiltin: true,
      enabled: true,
      badge: t('models.providers.builtin.ollama.badge'),
      category: 'local',
    },
    {
      id: 'custom',
      name: t('models.providers.builtin.custom.name'),
      icon: '🛠️',
      description: t('models.providers.builtin.custom.description'),
      protocol: 'openai-compatible',
      defaultBaseUrl: 'http://localhost:8000/v1',
      defaultModel: 'custom-model',
      apiKeyPlaceholder: t('models.providers.builtin.custom.apiKeyPlaceholder'),
      requiresApiKey: false,
      isBuiltin: true,
      enabled: true,
      badge: t('models.providers.builtin.custom.badge'),
      category: 'custom',
    },
  ];
}

export const BUILTIN_PROVIDERS: LLMProviderConfig[] = getBuiltinProviders();

/**
 * One-click Provider Preset Marketplace templates.
 * Users can add any of these to their provider list in 1 click without touching code,
 * or developers can drop new presets here as pure data.
 */
export function getProviderPresets(): LLMProviderConfig[] {
  return [
    {
      id: 'deepseek',
      name: t('models.providers.presets.deepseek.name'),
      icon: '🐋',
      description: t('models.providers.presets.deepseek.description'),
      protocol: 'openai-compatible',
      defaultBaseUrl: 'https://api.deepseek.com/v1',
      defaultModel: 'deepseek-chat',
      apiKeyPlaceholder: t('models.providers.presets.deepseek.apiKeyPlaceholder'),
      requiresApiKey: true,
      badge: t('models.providers.presets.deepseek.badge'),
      category: 'cloud',
      docUrl: 'https://platform.deepseek.com/api_keys',
    },
    {
      id: 'groq',
      name: t('models.providers.presets.groq.name'),
      icon: '🚀',
      description: t('models.providers.presets.groq.description'),
      protocol: 'openai-compatible',
      defaultBaseUrl: 'https://api.groq.com/openai/v1',
      defaultModel: 'llama-3.3-70b-versatile',
      apiKeyPlaceholder: t('models.providers.presets.groq.apiKeyPlaceholder'),
      requiresApiKey: true,
      badge: t('models.providers.presets.groq.badge'),
      category: 'cloud',
      docUrl: 'https://console.groq.com/keys',
    },
    {
      id: 'xai',
      name: t('models.providers.presets.xai.name'),
      icon: '✖️',
      description: t('models.providers.presets.xai.description'),
      protocol: 'openai-compatible',
      defaultBaseUrl: 'https://api.x.ai/v1',
      defaultModel: 'grok-3-beta',
      apiKeyPlaceholder: t('models.providers.presets.xai.apiKeyPlaceholder'),
      requiresApiKey: true,
      badge: t('models.providers.presets.xai.badge'),
      category: 'cloud',
      docUrl: 'https://console.x.ai',
    },
    {
      id: 'siliconflow',
      name: t('models.providers.presets.siliconflow.name'),
      icon: '💧',
      description: t('models.providers.presets.siliconflow.description'),
      protocol: 'openai-compatible',
      defaultBaseUrl: 'https://api.siliconflow.cn/v1',
      defaultModel: 'deepseek-ai/DeepSeek-V3',
      apiKeyPlaceholder: t('models.providers.presets.siliconflow.apiKeyPlaceholder'),
      requiresApiKey: true,
      badge: t('models.providers.presets.siliconflow.badge'),
      category: 'aggregator',
      docUrl: 'https://cloud.siliconflow.cn',
    },
    {
      id: 'together',
      name: t('models.providers.presets.together.name'),
      icon: '🤝',
      description: t('models.providers.presets.together.description'),
      protocol: 'openai-compatible',
      defaultBaseUrl: 'https://api.together.xyz/v1',
      defaultModel: 'meta-llama/Llama-3.3-70B-Instruct-Turbo',
      apiKeyPlaceholder: t('models.providers.presets.together.apiKeyPlaceholder'),
      requiresApiKey: true,
      badge: t('models.providers.presets.together.badge'),
      category: 'cloud',
      docUrl: 'https://api.together.xyz',
    },
    {
      id: 'mistral',
      name: t('models.providers.presets.mistral.name'),
      icon: '🌪️',
      description: t('models.providers.presets.mistral.description'),
      protocol: 'openai-compatible',
      defaultBaseUrl: 'https://api.mistral.ai/v1',
      defaultModel: 'codestral-latest',
      apiKeyPlaceholder: t('models.providers.presets.mistral.apiKeyPlaceholder'),
      requiresApiKey: true,
      badge: t('models.providers.presets.mistral.badge'),
      category: 'cloud',
      docUrl: 'https://console.mistral.ai',
    },
    {
      id: 'fireworks',
      name: t('models.providers.presets.fireworks.name'),
      icon: '🎆',
      description: t('models.providers.presets.fireworks.description'),
      protocol: 'openai-compatible',
      defaultBaseUrl: 'https://api.fireworks.ai/inference/v1',
      defaultModel: 'accounts/fireworks/models/deepseek-v3',
      apiKeyPlaceholder: t('models.providers.presets.fireworks.apiKeyPlaceholder'),
      requiresApiKey: true,
      badge: t('models.providers.presets.fireworks.badge'),
      category: 'cloud',
      docUrl: 'https://fireworks.ai',
    },
    {
      id: 'cerebras',
      name: t('models.providers.presets.cerebras.name'),
      icon: '🔥',
      description: t('models.providers.presets.cerebras.description'),
      protocol: 'openai-compatible',
      defaultBaseUrl: 'https://api.cerebras.ai/v1',
      defaultModel: 'llama-3.3-70b',
      apiKeyPlaceholder: t('models.providers.presets.cerebras.apiKeyPlaceholder'),
      requiresApiKey: true,
      badge: t('models.providers.presets.cerebras.badge'),
      category: 'cloud',
      docUrl: 'https://cloud.cerebras.ai',
    },
    {
      id: 'lmstudio',
      name: t('models.providers.presets.lmstudio.name'),
      icon: '🖥️',
      description: t('models.providers.presets.lmstudio.description'),
      protocol: 'openai-compatible',
      defaultBaseUrl: 'http://localhost:1234/v1',
      defaultModel: 'local-model',
      apiKeyPlaceholder: t('models.providers.presets.lmstudio.apiKeyPlaceholder'),
      requiresApiKey: false,
      badge: t('models.providers.presets.lmstudio.badge'),
      category: 'local',
    },
    {
      id: 'vllm',
      name: t('models.providers.presets.vllm.name'),
      icon: '⚙️',
      description: t('models.providers.presets.vllm.description'),
      protocol: 'openai-compatible',
      defaultBaseUrl: 'http://localhost:8000/v1',
      defaultModel: 'default-model',
      apiKeyPlaceholder: t('models.providers.presets.vllm.apiKeyPlaceholder'),
      requiresApiKey: false,
      badge: t('models.providers.presets.vllm.badge'),
      category: 'local',
    },
  ];
}

export const PROVIDER_PRESETS: LLMProviderConfig[] = getProviderPresets();

/**
 * Merges built-in providers with user-added custom/preset providers.
 */
export function resolveAllProviders(
  customProviders: LLMProviderConfig[] = [],
  customProviderName?: string,
): LLMProviderConfig[] {
  const customMap = new Map(customProviders.map((p) => [p.id, p]));
  const result: LLMProviderConfig[] = [];

  for (const builtin of getBuiltinProviders()) {
    const override = customMap.get(builtin.id);
    if (builtin.id === 'custom') {
      result.push({
        ...builtin,
        ...override,
        name: override?.name || customProviderName || builtin.name,
        isBuiltin: true,
      });
    } else {
      result.push({
        ...builtin,
        ...override,
        isBuiltin: true,
      });
    }
    customMap.delete(builtin.id);
  }

  for (const custom of customMap.values()) {
    result.push({
      ...custom,
      isBuiltin: false,
      enabled: custom.enabled ?? true,
    });
  }

  return result;
}

/**
 * Finds the configuration for any provider ID (built-in, custom, or preset fallback).
 */
export function getProviderConfig(
  providerId: string,
  customProviders: LLMProviderConfig[] = [],
  customProviderName?: string,
): LLMProviderConfig {
  const all = resolveAllProviders(customProviders, customProviderName);
  const found = all.find((p) => p.id === providerId);
  if (found) return found;

  const preset = getProviderPresets().find((p) => p.id === providerId);
  if (preset) return preset;

  return {
    id: providerId,
    name: providerId,
    icon: '🔌',
    description: t('models.providers.fallbackDesc'),
    protocol: 'openai-compatible',
    defaultBaseUrl: 'http://localhost:8000/v1',
    defaultModel: 'default-model',
    requiresApiKey: false,
    isBuiltin: false,
    enabled: true,
    category: 'custom',
  };
}
