import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  isMutatingNativeTool,
  normalizeToolArguments,
  normalizeToolCall,
  resolveCanonicalToolName,
} from '../src/tools/toolAdapter.js';
import { ToolRegistry } from '../src/tools/toolRegistry.js';
import { SkillRegistry } from '../src/skills/skillRegistry.js';

describe('toolAdapter & ToolRegistry agy compatibility', () => {
  let tmpDir: string;
  let registry: ToolRegistry;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'harni-tool-adapter-'));
    registry = new ToolRegistry(true);
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it('maps agy native tool names to Harni canonical tool names', () => {
    expect(resolveCanonicalToolName('view_file')).toBe('read_file');
    expect(resolveCanonicalToolName('view_file_outline')).toBe('read_file');
    expect(resolveCanonicalToolName('view_code_item')).toBe('read_file');
    expect(resolveCanonicalToolName('write_file')).toBe('write_file');
    expect(resolveCanonicalToolName('write_to_file')).toBe('write_file');
    expect(resolveCanonicalToolName('create_file')).toBe('write_file');
    expect(resolveCanonicalToolName('edit_file')).toBe('edit_file');
    expect(resolveCanonicalToolName('replace_file_content')).toBe('edit_file');
    expect(resolveCanonicalToolName('multi_replace_file_content')).toBe('edit_file');
    expect(resolveCanonicalToolName('run_command')).toBe('run_command');
    expect(resolveCanonicalToolName('execute_command')).toBe('run_command');
    expect(resolveCanonicalToolName('bash')).toBe('run_command');
    expect(resolveCanonicalToolName('list_dir')).toBe('list_files');
    expect(resolveCanonicalToolName('find_by_name')).toBe('list_files');
    expect(resolveCanonicalToolName('grep_search')).toBe('search_files');
  });

  it('resolves getTool and requiresApproval for agy tool aliases', () => {
    expect(registry.getTool('view_file')?.name).toBe('read_file');
    expect(registry.getTool('run_command')?.name).toBe('run_command');
    expect(registry.getTool('execute_command')?.name).toBe('run_command');
    expect(registry.getTool('run_command')?.requiresApproval).toBe(true);
    expect(registry.getTool('execute_command')?.requiresApproval).toBe(true);
    expect(registry.getTool('edit_file')?.name).toBe('edit_file');
    expect(registry.getTool('replace_file_content')?.name).toBe('edit_file');
    expect(registry.getTool('multi_replace_file_content')?.name).toBe('edit_file');
    expect(registry.getTool('write_file')?.name).toBe('write_file');
    expect(registry.getTool('write_to_file')?.name).toBe('write_file');
  });

  it('executes view_file with AbsolutePath, StartLine, and EndLine via ReadFileTool', async () => {
    const filePath = path.join(tmpDir, 'sample.ts');
    await fs.writeFile(filePath, ['line1', 'line2', 'line3', 'line4', 'line5'].join('\n'), 'utf-8');

    const res = await registry.executeTool(
      'view_file',
      { AbsolutePath: filePath, StartLine: 2, EndLine: 4 },
      { workspaceRoot: tmpDir },
    );

    expect(res.isError).toBe(false);
    expect(res.output).toContain('   2 | line2');
    expect(res.output).toContain('   3 | line3');
    expect(res.output).toContain('   4 | line4');
    expect(res.output).not.toContain('line1');
    expect(res.output).not.toContain('line5');
  });

  it('executes write_to_file with agy PascalCase TargetFile and CodeContent', async () => {
    const res = await registry.executeTool(
      'write_to_file',
      {
        TargetFile: 'hello.ts',
        CodeContent: 'export const x = 42;\n',
        Overwrite: true,
      },
      { workspaceRoot: tmpDir },
    );

    expect(res.isError).toBe(false);
    const saved = await fs.readFile(path.join(tmpDir, 'hello.ts'), 'utf-8');
    expect(saved).toBe('export const x = 42;\n');
  });

  it('executes replace_file_content and multi_replace_file_content with agy PascalCase params and ReplacementChunks', async () => {
    const targetFile = path.join(tmpDir, 'app.ts');
    await fs.writeFile(
      targetFile,
      'const a = 1;\nconst b = 2;\nconst c = 3;\n',
      'utf-8',
    );

    // 1. Single replace with PascalCase parameters
    const res1 = await registry.executeTool(
      'replace_file_content',
      {
        TargetFile: 'app.ts',
        TargetContent: 'const a = 1;',
        ReplacementContent: 'const a = 10;',
      },
      { workspaceRoot: tmpDir },
    );
    expect(res1.isError).toBe(false);

    // 2. Multi-chunk replace via multi_replace_file_content
    const res2 = await registry.executeTool(
      'multi_replace_file_content',
      {
        TargetFile: 'app.ts',
        ReplacementChunks: [
          { TargetContent: 'const b = 2;', ReplacementContent: 'const b = 20;' },
          { TargetContent: 'const c = 3;', ReplacementContent: 'const c = 30;' },
        ],
      },
      { workspaceRoot: tmpDir },
    );
    expect(res2.isError).toBe(false);

    const updated = await fs.readFile(targetFile, 'utf-8');
    expect(updated).toBe('const a = 10;\nconst b = 20;\nconst c = 30;\n');
  });

  it('executes grep_search and find_by_name / list_dir via SearchFilesTool and ListFilesTool', async () => {
    await fs.mkdir(path.join(tmpDir, 'src'), { recursive: true });
    await fs.writeFile(path.join(tmpDir, 'src', 'alpha.ts'), 'export function magicToken() {}\n', 'utf-8');
    await fs.writeFile(path.join(tmpDir, 'src', 'beta.md'), '# Readme\n', 'utf-8');

    const grepRes = await registry.executeTool(
      'grep_search',
      { SearchPath: 'src', Query: 'magicToken', IsRegex: false },
      { workspaceRoot: tmpDir },
    );
    expect(grepRes.isError).toBe(false);
    expect(grepRes.output).toContain('alpha.ts:1:');

    const findRes = await registry.executeTool(
      'find_by_name',
      { SearchDirectory: 'src', Pattern: '*.ts' },
      { workspaceRoot: tmpDir },
    );
    expect(findRes.isError).toBe(false);
    expect(findRes.output).toContain('alpha.ts');
    expect(findRes.output).not.toContain('beta.md');
  });

  it('normalizes invoke_subagent PascalCase parameters and classifies mutating native tools', () => {
    const subCall = normalizeToolCall('invoke_subagent', {
      Subagents: [{ TypeName: 'agy-worker', Role: 'Implementer', Prompt: 'Fix bug', Model: 'inherit' }],
    });
    expect(subCall.name).toBe('invoke_subagent');
    expect(subCall.arguments.subagents).toEqual([
      { typeName: 'agy-worker', role: 'Implementer', prompt: 'Fix bug' },
    ]);

    expect(isMutatingNativeTool('write_to_file')).toBe(true);
    expect(isMutatingNativeTool('replace_file_content')).toBe(true);
    expect(isMutatingNativeTool('run_command')).toBe(true);
    expect(isMutatingNativeTool('execute_command')).toBe(true);
    expect(isMutatingNativeTool('invoke_subagent')).toBe(true);
    expect(isMutatingNativeTool('send_message')).toBe(true);
    expect(isMutatingNativeTool('manage_subagents')).toBe(true);
    expect(isMutatingNativeTool('create_directory')).toBe(true);
    expect(isMutatingNativeTool('copy_file')).toBe(true);
    expect(isMutatingNativeTool('patch_file')).toBe(true);
    expect(isMutatingNativeTool('send_command_input')).toBe(true);
    expect(isMutatingNativeTool('mcp_harni_invoke_subagent')).toBe(true);
    expect(isMutatingNativeTool('mcp_harni_patch_file')).toBe(true);
    expect(isMutatingNativeTool('view_file')).toBe(false);
    expect(isMutatingNativeTool('grep_search')).toBe(false);
    expect(isMutatingNativeTool('list_dir')).toBe(false);
    expect(isMutatingNativeTool('ask_question')).toBe(false);
  });

  it('strips mcp_harni_ prefix without touching mcp__other__tool and normalizes flat/extended invoke_subagent args', () => {
    expect(resolveCanonicalToolName('mcp_harni_invoke_subagent')).toBe('invoke_subagent');
    expect(resolveCanonicalToolName('mcp_harni_view_file')).toBe('read_file');
    expect(resolveCanonicalToolName('mcp__other__tool')).toBe('mcp__other__tool');

    const flat = normalizeToolArguments('invoke_subagent', {
      TypeName: 'researcher',
      Role: 'Scout',
      Prompt: 'Find bugs',
      Background: true,
      Workspace: 'worktree',
      Fork: 'coordinator',
      timeout_ms: 12000,
      max_tokens_budget: 5000,
      auto_merge_worktree: false,
    });

    expect(flat.subagents).toEqual([
      {
        typeName: 'researcher',
        role: 'Scout',
        prompt: 'Find bugs',
        background: true,
        isolation: 'worktree',
        fork: 'coordinator',
        timeoutMs: 12000,
        maxTokensBudget: 5000,
        autoMergeWorktree: false,
      },
    ]);
  });

  it('normalizes use_skill aliases to skillName and rejects empty targetContent in edit_file', async () => {
    registry.setSkillRegistry(new SkillRegistry());

    const normalizedSkill = normalizeToolArguments('use_skill', {
      skill_name: 'code_review',
      input: 'src/app.ts',
    });
    expect(normalizedSkill.skillName).toBe('code_review');
    expect(normalizeToolArguments('use_skill', { Name: 'run_test_suite' }).skillName).toBe(
      'run_test_suite',
    );

    const skillRes = await registry.executeTool(
      'use_skill',
      { skill_name: 'code_review' },
      { workspaceRoot: tmpDir },
    );
    expect(skillRes.isError).toBe(false);
    expect(skillRes.output).toContain('code_review');

    const targetFile = path.join(tmpDir, 'guard.ts');
    await fs.writeFile(targetFile, 'abc', 'utf-8');

    const emptyTargetRes = await registry.executeTool(
      'replace_file_content',
      {
        TargetFile: 'guard.ts',
        TargetContent: '',
        ReplacementContent: 'X',
        AllowMultiple: true,
      },
      { workspaceRoot: tmpDir },
    );
    expect(emptyTargetRes.isError).toBe(true);
    expect(emptyTargetRes.output).toBe('targetContent 不能為空字串');
    expect(await fs.readFile(targetFile, 'utf-8')).toBe('abc');
  });
});
