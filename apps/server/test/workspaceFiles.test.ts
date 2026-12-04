import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { createApp } from '../src/server.js';
import type { AppInstance } from '../src/types/server.js';

describe('GET /api/workspace/files', () => {
  const tempDir = path.resolve('temp_server_test_workspace_files');
  let app: AppInstance;
  let port: number;

  beforeAll(async () => {
    await fs.mkdir(path.join(tempDir, 'src', 'utils'), { recursive: true });
    await fs.mkdir(path.join(tempDir, 'node_modules', 'pkg'), { recursive: true });
    await fs.mkdir(path.join(tempDir, '.git', 'objects'), { recursive: true });
    await fs.mkdir(path.join(tempDir, 'dist'), { recursive: true });

    await fs.writeFile(path.join(tempDir, 'README.md'), '# Readme', 'utf-8');
    await fs.writeFile(path.join(tempDir, 'src', 'index.ts'), 'export const a = 1;', 'utf-8');
    await fs.writeFile(path.join(tempDir, 'src', 'utils', 'chatInputMentions.ts'), '', 'utf-8');
    await fs.writeFile(path.join(tempDir, 'src', 'utils', 'my_chat_helper.ts'), '', 'utf-8');
    await fs.writeFile(path.join(tempDir, 'node_modules', 'pkg', 'index.js'), '', 'utf-8');
    await fs.writeFile(path.join(tempDir, '.git', 'HEAD'), 'ref: refs/heads/main', 'utf-8');
    await fs.writeFile(path.join(tempDir, 'dist', 'bundle.js'), '', 'utf-8');

    app = createApp({
      port: 0,
      workspaceRoot: tempDir,
      dbPath: path.join(tempDir, 'harni-test.db'),
    });
    port = await app.start();
  });

  afterAll(async () => {
    if (app) await app.stop();
    await new Promise((r) => setTimeout(r, 200));
    try {
      await fs.rm(tempDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
    } catch {
      // ignore
    }
  });

  it('lists workspace files with POSIX paths and excludes ignored directories', async () => {
    const res = await fetch(`http://127.0.0.1:${port}/api/workspace/files`);
    expect(res.ok).toBe(true);
    const data = (await res.json()) as {
      files: Array<{ path: string; name: string; type: 'file' | 'directory' }>;
      truncated: boolean;
    };

    const paths = data.files.map((f) => f.path);
    expect(paths).toContain('README.md');
    expect(paths).toContain('src');
    expect(paths).toContain('src/index.ts');
    expect(paths).toContain('src/utils/chatInputMentions.ts');
    expect(paths.some((p) => p.includes('node_modules'))).toBe(false);
    expect(paths.some((p) => p.includes('.git'))).toBe(false);
    expect(paths.some((p) => p.includes('dist'))).toBe(false);
    expect(data.truncated).toBe(false);
  });

  it('ranks filename prefix above filename contains above path contains', async () => {
    const res = await fetch(`http://127.0.0.1:${port}/api/workspace/files?query=chat`);
    expect(res.ok).toBe(true);
    const data = (await res.json()) as {
      files: Array<{ path: string; name: string; type: 'file' | 'directory' }>;
      truncated: boolean;
    };

    const paths = data.files.map((f) => f.path);
    expect(paths[0]).toBe('src/utils/chatInputMentions.ts');
    expect(paths[1]).toBe('src/utils/my_chat_helper.ts');
  });

  it('respects limit and rejects unauthorized workspaceRoot', async () => {
    const limitRes = await fetch(`http://127.0.0.1:${port}/api/workspace/files?limit=2`);
    expect(limitRes.ok).toBe(true);
    const limitData = (await limitRes.json()) as {
      files: Array<{ path: string }>;
      truncated: boolean;
    };
    expect(limitData.files.length).toBe(2);
    expect(limitData.truncated).toBe(true);

    const outsideRoot = path.resolve(tempDir, '..');
    const secRes = await fetch(
      `http://127.0.0.1:${port}/api/workspace/files?workspaceRoot=${encodeURIComponent(outsideRoot)}`,
    );
    expect(secRes.status).toBe(403);
  });
});
