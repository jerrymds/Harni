import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import type * as http from 'node:http';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { WebSocket } from 'ws';
import { SUPPORTED_LOCALES, type AppLocale, type ServerMessage } from '@harni/types';
import { SERVER_MESSAGES, resolveRequestLocale, st, type ServerMessageKey } from '../src/i18n/index.js';
import { createApp } from '../src/server.js';
import type { DBService } from '../src/services/dbService.js';

function createMockRequest(headers: Record<string, string | undefined> = {}): http.IncomingMessage {
  return { headers } as unknown as http.IncomingMessage;
}

function createMockDbService(localeSetting?: string | null): DBService {
  return {
    getSetting: (key: string) => (key === 'locale' ? localeSetting ?? null : null),
  } as unknown as DBService;
}

function extractPlaceholders(template: string): string[] {
  const matches = template.match(/\{(\w+)\}/g) ?? [];
  return [...new Set(matches)].sort();
}

describe('Server i18n', () => {
  describe('SERVER_MESSAGES catalog parity', () => {
    it('has 100% key parity, non-empty values, and matching placeholders across all locales', () => {
      const enKeys = Object.keys(SERVER_MESSAGES.en).sort() as ServerMessageKey[];
      expect(enKeys.length).toBeGreaterThan(0);

      for (const locale of SUPPORTED_LOCALES) {
        const catalog = SERVER_MESSAGES[locale];
        const localeKeys = Object.keys(catalog).sort();
        expect(localeKeys).toEqual(enKeys);

        for (const key of enKeys) {
          const val = catalog[key];
          expect(typeof val).toBe('string');
          expect(val.trim().length).toBeGreaterThan(0);

          const enPlaceholders = extractPlaceholders(SERVER_MESSAGES.en[key]);
          const localePlaceholders = extractPlaceholders(val);
          expect(localePlaceholders).toEqual(enPlaceholders);
        }
      }
    });

    it('interpolates parameters in st()', () => {
      expect(st('en', 'plugins.notFound', { id: 'demo' })).toBe("Plugin 'demo' not found");
      expect(st('zh-TW', 'plugins.notFound', { id: 'demo' })).toBe("找不到外掛 'demo'");
      expect(st('zh-CN', 'plugins.notFound', { id: 'demo' })).toBe("未找到插件 'demo'");
    });
  });

  describe('resolveRequestLocale priority', () => {
    it('follows X-Harni-Locale > ?lang= > DB locale > Accept-Language > en', () => {
      const urlWithZhCn = new URL('http://localhost:3001/api/test?lang=zh-CN');
      const urlWithoutLang = new URL('http://localhost:3001/api/test');
      const dbWithZhTw = createMockDbService('zh-TW');
      const dbEmpty = createMockDbService(null);

      // 1. X-Harni-Locale wins over everything else
      expect(
        resolveRequestLocale(
          createMockRequest({
            'x-harni-locale': 'en',
            'accept-language': 'zh-TW,zh;q=0.9',
          }),
          urlWithZhCn,
          dbWithZhTw,
        ),
      ).toBe('en');

      // 2. ?lang= wins over DB and Accept-Language
      expect(
        resolveRequestLocale(
          createMockRequest({
            'accept-language': 'en-US,en;q=0.9',
          }),
          urlWithZhCn,
          dbWithZhTw,
        ),
      ).toBe('zh-CN');

      // 3. DB locale wins over Accept-Language when header/query absent
      expect(
        resolveRequestLocale(
          createMockRequest({
            'accept-language': 'en-US,en;q=0.9',
          }),
          urlWithoutLang,
          dbWithZhTw,
        ),
      ).toBe('zh-TW');

      // 4. Accept-Language used when header/query/DB absent
      expect(
        resolveRequestLocale(
          createMockRequest({
            'accept-language': 'zh-CN,zh;q=0.9,en;q=0.8',
          }),
          urlWithoutLang,
          dbEmpty,
        ),
      ).toBe('zh-CN');

      // 5. Fallback to 'en' when nothing matches
      expect(
        resolveRequestLocale(
          createMockRequest({
            'accept-language': 'fr-FR,de;q=0.9',
          }),
          urlWithoutLang,
          dbEmpty,
        ),
      ).toBe('en');
    });

    it('falls through unrecognized X-Harni-Locale or ?lang= values to lower priorities', () => {
      const urlWithBadLang = new URL('http://localhost:3001/api/test?lang=fr-FR');
      const dbWithZhTw = createMockDbService('zh-TW');

      expect(
        resolveRequestLocale(
          createMockRequest({
            'x-harni-locale': 'ja-JP',
            'accept-language': 'zh-CN',
          }),
          urlWithBadLang,
          dbWithZhTw,
        ),
      ).toBe('zh-TW');
    });
  });

  describe('HTTP endpoints and CORS preflight localization', () => {
    const tempDir = path.resolve('temp_server_test_i18n');
    const dbPath = path.join(tempDir, 'i18n-test.db');
    const authToken = 'i18n-test-secret-token';
    let app: ReturnType<typeof createApp>;
    let port: number;

    beforeAll(async () => {
      await fs.mkdir(tempDir, { recursive: true });
      app = createApp({
        port: 0,
        workspaceRoot: tempDir,
        dbPath,
        authToken,
      });
      port = await app.start();
    });

    afterAll(async () => {
      if (app) await app.stop();
      await fs.rm(tempDir, { recursive: true, force: true });
    });

    it('allows X-Harni-Locale and Accept-Language in CORS OPTIONS preflight', async () => {
      const res = await fetch(`http://localhost:${port}/api/credentials`, {
        method: 'OPTIONS',
        headers: {
          Origin: `http://localhost:${port}`,
          'Access-Control-Request-Method': 'POST',
          'Access-Control-Request-Headers': 'Content-Type, X-Harni-Locale, Accept-Language',
        },
      });
      expect(res.status).toBe(204);
      const allowHeaders = res.headers.get('access-control-allow-headers') || '';
      expect(allowHeaders).toContain('X-Harni-Locale');
      expect(allowHeaders).toContain('Accept-Language');
    });

    it.each<[AppLocale, string]>([
      ['en', SERVER_MESSAGES.en['http.unauthorized']],
      ['zh-TW', SERVER_MESSAGES['zh-TW']['http.unauthorized']],
      ['zh-CN', SERVER_MESSAGES['zh-CN']['http.unauthorized']],
    ])('returns localized 401 unauthorized error via X-Harni-Locale=%s', async (locale, expectedMsg) => {
      const res = await fetch(`http://localhost:${port}/api/credentials`, {
        headers: {
          'X-Harni-Locale': locale,
        },
      });
      expect(res.status).toBe(401);
      const data = (await res.json()) as { error: string; code: string };
      expect(data.code).toBe('UNAUTHORIZED');
      expect(data.error).toBe(expectedMsg);
    });

    it.each<[string, string]>([
      ['en-US,en;q=0.9', SERVER_MESSAGES.en['credentials.providerRequired']],
      ['zh-TW,zh;q=0.9', SERVER_MESSAGES['zh-TW']['credentials.providerRequired']],
      ['zh-CN,zh;q=0.9', SERVER_MESSAGES['zh-CN']['credentials.providerRequired']],
    ])('returns localized route validation error via Accept-Language=%s', async (acceptLang, expectedMsg) => {
      const res = await fetch(`http://localhost:${port}/api/credentials`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Auth-Token': authToken,
          'Accept-Language': acceptLang,
        },
        body: JSON.stringify({}),
      });
      expect(res.status).toBe(400);
      const data = (await res.json()) as { error: string };
      expect(data.error).toBe(expectedMsg);
    });

    it('returns localized 404 Not Found and plugin error via X-Harni-Locale', async () => {
      const notFoundRes = await fetch(`http://localhost:${port}/nonexistent-route`, {
        headers: { 'X-Harni-Locale': 'zh-TW' },
      });
      expect(notFoundRes.status).toBe(404);
      const notFoundData = (await notFoundRes.json()) as { error: string };
      expect(notFoundData.error).toBe(SERVER_MESSAGES['zh-TW']['http.notFound']);

      const pluginRes = await fetch(`http://localhost:${port}/api/plugins/toggle`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Auth-Token': authToken,
          'X-Harni-Locale': 'zh-CN',
        },
        body: JSON.stringify({ id: 'missing.plugin', enabled: true }),
      });
      expect(pluginRes.status).toBe(404);
      const pluginData = (await pluginRes.json()) as { error: string };
      expect(pluginData.error).toBe(st('zh-CN', 'plugins.notFound', { id: 'missing.plugin' }));
    });
  });

  describe('WebSocket locale:set and user:prompt.locale', () => {
    const tempDir = path.resolve('temp_server_test_i18n_ws');
    const dbPath = path.join(tempDir, 'i18n-ws-test.db');
    let app: ReturnType<typeof createApp>;
    let port: number;

    beforeAll(async () => {
      await fs.mkdir(tempDir, { recursive: true });
      app = createApp({
        port: 0,
        workspaceRoot: tempDir,
        dbPath,
      });
      port = await app.start();
    });

    afterAll(async () => {
      if (app) await app.stop();
      await fs.rm(tempDir, { recursive: true, force: true });
    });

    it('updates client locale via locale:set, localizes WS errors, and forwards locale to engine.startTask', async () => {
      const startTaskSpy = vi
        .spyOn(app.engine, 'startTask')
        .mockResolvedValue(undefined as never);

      const ws = new WebSocket(`ws://localhost:${port}/ws`);
      const messages: ServerMessage[] = [];

      await new Promise<void>((resolve, reject) => {
        ws.once('open', () => resolve());
        ws.once('error', reject);
      });

      ws.on('message', (raw) => {
        messages.push(JSON.parse(raw.toString()) as ServerMessage);
      });

      try {
        // Set locale to zh-TW and trigger a localized error
        ws.send(JSON.stringify({ type: 'locale:set', payload: { locale: 'zh-TW' } }));
        ws.send(JSON.stringify({ type: 'session:compact', payload: { sessionId: '' } }));

        await vi.waitFor(() => {
          const errMsg = messages.find(
            (m) => m.type === 'error' && m.payload.code === 'COMPACT_ERROR',
          );
          expect(errMsg).toBeDefined();
          if (errMsg?.type === 'error') {
            expect(errMsg.payload.message).toBe(
              SERVER_MESSAGES['zh-TW']['ws.missingSessionIdForCompact'],
            );
          }
        });

        // Forward locale from user:prompt to engine.startTask
        ws.send(
          JSON.stringify({
            type: 'user:prompt',
            payload: {
              sessionId: 'sess_i18n_1',
              prompt: 'hello',
              locale: 'zh-CN',
            },
          }),
        );

        await vi.waitFor(() => {
          expect(startTaskSpy).toHaveBeenCalledTimes(1);
        });
        expect(startTaskSpy.mock.calls[0]?.[1]?.locale).toBe('zh-CN');

        // Verify client locale was updated to zh-CN by user:prompt
        ws.send(JSON.stringify({ type: 'swarm:plan', payload: { sessionId: '' } }));
        await vi.waitFor(() => {
          const swarmErr = messages.find(
            (m) => m.type === 'error' && m.payload.code === 'SWARM_PLAN_ERROR',
          );
          expect(swarmErr).toBeDefined();
          if (swarmErr?.type === 'error') {
            expect(swarmErr.payload.message).toBe(
              SERVER_MESSAGES['zh-CN']['ws.swarmPlanMissingFields'],
            );
          }
        });
      } finally {
        startTaskSpy.mockRestore();
        ws.close();
      }
    });
  });
});
