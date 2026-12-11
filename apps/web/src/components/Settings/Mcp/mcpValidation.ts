import type { McpOAuthEntry, McpServerEntry } from './McpEditModal.js';
import { t } from '../../../i18n/index.js';

export interface McpValidationInput {
  id: string;
  isEditing: boolean;
  oldId?: string;
  existingIds: string[];
  transport: 'stdio' | 'http' | 'sse';
  command: string;
  args: string[];
  serverUrl: string;
  cwd: string;
  requiresApproval: boolean;
  disabled?: boolean;
  envList: Array<{ key: string; value: string }>;
  headerList?: Array<{ key: string; value: string }>;
  oauth?: {
    enabled?: boolean;
    clientId?: string;
    clientSecret?: string;
    scopes?: string;
  };
}

export interface McpValidationResult {
  isValid: boolean;
  error: string | null;
  cleanId?: string;
  config?: McpServerEntry;
}

function buildKeyValueMap(
  items?: Array<{ key: string; value: string }>,
): Record<string, string> | undefined {
  if (!items || items.length === 0) return undefined;
  const map: Record<string, string> = {};
  for (const item of items) {
    const k = item.key.trim();
    if (k) {
      map[k] = item.value;
    }
  }
  return Object.keys(map).length > 0 ? map : undefined;
}

export function cleanServerId(id: string): string {
  return id.trim().toLowerCase().replace(/[^a-z0-9_-]/g, '-');
}

export function validateAndBuildMcpServer(input: McpValidationInput): McpValidationResult {
  const cleanId = cleanServerId(input.id);
  if (!cleanId) {
    return {
      isValid: false,
      error: t('mcp.validation.invalidId'),
    };
  }

  if (!input.isEditing && input.existingIds.includes(cleanId)) {
    return {
      isValid: false,
      error: t('mcp.validation.duplicateId', { id: cleanId }),
    };
  }

  if (input.isEditing && input.oldId && cleanId !== input.oldId && input.existingIds.includes(cleanId)) {
    return {
      isValid: false,
      error: t('mcp.validation.duplicateId', { id: cleanId }),
    };
  }

  const newConfig: McpServerEntry = {
    requiresApproval: input.requiresApproval,
    disabled: input.disabled ?? false,
  };

  if (input.transport === 'http' || input.transport === 'sse') {
    const trimmedUrl = input.serverUrl.trim();
    if (!trimmedUrl) {
      return {
        isValid: false,
        error: t('mcp.validation.invalidHttpUrl'),
      };
    }

    let parsedUrl: URL;
    try {
      parsedUrl = new URL(trimmedUrl);
    } catch {
      return {
        isValid: false,
        error: t('mcp.validation.invalidHttpUrl'),
      };
    }

    if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
      return {
        isValid: false,
        error: t('mcp.validation.invalidHttpUrl'),
      };
    }

    newConfig.type = 'http';
    newConfig.url = trimmedUrl;

    const headersMap = buildKeyValueMap(input.headerList);
    if (headersMap) {
      newConfig.headers = headersMap;
    }

    if (input.oauth) {
      const clientId = input.oauth.clientId?.trim() || '';
      const clientSecret = input.oauth.clientSecret?.trim() || '';
      const scopes = (input.oauth.scopes || '')
        .split(/[\s,]+/)
        .map((s) => s.trim())
        .filter(Boolean);

      if (input.oauth.enabled || clientId || clientSecret || scopes.length > 0) {
        const oauthConfig: McpOAuthEntry = {
          enabled: true,
        };
        if (clientId) oauthConfig.clientId = clientId;
        if (clientSecret) oauthConfig.clientSecret = clientSecret;
        if (scopes.length > 0) oauthConfig.scopes = scopes;
        newConfig.oauth = oauthConfig;
      }
    }
  } else {
    const trimmedCommand = input.command.trim();
    if (!trimmedCommand) {
      return {
        isValid: false,
        error: t('mcp.validation.commandRequired'),
      };
    }
    newConfig.command = trimmedCommand;

    if (input.args.length > 0) {
      newConfig.args = [...input.args];
    }

    if (input.cwd.trim()) {
      newConfig.cwd = input.cwd.trim();
    }

    const envMap = buildKeyValueMap(input.envList);
    if (envMap) {
      newConfig.env = envMap;
    }
  }

  return {
    isValid: true,
    error: null,
    cleanId,
    config: newConfig,
  };
}
