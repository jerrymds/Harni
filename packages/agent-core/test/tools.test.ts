import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { SyntaxDiagnosticsPlugin, ToolRegistry } from '../src/index.js';

describe('ToolRegistry & Built-in File Operations', () => {
  const tempTestDir = path.resolve('temp_test_tools_workspace');

  beforeAll(async () => {
    await fs.mkdir(tempTestDir, { recursive: true });
  });

  afterAll(async () => {
    await fs.rm(tempTestDir, { recursive: true, force: true });
  });

  it('registers all default tools', () => {
    const registry = new ToolRegistry(true);
    expect(registry.getAllTools().length).toBe(18);
    expect(registry.getTool('invoke_subagent')).toBeDefined();
    expect(registry.getTool('write_file')).toBeDefined();
    expect(registry.getTool('edit_file')).toBeDefined();
    expect(registry.getTool('run_command')).toBeDefined();
    expect(registry.getTool('write_to_file')).toBeDefined();
    expect(registry.getTool('replace_file_content')).toBeDefined();
    expect(registry.getTool('execute_command')).toBeDefined();
    expect(registry.getTool('send_message')).toBeDefined();
    expect(registry.getTool('manage_subagents')).toBeDefined();
    expect(registry.getTool('define_subagent')).toBeDefined();
    expect(registry.getTool('ask_question')).toBeDefined();
    expect(registry.getTool('contrastive_probe')).toBeDefined();
    expect(registry.getTool('schedule')).toBeDefined();
    expect(registry.getTool('swarm')).toBeDefined();
    expect(registry.getTool('swarm_wait')).toBeDefined();
    expect(registry.getTool('memory_search')).toBeDefined();
    expect(registry.getTool('memory_save')).toBeDefined();
    expect(registry.getTool('memory_forget')).toBeDefined();
  });

  it('resolves run_command and execute_command aliases with approval required', () => {
    const registry = new ToolRegistry(true);
    const runTool = registry.getTool('run_command');
    expect(runTool).toBeDefined();
    expect(runTool?.name).toBe('run_command');
    expect(runTool?.requiresApproval).toBe(true);

    const legacyExecTool = registry.getTool('execute_command');
    expect(legacyExecTool).toBeDefined();
    expect(legacyExecTool?.name).toBe('run_command');
    expect(legacyExecTool?.requiresApproval).toBe(true);
  });

  it('executes write_file and write_to_file (backward compatibility) and read_file', async () => {
    const registry = new ToolRegistry(true);
    const writeRes = await registry.executeTool(
      'write_file',
      { path: 'test.ts', content: 'export const value = 100;\nexport const name = "test";\n' },
      { workspaceRoot: tempTestDir },
    );
    expect(writeRes.isError).toBeFalsy();

    const readRes = await registry.executeTool(
      'read_file',
      { path: 'test.ts' },
      { workspaceRoot: tempTestDir },
    );
    expect(readRes.isError).toBeFalsy();
    expect(String(readRes.output)).toContain('export const value = 100;');

    const writeLegacyRes = await registry.executeTool(
      'write_to_file',
      { path: 'test.ts', content: 'export const value = 200;\nexport const name = "test";\n' },
      { workspaceRoot: tempTestDir },
    );
    expect(writeLegacyRes.isError).toBeFalsy();

    const readLegacyRes = await registry.executeTool(
      'read_file',
      { path: 'test.ts' },
      { workspaceRoot: tempTestDir },
    );
    expect(String(readLegacyRes.output)).toContain('export const value = 200;');
  });

  it('executes edit_file and replace_file_content (backward compatibility) and search_files', async () => {
    const registry = new ToolRegistry(true);
    const editRes = await registry.executeTool(
      'edit_file',
      { path: 'test.ts', targetContent: 'value = 200;', replacementContent: 'value = 500;' },
      { workspaceRoot: tempTestDir },
    );
    expect(editRes.isError).toBeFalsy();

    const replaceRes = await registry.executeTool(
      'replace_file_content',
      { path: 'test.ts', targetContent: 'value = 500;', replacementContent: 'value = 999;' },
      { workspaceRoot: tempTestDir },
    );
    expect(replaceRes.isError).toBeFalsy();

    const readAfterRes = await registry.executeTool(
      'read_file',
      { path: 'test.ts' },
      { workspaceRoot: tempTestDir },
    );
    expect(String(readAfterRes.output)).toContain('value = 999;');

    const searchRes = await registry.executeTool(
      'search_files',
      { query: 'value = 999' },
      { workspaceRoot: tempTestDir },
    );
    expect(searchRes.isError).toBeFalsy();
    expect(String(searchRes.output)).toContain('test.ts');
  });

  it('executes list_files', async () => {
    const registry = new ToolRegistry(true);
    const listRes = await registry.executeTool(
      'list_files',
      { path: '.' },
      { workspaceRoot: tempTestDir },
    );
    expect(listRes.isError).toBeFalsy();
    expect(String(listRes.output)).toContain('test.ts');
  });

  it('blocks path traversal security violations', async () => {
    const registry = new ToolRegistry(true);
    const pathEscapeRes = await registry.executeTool(
      'read_file',
      { path: '../../../../windows/system32/cmd.exe' },
      { workspaceRoot: tempTestDir },
    );
    expect(pathEscapeRes.isError).toBeTruthy();
    expect(String(pathEscapeRes.output)).toContain('Path traversal denied');
  });

  it('truncates overly long lines and ignores binary files in search_files', async () => {
    const registry = new ToolRegistry(true);
    // 1. Create a huge single-line file (500KB)
    const longLine = 'A'.repeat(200000) + ' TARGET_0050 ' + 'B'.repeat(200000);
    await fs.writeFile(path.join(tempTestDir, 'huge_cache.json'), longLine, 'utf-8');

    // 2. Create a fake binary database file containing the keyword
    const binaryBuffer = Buffer.concat([Buffer.from([0x00, 0x01, 0x02]), Buffer.from('TARGET_0050 in db'), Buffer.from([0x00])]);
    await fs.writeFile(path.join(tempTestDir, 'test.db'), binaryBuffer);

    const searchRes = await registry.executeTool(
      'search_files',
      { query: 'TARGET_0050' },
      { workspaceRoot: tempTestDir },
    );

    expect(searchRes.isError).toBeFalsy();
    const outputStr = String(searchRes.output);
    // Should contain matching file
    expect(outputStr).toContain('huge_cache.json');
    // Binary .db must be ignored
    expect(outputStr).not.toContain('test.db');
    // Output should be heavily truncated (not 400KB!)
    expect(outputStr.length).toBeLessThan(1000);
    expect(outputStr).toContain('TARGET_0050');
  });

  it('protects read_file against binary files', async () => {
    const registry = new ToolRegistry(true);
    const binFile = path.join(tempTestDir, 'binary_test.bin');
    await fs.writeFile(binFile, Buffer.from([0x00, 0xFF, 0xFE, 0x00]));

    const readRes = await registry.executeTool(
      'read_file',
      { path: 'binary_test.bin' },
      { workspaceRoot: tempTestDir },
    );
    expect(readRes.isError).toBeTruthy();
    expect(String(readRes.output)).toContain('二進位');
  });

  it('skips symlinks, redacts secrets, and rejects ReDoS regexes in search_files', async () => {
    const registry = new ToolRegistry(true);
    const os = await import('node:os');
    const outsideDir = await fs.mkdtemp(path.join(os.tmpdir(), 'harni-search-outside-'));
    const secretFile = path.join(outsideDir, 'outside.txt');
    const fakeSecret = 'sk-' + 'proj-' + 'ABCDEFGHIJKLMNOPQRSTUVWXYZ1234567890';
    await fs.writeFile(secretFile, `LEAK_TOKEN=${fakeSecret}\n`, 'utf-8');
    await fs.writeFile(path.join(tempTestDir, 'has_secret.txt'), `TOKEN_HERE=${fakeSecret}\n`, 'utf-8');

    const linkDir = path.join(tempTestDir, 'sym_outside_dir');
    try {
      await fs.symlink(outsideDir, linkDir, process.platform === 'win32' ? 'junction' : 'dir');
    } catch {
      // ignore if platform forbids symlinks
    }

    const linkFile = path.join(tempTestDir, 'sym_outside_file.txt');
    try {
      await fs.symlink(secretFile, linkFile, 'file');
    } catch {
      // non-admin Windows cannot create file symlinks
    }

    try {
      const searchSecret = await registry.executeTool(
        'search_files',
        { query: 'TOKEN_HERE' },
        { workspaceRoot: tempTestDir },
      );
      expect(searchSecret.isError).toBeFalsy();
      expect(String(searchSecret.output)).toContain('has_secret.txt');
      expect(String(searchSecret.output)).not.toContain(fakeSecret);

      const searchOutside = await registry.executeTool(
        'search_files',
        { query: 'LEAK_TOKEN' },
        { workspaceRoot: tempTestDir },
      );
      expect(searchOutside.isError).toBeFalsy();
      expect(String(searchOutside.output)).not.toContain('outside.txt');
      expect(String(searchOutside.output)).not.toContain(fakeSecret);
      expect(String(searchOutside.output)).toContain('No matches found');

      const longRegex = await registry.executeTool(
        'search_files',
        { query: 'a'.repeat(201), isRegex: true },
        { workspaceRoot: tempTestDir },
      );
      expect(longRegex.isError).toBe(true);
      expect(String(longRegex.output)).toMatch(/maximum allowed length/i);

      const redosRegex = await registry.executeTool(
        'search_files',
        { query: '(a+)+$', isRegex: true },
        { workspaceRoot: tempTestDir },
      );
      expect(redosRegex.isError).toBe(true);
      expect(String(redosRegex.output)).toMatch(/ReDoS/i);
    } finally {
      await fs.rm(linkDir, { recursive: true, force: true }).catch(() => {});
      await fs.rm(linkFile, { force: true }).catch(() => {});
      await fs.rm(outsideDir, { recursive: true, force: true }).catch(() => {});
    }
  });

  it('matches list_files wildcards linearly via globMatchLinear without backtracking', async () => {
    const registry = new ToolRegistry(true);
    await fs.writeFile(path.join(tempTestDir, 'alpha_beta_gamma.ts'), 'export const x = 1;\n', 'utf-8');
    const res = await registry.executeTool(
      'list_files',
      { path: '.', pattern: 'a*a*a*a*.ts' },
      { workspaceRoot: tempTestDir },
    );
    expect(res.isError).toBeFalsy();
    expect(String(res.output)).toContain('alpha_beta_gamma.ts');
  });

  it('redacts streaming terminal data and honors pre-aborted parentSignal in run_command fallback', async () => {
    const registry = new ToolRegistry(true);
    const fakeSecret = 'sk-' + 'proj-' + 'ABCDEFGHIJKLMNOPQRSTUVWXYZ1234567890';
    const chunks: string[] = [];

    const runRes = await registry.executeTool(
      'run_command',
      {
        command: `node -e "process.stdout.write('${fakeSecret} 中文測試\\n')"`,
      },
      {
        workspaceRoot: tempTestDir,
        onTerminalData: (chunk) => chunks.push(chunk),
      },
    );
    expect(runRes.isError).toBeFalsy();
    const combinedStream = chunks.join('');
    expect(combinedStream).not.toContain(fakeSecret);
    expect(combinedStream).toContain('中文測試');

    const controller = new AbortController();
    controller.abort();
    const cancelledRes = await registry.executeTool(
      'run_command',
      { command: 'node -e "console.log(123)"' },
      {
        workspaceRoot: tempTestDir,
        parentSignal: controller.signal,
      },
    );
    expect(cancelledRes.isError).toBe(true);
    expect(String(cancelledRes.output)).toMatch(/cancelled/i);
  });

  it('rejects binary files in edit_file, skips symlinks in list_files, and enforces SecretGuard in SyntaxDiagnosticsPlugin', async () => {
    const registry = new ToolRegistry(true);
    const binFile = path.join(tempTestDir, 'binary.dat');
    await fs.writeFile(binFile, Buffer.from([0x61, 0x00, 0x62, 0x63]));
    const editBinRes = await registry.executeTool(
      'edit_file',
      { path: 'binary.dat', targetContent: 'a', replacementContent: 'x' },
      { workspaceRoot: tempTestDir },
    );
    expect(editBinRes.isError).toBe(true);
    expect(String(editBinRes.output)).toMatch(/二進位|binary/i);

    const listSym = path.join(tempTestDir, 'linked_dir_target.ts');
    try {
      await fs.symlink(path.join(tempTestDir, 'test.ts'), listSym, 'file');
      const listRes = await registry.executeTool(
        'list_files',
        { path: '.' },
        { workspaceRoot: tempTestDir },
      );
      expect(String(listRes.output)).not.toContain('linked_dir_target.ts');
    } catch {
      // Symlinks may be unavailable on restricted Windows accounts
    } finally {
      await fs.rm(listSym, { force: true }).catch(() => {});
    }

    const plugin = new SyntaxDiagnosticsPlugin();
    let notified = false;
    await plugin.onToolCall(
      {
        sessionId: 's',
        taskId: 't',
        isSubagent: false,
        getWorkspaceRoot: () => tempTestDir,
        notifyDiagnostics: () => {
          notified = true;
        },
        emitEvent: () => {},
        getPluginState: () => undefined,
        setPluginState: () => {},
      } as unknown as import('@harni/types').WorkflowPluginContext,
      {
        toolCall: { id: '1', name: 'write_file', arguments: { path: '../outside.ts' } },
        canonicalToolName: 'write_file',
        requiresApproval: false,
      },
      async () => ({ toolCallId: '1', isError: false, output: 'ok' }),
    );
    expect(notified).toBe(false);
    await fs.rm(binFile, { force: true }).catch(() => {});
  });
});

