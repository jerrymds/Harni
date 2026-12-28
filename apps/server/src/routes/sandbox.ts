import type { AgentCoreEngine } from '@harni/agent-core';
import {
  isOsSandboxBackend,
  isOsSandboxNetworkMode,
  isOsSandboxUnavailableBehavior,
  normalizeOsSandboxConfig,
  validateSandboxDomainPattern,
  type AppLocale,
  type NormalizedOsSandboxConfig,
  type OsSandboxConfig,
} from '@harni/types';
import type { DBService } from '../services/dbService.js';
import type { Router } from './router.js';
import { readJsonBody, sendJsonError, sendJsonResponse } from '../utils/http.js';
import { st } from '../i18n/index.js';

export const SANDBOX_SETTINGS_KEY = 'os_sandbox_config';

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function validatePathList(
  raw: unknown,
  locale: AppLocale,
  arrayErrorKey: 'sandbox.writablePathsArray' | 'sandbox.deniedReadPathsArray',
): { ok: true; value: string[] } | { ok: false; error: string } {
  if (!Array.isArray(raw)) {
    return { ok: false, error: st(locale, arrayErrorKey) };
  }
  const seen = new Set<string>();
  const result: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') {
      return { ok: false, error: st(locale, arrayErrorKey) };
    }
    const trimmed = item.trim();
    if (!trimmed) continue;
    if (trimmed.includes('\0') || trimmed.includes('\r') || trimmed.includes('\n')) {
      return { ok: false, error: st(locale, 'sandbox.invalidPathEntry') };
    }
    if (!seen.has(trimmed)) {
      seen.add(trimmed);
      result.push(trimmed);
    }
  }
  return { ok: true, value: result };
}

function stripRuntimeOnlyFields(
  config: NormalizedOsSandboxConfig,
): Omit<NormalizedOsSandboxConfig, 'binaryPath' | 'blockedLocalhostPorts'> {
  const {
    binaryPath: _ignoredBinary,
    blockedLocalhostPorts: _ignoredPorts,
    ...rest
  } = config;
  return rest;
}

export function validateAndNormalizeSandboxPayload(
  body: unknown,
  current: NormalizedOsSandboxConfig,
  locale: AppLocale,
): { ok: true; config: NormalizedOsSandboxConfig } | { ok: false; error: string } {
  if (!isPlainRecord(body)) {
    return { ok: false, error: st(locale, 'http.bodyMustBeJsonObject') };
  }

  if (body.binaryPath !== undefined) {
    return { ok: false, error: st(locale, 'sandbox.binaryPathDisallowed') };
  }

  if (body.blockedLocalhostPorts !== undefined) {
    return { ok: false, error: st(locale, 'sandbox.blockedPortsDisallowed') };
  }

  const next: Partial<OsSandboxConfig> = {
    ...stripRuntimeOnlyFields(current),
  };

  if (body.enabled !== undefined) {
    if (typeof body.enabled !== 'boolean') {
      return { ok: false, error: st(locale, 'sandbox.enabledBoolean') };
    }
    next.enabled = body.enabled;
  }

  if (body.backend !== undefined) {
    if (!isOsSandboxBackend(body.backend)) {
      return { ok: false, error: st(locale, 'sandbox.invalidBackend') };
    }
    next.backend = body.backend;
  }

  if (body.onUnavailable !== undefined) {
    if (!isOsSandboxUnavailableBehavior(body.onUnavailable)) {
      return { ok: false, error: st(locale, 'sandbox.invalidOnUnavailable') };
    }
    next.onUnavailable = body.onUnavailable;
  }

  if (body.networkMode !== undefined) {
    if (!isOsSandboxNetworkMode(body.networkMode)) {
      return { ok: false, error: st(locale, 'sandbox.invalidNetworkMode') };
    }
    next.networkMode = body.networkMode;
  }

  if (body.allowedDomains !== undefined) {
    if (!Array.isArray(body.allowedDomains)) {
      return { ok: false, error: st(locale, 'sandbox.allowedDomainsArray') };
    }
    const seen = new Set<string>();
    const domains: string[] = [];
    for (const entry of body.allowedDomains) {
      if (typeof entry !== 'string') {
        return { ok: false, error: st(locale, 'sandbox.allowedDomainsArray') };
      }
      const trimmed = entry.trim();
      if (!trimmed) continue;
      const validated = validateSandboxDomainPattern(trimmed);
      if (!validated.valid || !validated.normalized) {
        return {
          ok: false,
          error: st(locale, 'sandbox.invalidAllowedDomain', { domain: trimmed }),
        };
      }
      if (!seen.has(validated.normalized)) {
        seen.add(validated.normalized);
        domains.push(validated.normalized);
      }
    }
    next.allowedDomains = domains;
  }

  if (body.allowLocalhostNetwork !== undefined) {
    if (typeof body.allowLocalhostNetwork !== 'boolean') {
      return { ok: false, error: st(locale, 'sandbox.allowLocalhostBoolean') };
    }
    next.allowLocalhostNetwork = body.allowLocalhostNetwork;
  }

  if (body.additionalWritablePaths !== undefined) {
    const validatedPaths = validatePathList(
      body.additionalWritablePaths,
      locale,
      'sandbox.writablePathsArray',
    );
    if (!validatedPaths.ok) return validatedPaths;
    next.additionalWritablePaths = validatedPaths.value;
  }

  if (body.deniedReadPaths !== undefined) {
    const validatedPaths = validatePathList(
      body.deniedReadPaths,
      locale,
      'sandbox.deniedReadPathsArray',
    );
    if (!validatedPaths.ok) return validatedPaths;
    next.deniedReadPaths = validatedPaths.value;
  }

  if (body.denyDefaultSensitiveReadPaths !== undefined) {
    if (typeof body.denyDefaultSensitiveReadPaths !== 'boolean') {
      return { ok: false, error: st(locale, 'sandbox.denyDefaultSensitiveBoolean') };
    }
    next.denyDefaultSensitiveReadPaths = body.denyDefaultSensitiveReadPaths;
  }

  if (body.isolateTmp !== undefined) {
    if (typeof body.isolateTmp !== 'boolean') {
      return { ok: false, error: st(locale, 'sandbox.isolateTmpBoolean') };
    }
    next.isolateTmp = body.isolateTmp;
  }

  return {
    ok: true,
    config: normalizeOsSandboxConfig(next),
  };
}

export function parseStoredSandboxConfig(raw?: string | null): NormalizedOsSandboxConfig | null {
  if (!raw || typeof raw !== 'string') return null;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!isPlainRecord(parsed)) return null;
    const {
      binaryPath: _ignoredBinary,
      blockedLocalhostPorts: _ignoredPorts,
      ...safeRaw
    } = parsed;
    return normalizeOsSandboxConfig(safeRaw as Partial<OsSandboxConfig>);
  } catch {
    return null;
  }
}

export function syncSandboxConfigFromDb(dbService: DBService, engine: AgentCoreEngine): void {
  const parsed = parseStoredSandboxConfig(dbService.getSetting(SANDBOX_SETTINGS_KEY));
  if (parsed) {
    engine.setOsSandboxConfig(stripRuntimeOnlyFields(parsed));
  }
}

export function registerSandboxRoutes(router: Router): void {
  // GET /api/sandbox/status
  router.get('/api/sandbox/status', ({ res, ctx, locale }) => {
    try {
      sendJsonResponse(res, 200, ctx.engine.getOsSandboxStatus());
    } catch (err: unknown) {
      sendJsonError(res, err, 500, undefined, locale);
    }
  });

  // POST /api/sandbox/config
  router.post('/api/sandbox/config', async ({ req, res, ctx, locale }) => {
    try {
      const body = await readJsonBody(req, ctx.readBodyOpts);
      const validation = validateAndNormalizeSandboxPayload(
        body,
        ctx.engine.getOsSandboxConfig(),
        locale,
      );
      if (!validation.ok) {
        sendJsonResponse(res, 400, { error: validation.error });
        return;
      }

      const persisted = stripRuntimeOnlyFields(validation.config);
      ctx.dbService.saveSettings({
        [SANDBOX_SETTINGS_KEY]: JSON.stringify(persisted),
      });
      ctx.engine.setOsSandboxConfig(persisted);

      sendJsonResponse(res, 200, {
        success: true,
        ...ctx.engine.getOsSandboxStatus(),
      });
    } catch (err: unknown) {
      sendJsonError(res, err, 500, undefined, locale);
    }
  });
}
