import { t } from '../../../i18n/index.js';

export interface McpPreset {
  id: string;
  name: string;
  badge: string;
  description: string;
  category: 'dev' | 'data' | 'search' | 'browser' | 'utility';
  command: string;
  args: string[];
  env: Record<string, string>;
  envDescriptions?: Record<string, string>;
  serverUrl?: string;
  requiresApproval?: boolean;
  npmPackage?: string;
  docUrl?: string;
}

export function getMcpPresets(): McpPreset[] {
  return [
    {
      id: 'github',
      name: t('mcp.presets.github.name'),
      badge: t('mcp.presets.github.badge'),
      description: t('mcp.presets.github.description'),
      category: 'dev',
      command: 'npx',
      args: ['-y', '@modelcontextprotocol/server-github'],
      env: {
        GITHUB_PERSONAL_ACCESS_TOKEN: '',
      },
      envDescriptions: {
        GITHUB_PERSONAL_ACCESS_TOKEN: t('mcp.presets.github.envTokenDesc'),
      },
      npmPackage: '@modelcontextprotocol/server-github',
      requiresApproval: true,
    },
    {
      id: 'postgres',
      name: t('mcp.presets.postgres.name'),
      badge: t('mcp.presets.postgres.badge'),
      description: t('mcp.presets.postgres.description'),
      category: 'data',
      command: 'npx',
      args: ['-y', '@modelcontextprotocol/server-postgres', 'postgresql://localhost:5432/mydb'],
      env: {},
      npmPackage: '@modelcontextprotocol/server-postgres',
      requiresApproval: true,
    },
    {
      id: 'sqlite',
      name: t('mcp.presets.sqlite.name'),
      badge: t('mcp.presets.sqlite.badge'),
      description: t('mcp.presets.sqlite.description'),
      category: 'data',
      command: 'uvx',
      args: ['mcp-server-sqlite', '--db-path', './data.db'],
      env: {},
      requiresApproval: true,
    },
    {
      id: 'filesystem',
      name: t('mcp.presets.filesystem.name'),
      badge: t('mcp.presets.filesystem.badge'),
      description: t('mcp.presets.filesystem.description'),
      category: 'utility',
      command: 'npx',
      args: ['-y', '@modelcontextprotocol/server-filesystem', './'],
      env: {},
      npmPackage: '@modelcontextprotocol/server-filesystem',
      requiresApproval: true,
    },
    {
      id: 'brave-search',
      name: t('mcp.presets.braveSearch.name'),
      badge: t('mcp.presets.braveSearch.badge'),
      description: t('mcp.presets.braveSearch.description'),
      category: 'search',
      command: 'npx',
      args: ['-y', '@modelcontextprotocol/server-brave-search'],
      env: {
        BRAVE_API_KEY: '',
      },
      envDescriptions: {
        BRAVE_API_KEY: t('mcp.presets.braveSearch.envApiKeyDesc'),
      },
      npmPackage: '@modelcontextprotocol/server-brave-search',
      requiresApproval: false,
    },
    {
      id: 'fetch',
      name: t('mcp.presets.fetch.name'),
      badge: t('mcp.presets.fetch.badge'),
      description: t('mcp.presets.fetch.description'),
      category: 'search',
      command: 'npx',
      args: ['-y', '@modelcontextprotocol/server-fetch'],
      env: {},
      npmPackage: '@modelcontextprotocol/server-fetch',
      requiresApproval: false,
    },
    {
      id: 'puppeteer',
      name: t('mcp.presets.puppeteer.name'),
      badge: t('mcp.presets.puppeteer.badge'),
      description: t('mcp.presets.puppeteer.description'),
      category: 'browser',
      command: 'npx',
      args: ['-y', '@modelcontextprotocol/server-puppeteer'],
      env: {},
      npmPackage: '@modelcontextprotocol/server-puppeteer',
      requiresApproval: true,
    },
    {
      id: 'memory',
      name: t('mcp.presets.memory.name'),
      badge: t('mcp.presets.memory.badge'),
      description: t('mcp.presets.memory.description'),
      category: 'utility',
      command: 'npx',
      args: ['-y', '@modelcontextprotocol/server-memory'],
      env: {},
      npmPackage: '@modelcontextprotocol/server-memory',
      requiresApproval: false,
    },
  ];
}

export const MCP_PRESETS: McpPreset[] = getMcpPresets();
