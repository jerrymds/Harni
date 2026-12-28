import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { ProviderFactory } from '@harni/agent-core';
import { DBService } from '../src/services/dbService.js';
import { AnthropicAuthPage } from '../src/services/anthropicAuthPage.js';
import { OpenAIAuthPage } from '../src/services/openaiAuthPage.js';
import {
  normalizeReflectionBaseUrl,
  createReflectionLlmCallerFromConfig,
} from '../src/services/reflectionLlmService.js';

describe('reflectionLlmService', () => {
  const tempDir = path.resolve('temp_server_test_reflection_llm');
  let dbService: DBService;

  beforeEach(async () => {
    await fs.mkdir(tempDir, { recursive: true });
    dbService = new DBService({ dbPath: path.join(tempDir, 'reflection-test.db') });
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    dbService.close();
    await fs.rm(tempDir, { recursive: true, force: true });
  });

  describe('normalizeReflectionBaseUrl', () => {
    it('returns undefined for empty or whitespace baseURL', () => {
      expect(normalizeReflectionBaseUrl('openai')).toBeUndefined();
      expect(normalizeReflectionBaseUrl('openai', '   ')).toBeUndefined();
      expect(normalizeReflectionBaseUrl('ollama', '   ')).toBeUndefined();
    });

    it('appends /v1 for ollama when missing and strips trailing slashes', () => {
      expect(normalizeReflectionBaseUrl('ollama', 'http://localhost:11434')).toBe(
        'http://localhost:11434/v1',
      );
      expect(normalizeReflectionBaseUrl('ollama', 'http://localhost:11434///')).toBe(
        'http://localhost:11434/v1',
      );
      expect(normalizeReflectionBaseUrl('ollama', 'http://127.0.0.1:11434/v1/')).toBe(
        'http://127.0.0.1:11434/v1',
      );
    });

    it('preserves trimmed baseURL for non-ollama providers', () => {
      expect(normalizeReflectionBaseUrl('openai', '  https://api.openai.com/v1  ')).toBe(
        'https://api.openai.com/v1',
      );
      expect(normalizeReflectionBaseUrl('custom', 'http://localhost:8000/v1')).toBe(
        'http://localhost:8000/v1',
      );
    });
  });

  describe('createReflectionLlmCallerFromConfig', () => {
    it('returns undefined for empty config, missing model, or antigravity provider', () => {
      expect(createReflectionLlmCallerFromConfig({}, dbService, tempDir)).toBeUndefined();
      expect(
        createReflectionLlmCallerFromConfig({ provider: 'openai' }, dbService, tempDir),
      ).toBeUndefined();
      expect(
        createReflectionLlmCallerFromConfig(
          { provider: 'openai', model: '   ' },
          dbService,
          tempDir,
        ),
      ).toBeUndefined();
      expect(
        createReflectionLlmCallerFromConfig(
          { provider: 'antigravity', model: 'gemini-3.8-flash' },
          dbService,
          tempDir,
        ),
      ).toBeUndefined();
    });

    it('creates provider with DB apiKey and normalized ollama baseURL and returns completion text', async () => {
      dbService.setApiKey('ollama', 'ollama-local-key');
      dbService.saveSettings({ base_url_ollama: 'http://localhost:11434' });

      const streamCompletion = vi.fn().mockResolvedValue({ text: '[{"decision":"NOOP"}]' });
      const createSpy = vi
        .spyOn(ProviderFactory, 'create')
        .mockReturnValue({ streamCompletion } as unknown as ReturnType<
          typeof ProviderFactory.create
        >);

      const caller = createReflectionLlmCallerFromConfig(
        { provider: 'ollama', model: 'llama3.3' },
        dbService,
        tempDir,
      );
      expect(caller).toBeTypeOf('function');

      const result = await caller!('reflect prompt', 'reflect system');
      expect(result).toBe('[{"decision":"NOOP"}]');

      expect(createSpy).toHaveBeenCalledTimes(1);
      const [providerArg, optionsArg] = createSpy.mock.calls[0]!;
      expect(providerArg).toBe('ollama');
      expect(optionsArg).toMatchObject({
        apiKey: 'ollama-local-key',
        baseURL: 'http://localhost:11434/v1',
        model: 'llama3.3',
        thinkingDepth: 'off',
        maxTokens: 2048,
        anthropicOAuth: false,
        openaiOAuth: false,
        workspaceRoot: tempDir,
      });
      expect(optionsArg?.sessionId).toMatch(/^__reflection_llm_/);

      expect(streamCompletion).toHaveBeenCalledTimes(1);
      const [messagesArg, sysPromptArg, toolsArg, _onChunk, signalArg] =
        streamCompletion.mock.calls[0]!;
      expect(messagesArg[0]).toMatchObject({
        role: 'user',
        content: 'reflect prompt',
      });
      expect(sysPromptArg).toBe('reflect system');
      expect(toolsArg).toEqual([]);
      expect(signalArg).toBeInstanceOf(AbortSignal);
    });

    it('falls back to custom_providers defaultBaseUrl and OAuth sessions when API key is missing', async () => {
      dbService.saveSettings({
        custom_providers: JSON.stringify([
          { id: 'deepseek', defaultBaseUrl: 'https://api.deepseek.com/v1' },
        ]),
      });
      dbService.setApiKey('deepseek', 'ds-key-123');

      const streamCompletion = vi.fn().mockResolvedValue({ text: 'ok-deepseek' });
      const createSpy = vi
        .spyOn(ProviderFactory, 'create')
        .mockReturnValue({ streamCompletion } as unknown as ReturnType<
          typeof ProviderFactory.create
        >);

      const dsCaller = createReflectionLlmCallerFromConfig(
        { provider: 'deepseek', model: 'deepseek-chat' },
        dbService,
        tempDir,
      );
      expect(await dsCaller!('p1', 's1')).toBe('ok-deepseek');
      expect(createSpy.mock.calls[0]?.[1]).toMatchObject({
        apiKey: 'ds-key-123',
        baseURL: 'https://api.deepseek.com/v1',
      });

      vi.spyOn(AnthropicAuthPage, 'ensureSession').mockResolvedValue({
        accessToken: 'claude-oauth-token',
      });
      const anthCaller = createReflectionLlmCallerFromConfig(
        { provider: 'anthropic', model: 'claude-3-5-haiku-latest' },
        dbService,
        tempDir,
      );
      await anthCaller!('p2', 's2');
      expect(createSpy.mock.calls[1]?.[1]).toMatchObject({
        apiKey: 'claude-oauth-token',
        anthropicOAuth: true,
      });

      vi.spyOn(OpenAIAuthPage, 'ensureSession').mockResolvedValue({
        accessToken: 'openai-oauth-token',
        accountId: 'acct_123',
      });
      const oaiCaller = createReflectionLlmCallerFromConfig(
        { provider: 'openai', model: 'gpt-5-mini' },
        dbService,
        tempDir,
      );
      await oaiCaller!('p3', 's3');
      expect(createSpy.mock.calls[2]?.[1]).toMatchObject({
        apiKey: 'openai-oauth-token',
        openaiOAuth: true,
        openaiAccountId: 'acct_123',
      });
    });

    it('blocks unsafe metadata baseURL stored in DB settings via assertSafeProviderBaseUrl', async () => {
      dbService.saveSettings({
        base_url_custom: 'http://169.254.169.254/latest/meta-data',
      });
      const caller = createReflectionLlmCallerFromConfig(
        { provider: 'custom', model: 'some-model' },
        dbService,
        tempDir,
      );
      await expect(caller!('p', 's')).rejects.toThrow(/Unsafe baseURL/i);
    });
  });
});
