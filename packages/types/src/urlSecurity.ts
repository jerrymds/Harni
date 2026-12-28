import { isMetadataOrLinkLocalIp } from './ipUtils.js';
import { isLocalHostname } from './localOnly.js';
import { stripTrailingChars } from './stringUtils.js';

/**
 * Checks whether a hostname targets cloud metadata endpoints or link-local ranges
 * (`169.254.0.0/16`, `fe80::/10`, `::ffff:169.254.*`, `64:ff9b::169.254.*`,
 * `fd00:ec2::254`, `metadata.google.internal`, `metadata.goog`).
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
    host.endsWith('.metadata.goog')
  ) {
    return true;
  }

  return isMetadataOrLinkLocalIp(host);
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
