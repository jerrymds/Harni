import { isLocalUrl, isUnsafeMetadataHost } from '@harni/types';
import { LocalOnlyModeError } from './localOnlyGuard.js';

export function assertSafeProviderRequestUrl(
  targetUrl: string,
  options?: { localOnlyMode?: boolean; provider?: string; purpose?: string },
): void {
  const parsed = new URL(targetUrl);
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`Unsupported protocol '${parsed.protocol}' for URL '${targetUrl}'`);
  }
  if (isUnsafeMetadataHost(parsed.hostname)) {
    throw new Error(
      `Blocked unsafe metadata/link-local host '${parsed.hostname}' in URL '${targetUrl}'`,
    );
  }
  if (options?.localOnlyMode && !isLocalUrl(targetUrl)) {
    throw new LocalOnlyModeError({
      provider: options.provider ?? 'llm',
      baseURL: targetUrl,
      purpose: options.purpose ?? 'LLM request',
    });
  }
}

export interface SafeRedirectFetchOptions {
  fetchFn?: typeof fetch;
  validateUrl: (targetUrl: string) => void;
  maxRedirects?: number;
  blockCrossOriginMutationRedirect?: boolean;
}

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const SENSITIVE_REDIRECT_HEADERS = new Set([
  'authorization',
  'api-key',
  'x-api-key',
  'x-goog-api-key',
  'x-auth-token',
  'cookie',
  'proxy-authorization',
]);

function stripSensitiveHeaders(headers: HeadersInit | undefined): HeadersInit | undefined {
  if (!headers) return undefined;

  if (typeof Headers !== 'undefined' && headers instanceof Headers) {
    const cloned = new Headers(headers);
    for (const key of Array.from(cloned.keys())) {
      if (SENSITIVE_REDIRECT_HEADERS.has(key.toLowerCase())) {
        cloned.delete(key);
      }
    }
    return cloned;
  }

  if (Array.isArray(headers)) {
    return headers.filter(([key]) => !SENSITIVE_REDIRECT_HEADERS.has(key.toLowerCase()));
  }

  const next: Record<string, string> = {};
  for (const [key, value] of Object.entries(headers)) {
    if (!SENSITIVE_REDIRECT_HEADERS.has(key.toLowerCase()) && value !== undefined) {
      next[key] = value;
    }
  }
  return next;
}

/**
 * Wraps `fetch` with manual redirect handling so every redirect target is
 * re-validated (blocking SSRF redirects to metadata/link-local hosts or
 * disallowed protocols) and sensitive auth headers are stripped on cross-origin hops.
 */
export async function fetchWithSafeRedirects(
  url: string,
  init: RequestInit | undefined,
  options: SafeRedirectFetchOptions,
): Promise<Response> {
  const fetchImpl = options.fetchFn ?? fetch;
  const maxRedirects = options.maxRedirects ?? 3;
  const blockCrossOriginMutationRedirect = options.blockCrossOriginMutationRedirect ?? true;

  let currentUrl = url;
  let currentInit: RequestInit = { ...(init ?? {}) };

  for (let hop = 0; hop <= maxRedirects; hop += 1) {
    const res = await fetchImpl(currentUrl, {
      ...currentInit,
      redirect: 'manual',
    });

    const location =
      REDIRECT_STATUSES.has(res.status) && res.headers && typeof res.headers.get === 'function'
        ? res.headers.get('location')
        : null;

    if (!location) {
      return res;
    }

    if (hop >= maxRedirects) {
      await res.body?.cancel?.().catch(() => {});
      throw new Error('Too many redirects');
    }

    await res.body?.cancel?.().catch(() => {});

    const nextUrl = new URL(location, currentUrl);
    options.validateUrl(nextUrl.toString());

    const currentOrigin = new URL(currentUrl).origin;
    const isCrossOrigin = nextUrl.origin !== currentOrigin;

    let nextMethod = (currentInit.method ?? 'GET').toUpperCase();
    let nextBody = currentInit.body;

    if (res.status === 303 || ((res.status === 301 || res.status === 302) && nextMethod === 'POST')) {
      nextMethod = 'GET';
      nextBody = undefined;
    }

    if (isCrossOrigin) {
      if (blockCrossOriginMutationRedirect && nextMethod !== 'GET' && nextMethod !== 'HEAD') {
        throw new Error('Blocked cross-origin redirect for non-GET request');
      }
      currentInit = {
        ...currentInit,
        method: nextMethod,
        body: nextBody,
        headers: stripSensitiveHeaders(currentInit.headers),
      };
    } else {
      currentInit = {
        ...currentInit,
        method: nextMethod,
        body: nextBody,
      };
    }

    currentUrl = nextUrl.toString();
  }

  throw new Error('Too many redirects');
}
