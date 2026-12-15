import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { SettingsModal } from './SettingsModal.js';
import { useAgentStore } from '../../store/useAgentStore.js';

const originalActions = {
  setLocalOnlyMode: useAgentStore.getState().setLocalOnlyMode,
  setProvider: useAgentStore.getState().setProvider,
  initFromDB: useAgentStore.getState().initFromDB,
  fetchWorkflowPlugins: useAgentStore.getState().fetchWorkflowPlugins,
  fetchCredentials: useAgentStore.getState().fetchCredentials,
  fetchAnthropicAuthStatus: useAgentStore.getState().fetchAnthropicAuthStatus,
  fetchOpenAIAuthStatus: useAgentStore.getState().fetchOpenAIAuthStatus,
  fetchModels: useAgentStore.getState().fetchModels,
  fetchSkills: useAgentStore.getState().fetchSkills,
};

describe('SettingsModal Local-Only Mode & Store Sync', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.restoreAllMocks();
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input);
      if (url.includes('/api/db/init')) {
        return new Response(
          JSON.stringify({
            folders: [],
            sessions: [],
            settings: { local_only_mode: 'true' },
            credentials: {},
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(JSON.stringify({ ok: true, plugins: [], models: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    useAgentStore.setState({
      ...originalActions,
      isSettingsOpen: true,
      localOnlyMode: false,
      selectedProvider: 'openai',
      selectedModel: 'gpt-4o',
      providerBaseUrls: {},
      customBaseUrl: '',
      customProviders: [],
      credentials: {},
      modelContextWindows: {},
      availableModels: {},
      skills: [],
      workflowPlugins: [],
      subagentModelTierMaps: {},
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('toggles Local-Only Mode, auto-switches non-local provider to ollama, locks cloud providers, and persists setting', async () => {
    render(<SettingsModal />);

    const toggle = screen.getByRole('switch', { name: /Local-Only Privacy Mode|純本機隱私模式|纯本地隐私模式/i });
    expect(toggle).toHaveAttribute('aria-checked', 'false');

    fireEvent.click(toggle);

    await waitFor(() => {
      expect(useAgentStore.getState().localOnlyMode).toBe(true);
    });
    expect(useAgentStore.getState().selectedProvider).toBe('ollama');
    expect(localStorage.getItem('harni_web_local_only_mode')).toBe('true');

    expect(toggle).toHaveAttribute('aria-checked', 'true');

    // Cloud provider buttons (e.g. OpenAI, Anthropic, Antigravity) should be disabled
    const openaiBtn = screen.getByRole('button', { name: /OpenAI/i });
    const ollamaBtn = screen.getByRole('button', { name: /Ollama/i });
    expect(openaiBtn).toBeDisabled();
    expect(ollamaBtn).not.toBeDisabled();

    // Toggling off unlocks cloud providers
    fireEvent.click(toggle);
    await waitFor(() => {
      expect(useAgentStore.getState().localOnlyMode).toBe(false);
    });
    expect(localStorage.getItem('harni_web_local_only_mode')).toBe('false');
    expect(openaiBtn).not.toBeDisabled();
  });

  it('keeps provider unchanged if user already configured a local custom Base URL', () => {
    useAgentStore.setState({
      selectedProvider: 'custom',
      providerBaseUrls: { custom: 'http://127.0.0.1:8000/v1' },
      customBaseUrl: 'http://127.0.0.1:8000/v1',
    });

    useAgentStore.getState().setLocalOnlyMode(true);
    expect(useAgentStore.getState().localOnlyMode).toBe(true);
    expect(useAgentStore.getState().selectedProvider).toBe('custom');
  });

  it('hydrates localOnlyMode from /api/db/init settings', async () => {
    expect(useAgentStore.getState().localOnlyMode).toBe(false);
    await useAgentStore.getState().initFromDB();
    expect(useAgentStore.getState().localOnlyMode).toBe(true);
    expect(localStorage.getItem('harni_web_local_only_mode')).toBe('true');
  });
});
