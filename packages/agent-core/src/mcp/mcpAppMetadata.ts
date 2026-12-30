import {
  isUnsafeMetadataHost,
  MCP_APP_AGY_UI_META_KEY,
  MCP_APP_RESOURCE_URI_PREFIX,
  type McpAppCspConfig,
  type McpAppEntrypoint,
  type McpAppToolUiMeta,
  type McpToolVisibility,
} from '@harni/types';
import type { McpResourceContent, McpToolInfo } from './mcpTypes.js';

/** Typed error for MCP Apps validation, access control, and resource limits. */
export class McpAppError extends Error {
  public readonly code: string;
  public readonly statusCode: number;

  constructor(statusCode: number, code: string, message: string) {
    super(message);
    this.name = 'McpAppError';
    this.statusCode = statusCode;
    this.code = code;
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Parse SEP-1865 and Antigravity UI metadata from an MCP tool definition. */
export function parseMcpToolUiMeta(tool: McpToolInfo): McpAppToolUiMeta {
  const meta = isPlainObject(tool._meta) ? tool._meta : undefined;
  const uiObj = meta && isPlainObject(meta.ui) ? meta.ui : undefined;

  let resourceUri: string | undefined;
  const rawResourceUri =
    typeof uiObj?.resourceUri === 'string'
      ? uiObj.resourceUri
      : typeof meta?.['ui/resourceUri'] === 'string'
        ? meta['ui/resourceUri']
        : undefined;

  if (rawResourceUri) {
    const trimmed = rawResourceUri.trim();
    if (trimmed.startsWith(MCP_APP_RESOURCE_URI_PREFIX) && trimmed.length > MCP_APP_RESOURCE_URI_PREFIX.length) {
      resourceUri = trimmed;
    }
  }

  let visibility: McpToolVisibility[] = ['model', 'app'];
  if (Array.isArray(uiObj?.visibility)) {
    const filtered: McpToolVisibility[] = [];
    for (const item of uiObj.visibility) {
      if ((item === 'model' || item === 'app') && !filtered.includes(item)) {
        filtered.push(item);
      }
    }
    if (filtered.length > 0) {
      visibility = filtered;
    }
  }

  const entrypoints: McpAppEntrypoint[] = [];
  if (resourceUri && meta) {
    const agyUi = isPlainObject(meta[MCP_APP_AGY_UI_META_KEY])
      ? (meta[MCP_APP_AGY_UI_META_KEY] as Record<string, unknown>)
      : undefined;
    if (Array.isArray(agyUi?.entrypoints)) {
      for (const rawEp of agyUi.entrypoints) {
        if (!isPlainObject(rawEp)) continue;
        const type = rawEp.type;
        if (type !== 'aux_pane' && type !== 'global') continue;
        const ep: McpAppEntrypoint = { type };
        if (typeof rawEp.title === 'string' && rawEp.title.trim().length > 0) {
          ep.title = rawEp.title.trim();
        }
        if (type === 'aux_pane' && typeof rawEp.hideFloatingComposer === 'boolean') {
          ep.hideFloatingComposer = rawEp.hideFloatingComposer;
        }
        entrypoints.push(ep);
      }
    }
  }

  return {
    ...(resourceUri ? { resourceUri } : {}),
    visibility,
    entrypoints,
  };
}

/** Whether a tool is visible to and callable by the LLM model. */
export function isToolVisibleToModel(meta: McpAppToolUiMeta): boolean {
  return meta.visibility.includes('model');
}

/** Whether a tool is visible to and callable by an embedded MCP App view. */
export function isToolVisibleToApp(meta: McpAppToolUiMeta): boolean {
  return meta.visibility.includes('app');
}

/** Match `text/html;profile=mcp-app` MIME type (case-insensitive, allowing trailing parameters). */
export function isMcpAppMimeType(mimeType?: string): boolean {
  if (!mimeType || typeof mimeType !== 'string') return false;
  const parts = mimeType.split(';').map((p) => p.trim().toLowerCase()).filter(Boolean);
  if (parts.length < 2 || parts[0] !== 'text/html') return false;
  return parts.slice(1).some((param) => {
    const eqIdx = param.indexOf('=');
    if (eqIdx === -1) return false;
    const key = param.slice(0, eqIdx).trim();
    const rawVal = param.slice(eqIdx + 1).trim();
    const val = rawVal.replace(/^"|"$/g, '');
    return key === 'profile' && val === 'mcp-app';
  });
}

function isBlockedCspHost(rawHost: string): boolean {
  const unbracketed = rawHost.trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (!unbracketed) return true;
  if (
    unbracketed === 'localhost' ||
    unbracketed.endsWith('.localhost') ||
    unbracketed === '0.0.0.0' ||
    unbracketed === '::' ||
    unbracketed === '::1' ||
    /^127\./.test(unbracketed) ||
    /^::ffff:(127\.|7f)/i.test(unbracketed)
  ) {
    return true;
  }
  return isUnsafeMetadataHost(rawHost) || isUnsafeMetadataHost(unbracketed);
}

const CSP_ORIGIN_PATTERN = /^(https?|wss?):\/\/(\*\.)?([A-Za-z0-9.-]+|\[[0-9A-Fa-f:]+\])(?::(\d{1,5}))?$/i;

/**
 * Validate and normalize a single CSP origin entry from `_meta.ui.csp`.
 * Allows bare `http(s)` / `ws(s)` origins with optional `*.` subdomain wildcard and port.
 * Rejects paths, queries, fragments, userinfo, quotes, keywords, loopback, and metadata hosts.
 */
export function sanitizeCspOrigin(raw: string): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || /[\s'"`;\\]/.test(trimmed)) return null;

  const match = CSP_ORIGIN_PATTERN.exec(trimmed);
  if (!match) return null;

  const scheme = match[1]!.toLowerCase();
  const hasWildcard = Boolean(match[2]);
  const rawHost = match[3]!;
  const portStr = match[4];

  if (portStr !== undefined) {
    const portNum = Number(portStr);
    if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) {
      return null;
    }
  }

  const portSuffix = portStr !== undefined ? `:${Number(portStr)}` : '';

  if (hasWildcard) {
    if (rawHost.startsWith('[') || /^[\d.]+$/.test(rawHost)) {
      return null;
    }
    const lowerHost = rawHost.toLowerCase();
    const labels = lowerHost.split('.');
    if (labels.length < 2) {
      return null;
    }
    for (const label of labels) {
      if (!label || !/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(label)) {
        return null;
      }
    }
    if (isBlockedCspHost(lowerHost)) {
      return null;
    }
    return `${scheme}://*.${lowerHost}${portSuffix}`;
  }

  let parsed: URL;
  try {
    parsed = new URL(`${scheme}://${rawHost}${portSuffix}`);
  } catch {
    return null;
  }

  if (isBlockedCspHost(parsed.hostname) || isBlockedCspHost(rawHost)) {
    return null;
  }

  return `${scheme}://${parsed.hostname.toLowerCase()}${portSuffix}`;
}

function sanitizeDomainList(raw: unknown): string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const seen = new Set<string>();
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const sanitized = sanitizeCspOrigin(item);
    if (sanitized) {
      seen.add(sanitized);
    }
  }
  return seen.size > 0 ? Array.from(seen) : undefined;
}

/** Parse `_meta.ui` and `_meta["com.google.antigravity/ui"]` from an MCP App resource. */
export function parseMcpResourceUiMeta(resource: McpResourceContent): {
  csp?: McpAppCspConfig;
  prefersBorder?: boolean;
  scrollable: boolean;
} {
  const meta = isPlainObject(resource._meta) ? resource._meta : undefined;
  const uiObj = meta && isPlainObject(meta.ui) ? meta.ui : undefined;
  const agyUi =
    meta && isPlainObject(meta[MCP_APP_AGY_UI_META_KEY])
      ? (meta[MCP_APP_AGY_UI_META_KEY] as Record<string, unknown>)
      : undefined;

  let csp: McpAppCspConfig | undefined;
  if (uiObj && isPlainObject(uiObj.csp)) {
    const connectDomains = sanitizeDomainList(uiObj.csp.connectDomains);
    const resourceDomains = sanitizeDomainList(uiObj.csp.resourceDomains);
    const frameDomains = sanitizeDomainList(uiObj.csp.frameDomains);
    const baseUriDomains = sanitizeDomainList(uiObj.csp.baseUriDomains);
    if (connectDomains || resourceDomains || frameDomains || baseUriDomains) {
      csp = {
        ...(connectDomains ? { connectDomains } : {}),
        ...(resourceDomains ? { resourceDomains } : {}),
        ...(frameDomains ? { frameDomains } : {}),
        ...(baseUriDomains ? { baseUriDomains } : {}),
      };
    }
  }

  const prefersBorder = typeof uiObj?.prefersBorder === 'boolean' ? uiObj.prefersBorder : undefined;
  const scrollable = typeof agyUi?.scrollable === 'boolean' ? agyUi.scrollable : true;

  return {
    ...(csp ? { csp } : {}),
    ...(prefersBorder !== undefined ? { prefersBorder } : {}),
    scrollable,
  };
}

/** Build a strict SEP-1865 Content-Security-Policy string for an MCP App document. */
export function buildMcpAppCspHeader(csp?: McpAppCspConfig): string {
  const resources = csp?.resourceDomains?.length ? ` ${csp.resourceDomains.join(' ')}` : '';
  const connectSrc = csp?.connectDomains?.length ? csp.connectDomains.join(' ') : "'none'";
  const frameSrc = csp?.frameDomains?.length ? csp.frameDomains.join(' ') : "'none'";
  const baseUri = csp?.baseUriDomains?.length ? csp.baseUriDomains.join(' ') : "'none'";

  return [
    "default-src 'none'",
    `script-src 'unsafe-inline'${resources}`,
    `style-src 'unsafe-inline'${resources}`,
    `img-src data: blob:${resources}`,
    `font-src data: blob:${resources}`,
    `media-src data: blob:${resources}`,
    `connect-src ${connectSrc}`,
    `frame-src ${frameSrc}`,
    `base-uri ${baseUri}`,
    "form-action 'none'",
    "object-src 'none'",
  ].join('; ');
}

function escapeHtmlAttribute(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/** Inject a CSP `<meta http-equiv="Content-Security-Policy">` tag into an MCP App HTML document. */
export function injectCspIntoMcpAppHtml(html: string, cspHeader: string): string {
  const metaTag = `<meta http-equiv="Content-Security-Policy" content="${escapeHtmlAttribute(cspHeader)}">`;
  const headMatch = /<head(?:\s[^>]*)?>/i.exec(html);
  if (headMatch && headMatch.index !== undefined) {
    const insertAt = headMatch.index + headMatch[0].length;
    return `${html.slice(0, insertAt)}${metaTag}${html.slice(insertAt)}`;
  }

  const htmlMatch = /<html(?:\s[^>]*)?>/i.exec(html);
  if (htmlMatch && htmlMatch.index !== undefined) {
    const insertAt = htmlMatch.index + htmlMatch[0].length;
    return `${html.slice(0, insertAt)}<head>${metaTag}</head>${html.slice(insertAt)}`;
  }

  return `${metaTag}${html}`;
}
