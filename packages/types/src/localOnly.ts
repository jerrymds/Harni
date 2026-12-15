const DEFAULT_LOCAL_PROVIDERS = new Set(['ollama', 'lmstudio', 'vllm']);
const FIXED_CLOUD_PROVIDERS = new Set(['antigravity', 'cline']);

/**
 * Checks whether a hostname resolves strictly to the local machine (loopback / localhost / 0.0.0.0).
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

  if (withoutTrailingDot === '::1' || withoutTrailingDot === '0:0:0:0:0:0:0:1') {
    return true;
  }

  if (withoutTrailingDot === '0.0.0.0') {
    return true;
  }

  const ipv4Candidate = withoutTrailingDot.startsWith('::ffff:')
    ? withoutTrailingDot.slice('::ffff:'.length)
    : withoutTrailingDot;

  const ipv4Match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ipv4Candidate);
  if (ipv4Match) {
    const octets = ipv4Match.slice(1).map((part) => Number(part));
    if (octets.some((o) => !Number.isInteger(o) || o < 0 || o > 255)) {
      return false;
    }
    return octets[0] === 127;
  }

  return false;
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
