import { isLoopbackOrUnspecifiedIp } from './ipUtils.js';

const DEFAULT_LOCAL_PROVIDERS = new Set(['ollama', 'lmstudio', 'vllm']);
const FIXED_CLOUD_PROVIDERS = new Set(['antigravity', 'cline']);

/**
 * Checks whether a hostname resolves strictly to the local machine (loopback / localhost / unspecified).
 */
export function isLocalHostname(hostname: string): boolean {
  if (!hostname || typeof hostname !== 'string') {
    return false;
  }

  let normalized = hostname.trim().toLowerCase();
  if (!normalized) {
    return false;
  }

  if (normalized.startsWith('[') && normalized.endsWith(']')) {
    normalized = normalized.slice(1, -1).trim();
  }

  const withoutTrailingDot = normalized.endsWith('.')
    ? normalized.slice(0, -1)
    : normalized;
  if (!withoutTrailingDot) {
    return false;
  }

  if (withoutTrailingDot === 'localhost' || withoutTrailingDot.endsWith('.localhost')) {
    return withoutTrailingDot !== '.localhost';
  }

  return isLoopbackOrUnspecifiedIp(withoutTrailingDot);
}

/**
 * Checks whether a raw HTTP/HTTPS URL points to a local hostname.
 */
export function isLocalUrl(rawUrl?: string): boolean {
  if (!rawUrl || typeof rawUrl !== 'string') {
    return false;
  }
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return false;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return false;
    }
    return isLocalHostname(parsed.hostname);
  } catch {
    return false;
  }
}

/**
 * Determines if a provider + optional baseURL configuration targets only a local endpoint.
 */
export function isLocalProviderConfig(provider: string, baseURL?: string): boolean {
  if (!provider || typeof provider !== 'string') {
    return false;
  }
  const normalizedProvider = provider.trim().toLowerCase();
  if (!normalizedProvider) {
    return false;
  }

  if (FIXED_CLOUD_PROVIDERS.has(normalizedProvider)) {
    return false;
  }

  const trimmedBaseUrl = typeof baseURL === 'string' ? baseURL.trim() : '';

  if (DEFAULT_LOCAL_PROVIDERS.has(normalizedProvider)) {
    if (!trimmedBaseUrl) {
      return true;
    }
    return isLocalUrl(trimmedBaseUrl);
  }

  if (!trimmedBaseUrl) {
    return false;
  }
  return isLocalUrl(trimmedBaseUrl);
}
