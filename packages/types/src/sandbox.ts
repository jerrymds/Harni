import { isLocalHostname } from './localOnly.js';
import { isUnsafeMetadataHost } from './urlSecurity.js';

export const OS_SANDBOX_BACKENDS = ['auto', 'bubblewrap', 'seatbelt'] as const;
export type OsSandboxBackend = (typeof OS_SANDBOX_BACKENDS)[number];

export type ResolvedOsSandboxBackend = 'bubblewrap' | 'seatbelt' | 'none';

export const OS_SANDBOX_NETWORK_MODES = ['disabled', 'allowlist', 'unrestricted'] as const;
export type OsSandboxNetworkMode = (typeof OS_SANDBOX_NETWORK_MODES)[number];

export const OS_SANDBOX_UNAVAILABLE_BEHAVIORS = ['fail', 'unsandboxed'] as const;
export type OsSandboxUnavailableBehavior = (typeof OS_SANDBOX_UNAVAILABLE_BEHAVIORS)[number];

export interface OsSandboxConfig {
  enabled: boolean;
  backend?: OsSandboxBackend;
  onUnavailable?: OsSandboxUnavailableBehavior;
  networkMode?: OsSandboxNetworkMode;
  allowedDomains?: string[];
  allowLocalhostNetwork?: boolean;
  additionalWritablePaths?: string[];
  deniedReadPaths?: string[];
  denyDefaultSensitiveReadPaths?: boolean;
  isolateTmp?: boolean;
  binaryPath?: string;
  blockedLocalhostPorts?: number[];
}

export interface NormalizedOsSandboxConfig {
  enabled: boolean;
  backend: OsSandboxBackend;
  onUnavailable: OsSandboxUnavailableBehavior;
  networkMode: OsSandboxNetworkMode;
  allowedDomains: string[];
  allowLocalhostNetwork: boolean;
  additionalWritablePaths: string[];
  deniedReadPaths: string[];
  denyDefaultSensitiveReadPaths: boolean;
  isolateTmp: boolean;
  binaryPath?: string;
  blockedLocalhostPorts?: number[];
}

export interface OsSandboxCapabilities {
  platform: string;
  supported: boolean;
  backend: ResolvedOsSandboxBackend;
  binaryPath?: string;
  networkAllowlistSupported: boolean;
  unavailableReason?: string;
  warnings?: string[];
}

export interface OsSandboxStatusResponse {
  config: NormalizedOsSandboxConfig;
  capabilities: OsSandboxCapabilities;
}

export interface SandboxDomainValidationResult {
  valid: boolean;
  normalized?: string;
  host?: string;
  port?: number;
  wildcard?: boolean;
  error?: string;
}

const VALID_BACKENDS = new Set<string>(OS_SANDBOX_BACKENDS);
const VALID_NETWORK_MODES = new Set<string>(OS_SANDBOX_NETWORK_MODES);
const VALID_UNAVAILABLE_BEHAVIORS = new Set<string>(OS_SANDBOX_UNAVAILABLE_BEHAVIORS);

export function isOsSandboxBackend(value: unknown): value is OsSandboxBackend {
  return typeof value === 'string' && VALID_BACKENDS.has(value);
}

export function isOsSandboxNetworkMode(value: unknown): value is OsSandboxNetworkMode {
  return typeof value === 'string' && VALID_NETWORK_MODES.has(value);
}

export function isOsSandboxUnavailableBehavior(
  value: unknown,
): value is OsSandboxUnavailableBehavior {
  return typeof value === 'string' && VALID_UNAVAILABLE_BEHAVIORS.has(value);
}

export function createDefaultOsSandboxConfig(): NormalizedOsSandboxConfig {
  return {
    enabled: false,
    backend: 'auto',
    onUnavailable: 'fail',
    networkMode: 'disabled',
    allowedDomains: [],
    allowLocalhostNetwork: false,
    additionalWritablePaths: [],
    deniedReadPaths: [],
    denyDefaultSensitiveReadPaths: true,
    isolateTmp: true,
  };
}

function hasControlChars(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) {
      return true;
    }
  }
  return false;
}

function isValidIpv4Literal(host: string): boolean {
  const parts = host.split('.');
  if (parts.length !== 4) return false;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return false;
    const num = Number(part);
    if (!Number.isInteger(num) || num < 0 || num > 255) return false;
  }
  return true;
}

function isValidIpv6Literal(host: string): boolean {
  if (!host.includes(':')) return false;
  try {
    const parsed = new URL(`http://[${host}]/`);
    return Boolean(parsed.hostname);
  } catch {
    return false;
  }
}

function isValidDnsHostname(host: string): boolean {
  if (!host || host.length > 253) return false;
  const labels = host.split('.');
  for (const label of labels) {
    if (!label || label.length > 63) return false;
    if (!/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(label)) {
      return false;
    }
  }
  return true;
}

function parsePort(portStr: string): number | null {
  if (!/^\d{1,5}$/.test(portStr)) return null;
  const port = Number(portStr);
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
  return port;
}

function stripTrailingDot(host: string): string {
  return host.endsWith('.') ? host.slice(0, -1) : host;
}

export function validateSandboxDomainPattern(raw: string): SandboxDomainValidationResult {
  if (typeof raw !== 'string') {
    return { valid: false, error: 'Domain pattern must be a string.' };
  }

  const trimmed = raw.trim().toLowerCase();
  if (!trimmed) {
    return { valid: false, error: 'Domain pattern cannot be empty.' };
  }

  if (/\s/.test(trimmed) || hasControlChars(trimmed)) {
    return { valid: false, error: 'Domain pattern cannot contain whitespace or control characters.' };
  }

  if (
    trimmed.includes('/') ||
    trimmed.includes('\\') ||
    trimmed.includes('@') ||
    trimmed.includes('?') ||
    trimmed.includes('#') ||
    trimmed.includes('..')
  ) {
    return {
      valid: false,
      error: 'Domain pattern must be a hostname or wildcard subdomain (with optional :port), without scheme, path, or credentials.',
    };
  }

  let hostPart = trimmed;
  let port: number | undefined;

  if (trimmed.startsWith('[')) {
    const closeIdx = trimmed.indexOf(']');
    if (closeIdx <= 1) {
      return { valid: false, error: 'Invalid bracketed IPv6 host pattern.' };
    }
    const ipv6Inner = trimmed.slice(1, closeIdx);
    const remainder = trimmed.slice(closeIdx + 1);
    if (remainder.length > 0) {
      if (!remainder.startsWith(':')) {
        return { valid: false, error: 'Invalid suffix after bracketed IPv6 host.' };
      }
      const parsedPort = parsePort(remainder.slice(1));
      if (parsedPort === null) {
        return { valid: false, error: `Invalid port in domain pattern '${raw}'.` };
      }
      port = parsedPort;
    }
    if (ipv6Inner.includes('*') || !isValidIpv6Literal(ipv6Inner)) {
      return { valid: false, error: `Invalid IPv6 address in domain pattern '${raw}'.` };
    }
    hostPart = ipv6Inner;
  } else {
    const firstColon = trimmed.indexOf(':');
    const lastColon = trimmed.lastIndexOf(':');
    if (firstColon !== -1) {
      if (firstColon !== lastColon) {
        // Bare IPv6 literal without brackets
        if (trimmed.includes('*') || !isValidIpv6Literal(trimmed)) {
          return { valid: false, error: `Invalid IPv6 address in domain pattern '${raw}'.` };
        }
        hostPart = trimmed;
      } else {
        const candidateHost = trimmed.slice(0, firstColon);
        const portStr = trimmed.slice(firstColon + 1);
        const parsedPort = parsePort(portStr);
        if (parsedPort === null) {
          return { valid: false, error: `Invalid port in domain pattern '${raw}'.` };
        }
        hostPart = candidateHost;
        port = parsedPort;
      }
    }
  }

  hostPart = stripTrailingDot(hostPart);
  if (!hostPart) {
    return { valid: false, error: 'Domain host cannot be empty.' };
  }

  let wildcard = false;
  let hostForSafety = hostPart;

  if (hostPart.includes('*')) {
    if (hostPart === '*' || !hostPart.startsWith('*.')) {
      return {
        valid: false,
        error: 'Wildcards are only allowed as a leading subdomain prefix (e.g. *.github.com).',
      };
    }
    const suffix = hostPart.slice(2);
    if (!suffix || suffix.includes('*')) {
      return {
        valid: false,
        error: 'Invalid wildcard domain pattern.',
      };
    }
    if (!suffix.includes('.')) {
      return {
        valid: false,
        error: 'Wildcard domain must include a parent domain (e.g. *.github.com, not *.com).',
      };
    }
    if (!isValidDnsHostname(suffix)) {
      return {
        valid: false,
        error: `Invalid wildcard domain suffix '${suffix}'.`,
      };
    }
    wildcard = true;
    hostForSafety = suffix;
  } else if (
    !isValidIpv4Literal(hostPart) &&
    !isValidIpv6Literal(hostPart) &&
    !isValidDnsHostname(hostPart)
  ) {
    return {
      valid: false,
      error: `Invalid domain or IP host '${hostPart}'.`,
    };
  }

  if (isUnsafeMetadataHost(hostForSafety)) {
    return {
      valid: false,
      error: `Cloud metadata or link-local host '${hostForSafety}' is unconditionally blocked.`,
    };
  }

  const formattedHost = hostPart.includes(':') ? `[${hostPart}]` : hostPart;
  const normalized = port !== undefined ? `${formattedHost}:${port}` : formattedHost;

  return {
    valid: true,
    normalized,
    host: hostPart,
    ...(port !== undefined ? { port } : {}),
    wildcard,
  };
}

export function normalizeSandboxDomainList(domains?: readonly string[]): string[] {
  if (!Array.isArray(domains)) return [];
  const seen = new Set<string>();
  const result: string[] = [];
  for (const entry of domains) {
    if (typeof entry !== 'string') continue;
    const validated = validateSandboxDomainPattern(entry);
    if (validated.valid && validated.normalized && !seen.has(validated.normalized)) {
      seen.add(validated.normalized);
      result.push(validated.normalized);
    }
  }
  return result;
}

export function normalizeSandboxTargetHost(rawHost: string): string {
  if (!rawHost || typeof rawHost !== 'string') return '';
  let host = rawHost.trim().toLowerCase();
  if (!host) return '';
  if (host.startsWith('[') && host.endsWith(']')) {
    host = host.slice(1, -1).trim();
  }
  return stripTrailingDot(host);
}

export function normalizePortList(ports?: readonly number[]): number[] {
  if (!Array.isArray(ports)) return [];
  const seen = new Set<number>();
  const result: number[] = [];
  for (const port of ports) {
    if (typeof port !== 'number' || !Number.isInteger(port) || port < 1 || port > 65535) {
      continue;
    }
    if (!seen.has(port)) {
      seen.add(port);
      result.push(port);
    }
  }
  return result;
}

export function matchesSandboxAllowedDomain(
  rawHost: string,
  port: number | undefined,
  allowedPatterns: readonly string[],
  options?: { allowLocalhost?: boolean; blockedLocalhostPorts?: readonly number[] },
): boolean {
  const host = normalizeSandboxTargetHost(rawHost);
  if (!host) return false;

  if (isUnsafeMetadataHost(host)) {
    return false;
  }

  if (
    port !== undefined &&
    isLocalHostname(host) &&
    Array.isArray(options?.blockedLocalhostPorts) &&
    options.blockedLocalhostPorts.includes(port)
  ) {
    return false;
  }

  if (options?.allowLocalhost && isLocalHostname(host)) {
    return true;
  }

  for (const rawPattern of allowedPatterns) {
    const pattern = validateSandboxDomainPattern(rawPattern);
    if (!pattern.valid || !pattern.host) continue;

    if (pattern.port !== undefined && port !== pattern.port) {
      continue;
    }

    if (pattern.wildcard) {
      const suffix = pattern.host.slice(2);
      if (host.length > suffix.length + 1 && host.endsWith(`.${suffix}`)) {
        return true;
      }
      continue;
    }

    if (host === pattern.host) {
      return true;
    }
  }

  return false;
}

function normalizeStringPathArray(values?: readonly string[]): string[] {
  if (!Array.isArray(values)) return [];
  const seen = new Set<string>();
  const result: string[] = [];
  for (const entry of values) {
    if (typeof entry !== 'string') continue;
    const trimmed = entry.trim();
    if (!trimmed) continue;
    if (trimmed.includes('\0') || trimmed.includes('\r') || trimmed.includes('\n')) {
      continue;
    }
    if (!seen.has(trimmed)) {
      seen.add(trimmed);
      result.push(trimmed);
    }
  }
  return result;
}

export function normalizeOsSandboxConfig(
  raw?: Partial<OsSandboxConfig> | null,
): NormalizedOsSandboxConfig {
  const defaults = createDefaultOsSandboxConfig();
  if (!raw || typeof raw !== 'object') {
    return defaults;
  }

  const rawBinary =
    typeof raw.binaryPath === 'string' ? raw.binaryPath.trim() : undefined;
  const binaryPath =
    rawBinary &&
    !rawBinary.includes('\0') &&
    !rawBinary.includes('\r') &&
    !rawBinary.includes('\n')
      ? rawBinary
      : undefined;
  const blockedLocalhostPorts = normalizePortList(raw.blockedLocalhostPorts);

  return {
    enabled: typeof raw.enabled === 'boolean' ? raw.enabled : defaults.enabled,
    backend: isOsSandboxBackend(raw.backend) ? raw.backend : defaults.backend,
    onUnavailable: isOsSandboxUnavailableBehavior(raw.onUnavailable)
      ? raw.onUnavailable
      : defaults.onUnavailable,
    networkMode: isOsSandboxNetworkMode(raw.networkMode)
      ? raw.networkMode
      : defaults.networkMode,
    allowedDomains:
      raw.allowedDomains !== undefined
        ? normalizeSandboxDomainList(raw.allowedDomains)
        : defaults.allowedDomains,
    allowLocalhostNetwork:
      typeof raw.allowLocalhostNetwork === 'boolean'
        ? raw.allowLocalhostNetwork
        : defaults.allowLocalhostNetwork,
    additionalWritablePaths:
      raw.additionalWritablePaths !== undefined
        ? normalizeStringPathArray(raw.additionalWritablePaths)
        : defaults.additionalWritablePaths,
    deniedReadPaths:
      raw.deniedReadPaths !== undefined
        ? normalizeStringPathArray(raw.deniedReadPaths)
        : defaults.deniedReadPaths,
    denyDefaultSensitiveReadPaths:
      typeof raw.denyDefaultSensitiveReadPaths === 'boolean'
        ? raw.denyDefaultSensitiveReadPaths
        : defaults.denyDefaultSensitiveReadPaths,
    isolateTmp:
      typeof raw.isolateTmp === 'boolean' ? raw.isolateTmp : defaults.isolateTmp,
    ...(binaryPath ? { binaryPath } : {}),
    ...(blockedLocalhostPorts.length > 0 ? { blockedLocalhostPorts } : {}),
  };
}
