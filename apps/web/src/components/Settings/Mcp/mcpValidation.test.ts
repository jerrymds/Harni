import { describe, it, expect } from 'vitest';
import { cleanServerId, validateAndBuildMcpServer } from './mcpValidation.js';

describe('mcpValidation', () => {
  describe('cleanServerId', () => {
    it('normalizes uppercase and special characters to lowercase dashes', () => {
      expect(cleanServerId('My Test Server!')).toBe('my-test-server-');
      expect(cleanServerId('  github_tool  ')).toBe('github_tool');
      expect(cleanServerId('Server@123')).toBe('server-123');
    });
  });

  describe('validateAndBuildMcpServer', () => {
    const baseInput = {
      id: 'my-server',
      isEditing: false,
      existingIds: ['existing-1', 'existing-2'],
      transport: 'stdio' as const,
      command: 'npx',
      args: ['-y', '@modelcontextprotocol/server-filesystem'],
      serverUrl: '',
      cwd: '/workspace',
      requiresApproval: true,
      disabled: false,
      envList: [
        { key: 'API_KEY', value: 'secret123' },
        { key: ' ', value: 'ignored' },
      ],
    };

    it('successfully validates and builds a stdio server entry', () => {
      const res = validateAndBuildMcpServer(baseInput);
      expect(res.isValid).toBe(true);
      expect(res.error).toBeNull();
      expect(res.cleanId).toBe('my-server');
      expect(res.config).toEqual({
        command: 'npx',
        args: ['-y', '@modelcontextprotocol/server-filesystem'],
        cwd: '/workspace',
        requiresApproval: true,
        disabled: false,
        env: {
          API_KEY: 'secret123',
        },
      });
    });

    it('rejects empty or whitespace-only id', () => {
      const res = validateAndBuildMcpServer({ ...baseInput, id: '   ' });
      expect(res.isValid).toBe(false);
      expect(res.error).toBe('請輸入合法的伺服器識別名稱');
    });

    it('rejects duplicate id when creating new server', () => {
      const res = validateAndBuildMcpServer({ ...baseInput, id: 'existing-1' });
      expect(res.isValid).toBe(false);
      expect(res.error).toContain('已存在同名的伺服器');
    });

    it('allows keeping the same id when editing existing server', () => {
      const res = validateAndBuildMcpServer({
        ...baseInput,
        id: 'existing-1',
        isEditing: true,
        oldId: 'existing-1',
      });
      expect(res.isValid).toBe(true);
      expect(res.cleanId).toBe('existing-1');
    });

    it('rejects renaming to another existing id when editing', () => {
      const res = validateAndBuildMcpServer({
        ...baseInput,
        id: 'existing-2',
        isEditing: true,
        oldId: 'existing-1',
      });
      expect(res.isValid).toBe(false);
      expect(res.error).toContain('已存在同名的伺服器');
    });

    it('rejects empty command for stdio server', () => {
      const res = validateAndBuildMcpServer({ ...baseInput, command: '  ' });
      expect(res.isValid).toBe(false);
      expect(res.error).toBe('請輸入欲執行的指令 (Command)');
    });

    it('normalizes legacy sse transport to http type and url', () => {
      const res = validateAndBuildMcpServer({
        ...baseInput,
        transport: 'sse',
        serverUrl: 'https://mcp.example.com/sse',
      });
      expect(res.isValid).toBe(true);
      expect(res.config).toEqual({
        type: 'http',
        url: 'https://mcp.example.com/sse',
        requiresApproval: true,
        disabled: false,
      });
    });

    it('rejects empty serverUrl for sse transport', () => {
      const res = validateAndBuildMcpServer({
        ...baseInput,
        transport: 'sse',
        serverUrl: '   ',
      });
      expect(res.isValid).toBe(false);
      expect(res.error).toBe('請輸入合法的 http:// 或 https:// MCP 伺服器 URL');
    });

    it('validates and builds an http server with custom headers and oauth config', () => {
      const res = validateAndBuildMcpServer({
        ...baseInput,
        transport: 'http',
        serverUrl: '  https://mcp.example.com/mcp  ',
        headerList: [
          { key: 'Authorization', value: 'Bearer secret-token' },
          { key: 'X-Custom-Header', value: 'custom-value' },
          { key: '  ', value: 'ignored' },
        ],
        oauth: {
          enabled: true,
          clientId: ' my-client-id ',
          clientSecret: ' my-client-secret ',
          scopes: 'mcp:tools, read:data  write:data ',
        },
      });
      expect(res.isValid).toBe(true);
      expect(res.error).toBeNull();
      expect(res.config).toEqual({
        type: 'http',
        url: 'https://mcp.example.com/mcp',
        headers: {
          Authorization: 'Bearer secret-token',
          'X-Custom-Header': 'custom-value',
        },
        oauth: {
          enabled: true,
          clientId: 'my-client-id',
          clientSecret: 'my-client-secret',
          scopes: ['mcp:tools', 'read:data', 'write:data'],
        },
        requiresApproval: true,
        disabled: false,
      });
    });

    it('builds oauth entry when enabled for dynamic client registration without client credentials', () => {
      const res = validateAndBuildMcpServer({
        ...baseInput,
        transport: 'http',
        serverUrl: 'http://localhost:8080/mcp',
        oauth: {
          enabled: true,
          clientId: '',
          clientSecret: '',
          scopes: '  ',
        },
      });
      expect(res.isValid).toBe(true);
      expect(res.config).toEqual({
        type: 'http',
        url: 'http://localhost:8080/mcp',
        oauth: {
          enabled: true,
        },
        requiresApproval: true,
        disabled: false,
      });
    });

    it('omits oauth and headers when disabled and empty', () => {
      const res = validateAndBuildMcpServer({
        ...baseInput,
        transport: 'http',
        serverUrl: 'https://mcp.example.com/mcp',
        headerList: [{ key: '  ', value: 'x' }],
        oauth: {
          enabled: false,
          clientId: '  ',
          clientSecret: '',
          scopes: '',
        },
      });
      expect(res.isValid).toBe(true);
      expect(res.config).toEqual({
        type: 'http',
        url: 'https://mcp.example.com/mcp',
        requiresApproval: true,
        disabled: false,
      });
    });

    it('rejects malformed or unsupported protocol URLs for http transport', () => {
      for (const badUrl of ['', '   ', 'not-a-url', 'javascript:alert(1)', 'ftp://mcp.example.com/mcp']) {
        const res = validateAndBuildMcpServer({
          ...baseInput,
          transport: 'http',
          serverUrl: badUrl,
        });
        expect(res.isValid).toBe(false);
        expect(res.error).toBe('請輸入合法的 http:// 或 https:// MCP 伺服器 URL');
      }
    });
  });
});
