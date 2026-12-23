import { isLocalHostname } from './localOnly.js';
import { stripTrailingChars } from './stringUtils.js';

/**
 * Checks whether a hostname targets cloud metadata endpoints or link-local ranges
 * (`169.254.0.0/16`, `fe80::/10`, `::ffff:169.254.*`, `fd00:ec2::254`,
 * `metadata.google.internal`, `metadata.goog`).
 */
export function isUnsafeMetadataHost(rawHost: string): boolean {
  let host = stripTrailingChars(rawHost.trim().toLowerCase(), '.');
  if (host.startsWith('[') && host.endsWith(']')) {
    host = host.slice(1, -1);
  }
  const zoneIdx = host.indexOf('%');
  if (zoneIdx !== -1) {
    host = host.slice(0, zoneIdx);
  }
  if (!host) {
    return true;
  }

  if (
    host === 'metadata.google.internal' ||
    host.endsWith('.metadata.google.internal') ||
    host === 'metadata.goog' ||
    host.endsWith('.metadata.goog') ||
    host === 'fd00:ec2::254'
  ) {
    return true;
  }

  // IPv4 link-local / cloud metadata range 169.254.0.0/16
  if (/^169\.254\.\d{1,3}\.\d{1,3}$/.test(host)) {
    return true;
  }

  // IPv4-mapped IPv6 link-local (dotted-quad or WHATWG canonical hex ::ffff:a9fe:xxxx)
  if (/^(?:::ffff:|(?:0{1,4}:){5}ffff:)(?:169\.254\.\d{1,3}\.\d{1,3}|a9fe:[0-9a-f]{1,4})$/.test(host)) {
    return true;
  }

  // IPv6 link-local fe80::/10 (fe80..febf)
  if (/^fe[89ab][0-9a-f](?::|$)/.test(host)) {
    return true;
  }

  return false;
}

/**
 * Checks whether a schemeless host/URL string refers strictly to a local loopback host.
 */
export function hasLocalHostnameWithoutScheme(rawUrl: string): boolean {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return false;
  }
  try {
    const parsed = new URL(`http://${trimmed}`);
    return isLocalHostname(parsed.hostname);
  } catch {
    return false;
  }
}
