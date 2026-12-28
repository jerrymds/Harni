/**
 * Browser- and Node-compatible IPv4/IPv6 parsing and CIDR classification utilities.
 * Zero external dependencies.
 */

function stripIpBracketsAndTrailingDot(rawHost: string): string {
  let host = rawHost.trim().toLowerCase();
  if (!host) return '';
  if (host.startsWith('[') && host.endsWith(']')) {
    host = host.slice(1, -1).trim();
  }
  while (host.endsWith('.')) {
    host = host.slice(0, -1);
  }
  return host;
}

/**
 * Strictly parses a dotted-quad IPv4 address into 4 octets (0..255).
 * Rejects leading/trailing invalid characters, out-of-range numbers, and non-4-part strings.
 */
export function parseIpv4Bytes(rawHost: string): [number, number, number, number] | null {
  if (!rawHost || typeof rawHost !== 'string') return null;
  const host = stripIpBracketsAndTrailingDot(rawHost);
  if (!host) return null;

  const parts = host.split('.');
  if (parts.length !== 4) return null;

  const octets: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const num = Number(part);
    if (!Number.isInteger(num) || num < 0 || num > 255) return null;
    octets.push(num);
  }

  return [octets[0]!, octets[1]!, octets[2]!, octets[3]!];
}

function parseIpv6GroupList(groups: string[]): number[] | null {
  const words: number[] = [];
  for (let i = 0; i < groups.length; i++) {
    const group = groups[i]!;
    if (!group) return null;
    if (group.includes('.')) {
      // Embedded IPv4 is only valid as the final segment
      if (i !== groups.length - 1) return null;
      const v4 = parseIpv4Bytes(group);
      if (!v4) return null;
      words.push((v4[0] << 8) | v4[1], (v4[2] << 8) | v4[3]);
    } else {
      if (!/^[0-9a-f]{1,4}$/.test(group)) return null;
      words.push(parseInt(group, 16));
    }
  }
  return words;
}

/**
 * Parses an IPv6 literal (with optional brackets, trailing dot, or %zone suffix)
 * into a 16-byte Uint8Array. Handles `::` compression (at most once) and embedded IPv4 tails.
 */
export function parseIpv6Bytes(rawHost: string): Uint8Array | null {
  if (!rawHost || typeof rawHost !== 'string') return null;
  let host = stripIpBracketsAndTrailingDot(rawHost);
  if (!host) return null;

  const zoneIdx = host.indexOf('%');
  if (zoneIdx !== -1) {
    host = host.slice(0, zoneIdx);
  }
  while (host.endsWith('.')) {
    host = host.slice(0, -1);
  }
  if (!host || !host.includes(':')) return null;

  const compressionParts = host.split('::');
  if (compressionParts.length > 2) return null;

  let words: number[];
  if (compressionParts.length === 2) {
    const [leftRaw, rightRaw] = compressionParts;
    const leftGroups = leftRaw ? leftRaw.split(':') : [];
    const rightGroups = rightRaw ? rightRaw.split(':') : [];
    const leftWords = parseIpv6GroupList(leftGroups);
    const rightWords = parseIpv6GroupList(rightGroups);
    if (!leftWords || !rightWords) return null;
    // Embedded IPv4 is not valid before `::`
    if (leftRaw && leftRaw.includes('.')) return null;
    const missing = 8 - (leftWords.length + rightWords.length);
    if (missing < 1) return null;
    words = [...leftWords, ...new Array<number>(missing).fill(0), ...rightWords];
  } else {
    const parsed = parseIpv6GroupList(host.split(':'));
    if (!parsed || parsed.length !== 8) return null;
    words = parsed;
  }

  if (words.length !== 8) return null;
  const bytes = new Uint8Array(16);
  for (let i = 0; i < 8; i++) {
    const word = words[i]!;
    bytes[i * 2] = (word >> 8) & 0xff;
    bytes[i * 2 + 1] = word & 0xff;
  }
  return bytes;
}

/**
 * Extracts embedded IPv4 bytes from IPv4-mapped (`::ffff:0:0/96`)
 * or NAT64 well-known prefix (`64:ff9b::/96`) IPv6 addresses.
 */
export function extractEmbeddedIpv4Bytes(
  ipv6: Uint8Array,
): [number, number, number, number] | null {
  if (ipv6.length !== 16) return null;

  // ::ffff:0:0/96 (IPv4-mapped IPv6)
  let isIpv4Mapped = ipv6[10] === 0xff && ipv6[11] === 0xff;
  if (isIpv4Mapped) {
    for (let i = 0; i < 10; i++) {
      if (ipv6[i] !== 0) {
        isIpv4Mapped = false;
        break;
      }
    }
    if (isIpv4Mapped) {
      return [ipv6[12]!, ipv6[13]!, ipv6[14]!, ipv6[15]!];
    }
  }

  // 64:ff9b::/96 (NAT64 well-known prefix)
  let isNat64 =
    ipv6[0] === 0x00 &&
    ipv6[1] === 0x64 &&
    ipv6[2] === 0xff &&
    ipv6[3] === 0x9b;
  if (isNat64) {
    for (let i = 4; i < 12; i++) {
      if (ipv6[i] !== 0) {
        isNat64 = false;
        break;
      }
    }
    if (isNat64) {
      return [ipv6[12]!, ipv6[13]!, ipv6[14]!, ipv6[15]!];
    }
  }

  return null;
}

const AWS_IMDSV2_IPV6_BYTES = new Uint8Array([
  0xfd, 0x00, 0x0e, 0xc2,
  0x00, 0x00, 0x00, 0x00,
  0x00, 0x00, 0x00, 0x00,
  0x00, 0x00, 0x02, 0x54,
]);

function matchesBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

/**
 * Checks whether an IP literal belongs to loopback or unspecified ranges:
 * - IPv4 (including embedded IPv4): `127.0.0.0/8`, `0.0.0.0/8`
 * - IPv6: `::1`, `::`
 */
export function isLoopbackOrUnspecifiedIp(rawHost: string): boolean {
  const v4 = parseIpv4Bytes(rawHost);
  if (v4) {
    return v4[0] === 127 || v4[0] === 0;
  }

  const v6 = parseIpv6Bytes(rawHost);
  if (!v6) return false;

  const embedded = extractEmbeddedIpv4Bytes(v6);
  if (embedded) {
    return embedded[0] === 127 || embedded[0] === 0;
  }

  let leadingZeroes = true;
  for (let i = 0; i < 15; i++) {
    if (v6[i] !== 0) {
      leadingZeroes = false;
      break;
    }
  }
  return leadingZeroes && (v6[15] === 0 || v6[15] === 1);
}

/**
 * Checks whether an IP literal targets link-local or cloud metadata ranges:
 * - IPv4 (including embedded IPv4): `169.254.0.0/16`
 * - IPv6: `fe80::/10`, `fd00:ec2::254`
 */
export function isMetadataOrLinkLocalIp(rawHost: string): boolean {
  const v4 = parseIpv4Bytes(rawHost);
  if (v4) {
    return v4[0] === 169 && v4[1] === 254;
  }

  const v6 = parseIpv6Bytes(rawHost);
  if (!v6) return false;

  const embedded = extractEmbeddedIpv4Bytes(v6);
  if (embedded) {
    return embedded[0] === 169 && embedded[1] === 254;
  }

  // fe80::/10
  if (v6[0] === 0xfe && (v6[1]! & 0xc0) === 0x80) {
    return true;
  }

  // AWS IMDSv2 fd00:ec2::254
  return matchesBytes(v6, AWS_IMDSV2_IPV6_BYTES);
}

/**
 * Checks whether an IP literal belongs to private/internal network ranges:
 * - IPv4 (including embedded IPv4): `10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`, `100.64.0.0/10`
 * - IPv6: `fc00::/7` (ULA), `fec0::/10` (deprecated site-local)
 */
export function isPrivateNetworkIp(rawHost: string): boolean {
  const v4 = parseIpv4Bytes(rawHost);
  if (v4) {
    return (
      v4[0] === 10 ||
      (v4[0] === 172 && (v4[1] & 0xf0) === 16) ||
      (v4[0] === 192 && v4[1] === 168) ||
      (v4[0] === 100 && (v4[1] & 0xc0) === 64)
    );
  }

  const v6 = parseIpv6Bytes(rawHost);
  if (!v6) return false;

  const embedded = extractEmbeddedIpv4Bytes(v6);
  if (embedded) {
    return (
      embedded[0] === 10 ||
      (embedded[0] === 172 && (embedded[1] & 0xf0) === 16) ||
      (embedded[0] === 192 && embedded[1] === 168) ||
      (embedded[0] === 100 && (embedded[1] & 0xc0) === 64)
    );
  }

  // fc00::/7 (ULA)
  if ((v6[0]! & 0xfe) === 0xfc) {
    return true;
  }

  // fec0::/10 (site-local)
  if (v6[0] === 0xfe && (v6[1]! & 0xc0) === 0xc0) {
    return true;
  }

  return false;
}
