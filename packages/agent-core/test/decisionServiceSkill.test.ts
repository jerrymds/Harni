import * as fs from 'node:fs';
import * as path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { SkillRegistry } from '../src/index.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '../../..');
const SKILL_DIR = path.join(REPO_ROOT, '.agents', 'skills', 'decision-service');
const ZIP_PATH = path.join(REPO_ROOT, '.agents', 'skills', 'decision-service.zip');
const SMOKE_TEST_PATH = path.join(SKILL_DIR, 'tests', 'smoke.test.js');
const LOGO_PATH = path.join(SKILL_DIR, 'assets', 'logo.png');
const HAS_LOCAL_SKILL = fs.existsSync(SKILL_DIR);
const HAS_LOCAL_ZIP = fs.existsSync(ZIP_PATH);

function readZipEntryNames(zipFilePath: string): string[] {
  const buf = fs.readFileSync(zipFilePath);
  const eocdSig = 0x06054b50;
  let eocdOffset = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i -= 1) {
    if (buf.readUInt32LE(i) === eocdSig) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset === -1) {
    throw new Error(`Invalid zip archive: EOCD not found in ${zipFilePath}`);
  }
  const cdSize = buf.readUInt32LE(eocdOffset + 12);
  const cdOffset = buf.readUInt32LE(eocdOffset + 16);
  const cdEnd = cdOffset + cdSize;
  const entryNames: string[] = [];
  let cursor = cdOffset;
  while (cursor < cdEnd) {
    const sig = buf.readUInt32LE(cursor);
    if (sig !== 0x02014b50) {
      break;
    }
    const nameLen = buf.readUInt16LE(cursor + 28);
    const extraLen = buf.readUInt16LE(cursor + 30);
    const commentLen = buf.readUInt16LE(cursor + 32);
    const name = buf.subarray(cursor + 46, cursor + 46 + nameLen).toString('utf8');
    entryNames.push(name);
    cursor += 46 + nameLen + extraLen + commentLen;
  }
  return entryNames;
}

describe.skipIf(!HAS_LOCAL_SKILL)('decision-service standalone skill integration', () => {
  it(
    'passes all standalone CLI smoke tests (node --test)',
    () => {
      const res = spawnSync(process.execPath, ['--test', SMOKE_TEST_PATH], {
        encoding: 'utf8',
        cwd: SKILL_DIR,
        timeout: 60000,
      });
      if (res.status !== 0) {
        throw new Error(
          `smoke.test.js failed (exit=${res.status}):\nSTDOUT:\n${res.stdout}\nSTDERR:\n${res.stderr}`,
        );
      }
      expect(res.status).toBe(0);
    },
    60000,
  );

  it('is discoverable by SkillRegistry with valid YAML frontmatter', async () => {
    const registry = new SkillRegistry(false);
    await registry.discoverWorkspaceSkills(REPO_ROOT);

    const skill = registry.getSkill('decision-service');
    expect(skill).toBeDefined();
    expect(skill?.name).toBe('decision-service');
    expect(skill?.category).toBe('workflow');
    expect(skill?.requiredTools).toEqual(['run_command', 'read_file']);
    expect(skill?.description).toContain('SystemOne');
    expect(skill?.instructions).toContain('decision-service.js');
    expect(skill?.instructions).toContain('local-agent-memory');
  });

  it('ships a valid 512x512 RGBA PNG logo strictly under 2MB', () => {
    const stat = fs.statSync(LOGO_PATH);
    expect(stat.size).toBeGreaterThan(0);
    expect(stat.size).toBeLessThan(2 * 1024 * 1024);

    const buf = fs.readFileSync(LOGO_PATH);
    // PNG magic signature
    expect(Array.from(buf.subarray(0, 8))).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
    expect(buf.subarray(12, 16).toString('ascii')).toBe('IHDR');
    const width = buf.readUInt32BE(16);
    const height = buf.readUInt32BE(20);
    const bitDepth = buf[24];
    const colorType = buf[25];
    expect(width).toBe(512);
    expect(height).toBe(512);
    expect(bitDepth).toBe(8);
    expect(colorType).toBe(6); // RGBA
  });

  it.skipIf(!HAS_LOCAL_ZIP)(
    'packages decision-service.zip with complete forward-slash entries and no .mjs files',
    () => {
    expect(fs.existsSync(ZIP_PATH)).toBe(true);
    const entries = readZipEntryNames(ZIP_PATH);
    expect(entries.length).toBeGreaterThanOrEqual(8);

    for (const entry of entries) {
      expect(entry.startsWith('decision-service/')).toBe(true);
      expect(entry.includes('\\')).toBe(false);
      expect(entry.toLowerCase().endsWith('.mjs')).toBe(false);
    }

    const expected = [
      'decision-service/package.json',
      'decision-service/README.md',
      'decision-service/SKILL.md',
      'decision-service/assets/logo.png',
      'decision-service/references/cli-reference.md',
      'decision-service/references/providers-guide.md',
      'decision-service/scripts/decision-service.js',
      'decision-service/tests/smoke.test.js',
    ];
    for (const rel of expected) {
      expect(entries).toContain(rel);
    }

    // Sanity check script syntax standalone
    const checkOut = execFileSync(
      process.execPath,
      [path.join(SKILL_DIR, 'scripts', 'decision-service.js'), 'providers', '--json'],
      { encoding: 'utf8' },
    );
    const parsed = JSON.parse(checkOut) as { ok: boolean; providers: unknown[] };
    expect(parsed.ok).toBe(true);
    expect(parsed.providers).toHaveLength(8);
    },
  );
});
