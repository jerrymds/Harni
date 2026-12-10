import type { McpServerEntry } from './McpEditModal.js';
import { t } from '../../../i18n/index.js';

export interface McpValidationInput {
  id: string;
  isEditing: boolean;
  oldId?: string;
  existingIds: string[];
  transport: 'stdio' | 'sse';
  command: string;
  args: string[];
  serverUrl: string;
  cwd: string;
  requiresApproval: boolean;
  disabled?: boolean;
  envList: Array<{ key: string; value: string }>;
}

export interface McpValidationResult {
  isValid: boolean;
  error: string | null;
  cleanId?: string;
  config?: McpServerEntry;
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

  if (input.transport === 'sse') {
    const trimmedUrl = input.serverUrl.trim();
    if (!trimmedUrl) {
      return {
        isValid: false,
        error: t('mcp.validation.sseUrlRequired'),
      };
    }
    newConfig.serverUrl = trimmedUrl;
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

    const envMap: Record<string, string> = {};
    for (const item of input.envList) {
      const k = item.key.trim();
      if (k) {
        envMap[k] = item.value;
      }
    }

    if (Object.keys(envMap).length > 0) {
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
