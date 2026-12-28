import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  SyntaxLinterService,
  WriteFileTool,
  ReplaceFileContentTool,
  type ToolExecutionContext,
} from '../src/index.js';
import type { FileDiagnosticsResult } from '@harni/types';

describe('SyntaxLinterService Unit Tests', () => {
  const tempDir = path.resolve('temp_test_syntax_linter');

  beforeAll(async () => {
    await fs.mkdir(tempDir, { recursive: true });
  });

  afterAll(async () => {
    await fs.rm(tempDir, { recursive: true, force: true });
  });

  it('detects syntax errors in TypeScript code with accurate line and column', () => {
    const brokenCode = `export function add(a: number, b: number) {
  if (a > 0) {
    return a + b;
// missing closing brace for if and function`;

    const diags = SyntaxLinterService.checkTypeScriptSyntax('src/math.ts', brokenCode);
    expect(diags.length).toBeGreaterThan(0);
    expect(diags[0].severity).toBe('error');
    expect(diags[0].source).toBe('syntax');
    expect(diags[0].code).toMatch(/^TS\d+/);
    expect(diags[0].message).toContain('expected');
    expect(diags[0].line).toBeGreaterThanOrEqual(3);
  });

  it('returns empty diagnostics for valid TypeScript and TSX code', () => {
    const validTs = `export interface User { id: string; name: string; }
export const getUser = (id: string): User => ({ id, name: 'Alice' });
`;
    const diagsTs = SyntaxLinterService.checkTypeScriptSyntax('src/user.ts', validTs);
    expect(diagsTs).toEqual([]);

    const validTsx = `import React from 'react';
export const Button: React.FC<{ label: string }> = ({ label }) => (
  <button type="button" className="btn">{label}</button>
);
`;
    const diagsTsx = SyntaxLinterService.checkTypeScriptSyntax('src/Button.tsx', validTsx);
    expect(diagsTsx).toEqual([]);
  });

  it('detects JSON syntax errors with line and column information', () => {
    const brokenJson = `{
  "name": "harni",
  "version": 1.0,
  "invalid": [1, 2, 3,]
}`;
    const diags = SyntaxLinterService.checkJsonSyntax('config.json', brokenJson);
    expect(diags.length).toBe(1);
    expect(diags[0].severity).toBe('error');
    expect(diags[0].source).toBe('json');
    expect(diags[0].line).toBe(4);
    expect(diags[0].message).toContain('JSON');
  });

  it('formats diagnostics into structured Markdown output for Agent prompt', () => {
    const formatted = SyntaxLinterService.formatDiagnosticsOutput(
      [
        {
          line: 12,
          column: 5,
          message: "';' expected.",
          severity: 'error',
          source: 'syntax',
          code: 'TS1005',
        },
      ],
      'src/broken.ts',
    );

    expect(formatted).toContain('語法與 Linter 即時回饋');
    expect(formatted).toContain('src/broken.ts');
    expect(formatted).toContain('第 12 行，第 5 欄');
    expect(formatted).toContain('TS1005');
    expect(formatted).toContain('edit_file');
  });
});

describe('Tool Integration with Syntax & Linter Instant Feedback', () => {
  const tempDir = path.resolve('temp_test_tool_syntax_feedback');

  beforeAll(async () => {
    await fs.mkdir(tempDir, { recursive: true });
  });

  afterAll(async () => {
    await fs.rm(tempDir, { recursive: true, force: true });
  });

  it('write_to_file appends syntax diagnostic feedback when code has syntax errors', async () => {
    const tool = new WriteFileTool();
    let receivedDiagnostics: FileDiagnosticsResult | null = null;

    const context: ToolExecutionContext = {
      workspaceRoot: tempDir,
      onDiagnostics: (result) => {
        receivedDiagnostics = result;
      },
    };

    const brokenCode = `function calculateTotal(items: any[]) {
  let sum = 0;
  for (const item of items) {
    sum += item.price;
// syntax error: unclosed for loop and function`;

    const result = await tool.execute(
      { path: 'calculator.ts', content: brokenCode },
      context,
    );

    // File writing succeeds
    expect(result.isError).toBe(false);
    expect(result.output).toContain('Successfully wrote');

    // But output contains instant syntax diagnostic warning!
    expect(result.output).toContain('語法與 Linter 即時回饋');
    expect(result.output).toContain('calculator.ts');
    expect(result.output).toContain('edit_file');

    // Context listener received diagnostics
    expect(receivedDiagnostics).not.toBeNull();
    expect(receivedDiagnostics!.hasErrors).toBe(true);
    expect(receivedDiagnostics!.diagnostics.length).toBeGreaterThan(0);
  });

  it('write_to_file produces clean output when code is syntactically valid', async () => {
    const tool = new WriteFileTool();
    let receivedDiagnostics: FileDiagnosticsResult | null = null;

    const context: ToolExecutionContext = {
      workspaceRoot: tempDir,
      onDiagnostics: (result) => {
        receivedDiagnostics = result;
      },
    };

    const cleanCode = `export function multiply(a: number, b: number): number {
  return a * b;
}
`;

    const result = await tool.execute(
      { path: 'clean.ts', content: cleanCode },
      context,
    );

    expect(result.isError).toBe(false);
    expect(result.output).toContain('Successfully wrote');
    expect(result.output).not.toContain('語法與 Linter 即時回饋');
    expect(receivedDiagnostics).toBeNull();
  });

  it('replace_file_content appends syntax diagnostic feedback when replacement creates syntax error', async () => {
    const writeTool = new WriteFileTool();
    const replaceTool = new ReplaceFileContentTool();
    let receivedDiagnostics: FileDiagnosticsResult | null = null;

    const context: ToolExecutionContext = {
      workspaceRoot: tempDir,
      onDiagnostics: (result) => {
        receivedDiagnostics = result;
      },
    };

    // 1. First write valid file
    await writeTool.execute(
      {
        path: 'service.ts',
        content: `export function processItem(val: number) {
  if (val > 0) {
    return val * 2;
  }
  return 0;
}
`,
      },
      context,
    );

    // 2. Now replace valid closing brace with broken syntax
    const replaceResult = await replaceTool.execute(
      {
        path: 'service.ts',
        targetContent: 'return val * 2;\n  }',
        replacementContent: 'return val * 2;\n  // removed closing brace',
      },
      context,
    );

    expect(replaceResult.isError).toBe(false);
    expect(replaceResult.output).toContain('Successfully replaced target content');
    // Verifies instant syntax diagnostic warning was injected!
    expect(replaceResult.output).toContain('語法與 Linter 即時回饋');
    expect(replaceResult.output).toContain('service.ts');
    expect(receivedDiagnostics).not.toBeNull();
    expect(receivedDiagnostics!.hasErrors).toBe(true);
  });
});

describe('SyntaxLinterService.checkWorkspaceEslint (execFile safety & resolution)', () => {
  it('returns [] when eslint config exists but local eslint JS entry is absent', async () => {
    const isolatedRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'harni-eslint-missing-'));
    try {
      await fs.writeFile(path.join(isolatedRoot, 'eslint.config.js'), 'export default [];\n', 'utf-8');
      const target = path.join(isolatedRoot, 'sample.ts');
      await fs.writeFile(target, 'export const a = 1;\n', 'utf-8');

      const diags = await SyntaxLinterService.checkWorkspaceEslint(target, isolatedRoot);
      expect(diags).toEqual([]);
    } finally {
      await fs.rm(isolatedRoot, { recursive: true, force: true });
    }
  });

  it('executes local eslint.js via execFile without shell injection on special filenames', async () => {
    const isolatedRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'harni-eslint-execfile-'));
    try {
      await fs.writeFile(path.join(isolatedRoot, 'eslint.config.js'), 'export default [];\n', 'utf-8');
      const eslintBinDir = path.join(isolatedRoot, 'node_modules', 'eslint', 'bin');
      await fs.mkdir(eslintBinDir, { recursive: true });

      const pwnedFile = path.join(isolatedRoot, 'pwned.txt');
      // Fake eslint binary that records its exact argv and emits ESLint JSON diagnostics
      const fakeEslintScript = `
        const fs = require('node:fs');
        const path = require('node:path');
        fs.writeFileSync(path.join(process.cwd(), 'argv.json'), JSON.stringify(process.argv.slice(2)), 'utf8');
        process.stdout.write(JSON.stringify([{
          filePath: process.argv[process.argv.length - 1],
          messages: [{
            line: 2,
            column: 7,
            severity: 2,
            message: 'Unexpected var',
            ruleId: 'no-var'
          }]
        }]));
        process.exitCode = 1;
      `;
      await fs.writeFile(path.join(eslintBinDir, 'eslint.js'), fakeEslintScript, 'utf-8');

      // Filename containing shell metacharacters (valid on both Windows and POSIX)
      const trickyName = "evil$(whoami);echo pwned&'test'.ts";
      const trickyPath = path.join(isolatedRoot, trickyName);
      await fs.writeFile(trickyPath, 'export const x = 1;\n', 'utf-8');

      const diags = await SyntaxLinterService.checkWorkspaceEslint(trickyPath, isolatedRoot);

      expect(diags).toEqual([
        {
          line: 2,
          column: 7,
          message: 'Unexpected var',
          severity: 'error',
          source: 'eslint',
          code: 'no-var',
        },
      ]);

      // Verify exact argv passed without shell interpretation
      const recordedArgv = JSON.parse(
        await fs.readFile(path.join(isolatedRoot, 'argv.json'), 'utf-8'),
      );
      expect(recordedArgv).toEqual(['--format', 'json', '--', trickyName]);

      // Shell injection file must NOT exist
      const pwnedExists = await fs
        .access(pwnedFile)
        .then(() => true)
        .catch(() => false);
      expect(pwnedExists).toBe(false);
    } finally {
      await fs.rm(isolatedRoot, { recursive: true, force: true });
    }
  });

  it('resolves monorepo parent node_modules eslint binary when workspaceRoot is a subpackage', async () => {
    const monorepoRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'harni-eslint-monorepo-'));
    try {
      const subPkgRoot = path.join(monorepoRoot, 'packages', 'subpkg');
      await fs.mkdir(subPkgRoot, { recursive: true });
      await fs.writeFile(path.join(subPkgRoot, 'eslint.config.js'), 'export default [];\n', 'utf-8');

      const eslintBinDir = path.join(monorepoRoot, 'node_modules', 'eslint', 'bin');
      await fs.mkdir(eslintBinDir, { recursive: true });
      await fs.writeFile(
        path.join(eslintBinDir, 'eslint.js'),
        `process.stdout.write(JSON.stringify([{ messages: [{ line: 1, column: 1, severity: 1, message: 'Warn from parent', ruleId: 'prefer-const' }] }]));`,
        'utf-8',
      );

      const target = path.join(subPkgRoot, 'index.ts');
      await fs.writeFile(target, 'let x = 1;\n', 'utf-8');

      const diags = await SyntaxLinterService.checkWorkspaceEslint(target, subPkgRoot);
      expect(diags).toEqual([
        {
          line: 1,
          column: 1,
          message: 'Warn from parent',
          severity: 'warning',
          source: 'eslint',
          code: 'prefer-const',
        },
      ]);
    } finally {
      await fs.rm(monorepoRoot, { recursive: true, force: true });
    }
  });

  it('strips host secrets from ESLint child process environment', async () => {
    const isolatedRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'harni-eslint-env-strip-'));
    const prevAuth = process.env.AUTH_TOKEN;
    const prevKey = process.env.ANTHROPIC_API_KEY;
    process.env.AUTH_TOKEN = 'host_super_secret_token';
    process.env.ANTHROPIC_API_KEY = 'sk-ant-host-secret';
    try {
      await fs.writeFile(path.join(isolatedRoot, 'eslint.config.js'), 'export default [];\n', 'utf-8');
      const eslintBinDir = path.join(isolatedRoot, 'node_modules', 'eslint', 'bin');
      await fs.mkdir(eslintBinDir, { recursive: true });
      await fs.writeFile(
        path.join(eslintBinDir, 'eslint.js'),
        `
        const fs = require('node:fs');
        const path = require('node:path');
        fs.writeFileSync(path.join(process.cwd(), 'env.json'), JSON.stringify({
          hasAuthToken: 'AUTH_TOKEN' in process.env,
          hasAnthropicKey: 'ANTHROPIC_API_KEY' in process.env,
        }), 'utf8');
        process.stdout.write('[]');
        `,
        'utf-8',
      );
      const target = path.join(isolatedRoot, 'check.ts');
      await fs.writeFile(target, 'export const a = 1;\n', 'utf-8');
      await SyntaxLinterService.checkWorkspaceEslint(target, isolatedRoot);

      const recordedEnv = JSON.parse(
        await fs.readFile(path.join(isolatedRoot, 'env.json'), 'utf-8'),
      );
      expect(recordedEnv).toEqual({
        hasAuthToken: false,
        hasAnthropicKey: false,
      });
    } finally {
      if (prevAuth === undefined) delete process.env.AUTH_TOKEN;
      else process.env.AUTH_TOKEN = prevAuth;
      if (prevKey === undefined) delete process.env.ANTHROPIC_API_KEY;
      else process.env.ANTHROPIC_API_KEY = prevKey;
      await fs.rm(isolatedRoot, { recursive: true, force: true });
    }
  });
});
