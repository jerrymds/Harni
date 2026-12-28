import * as path from 'node:path';
import * as fs from 'node:fs/promises';
import {
  PluginPriority,
  type SystemPromptSection,
  type WorkflowPlugin,
  type WorkflowPluginCategory,
  type WorkflowPluginContext,
} from '@harni/types';
import type { SkillRegistry } from '../skills/skillRegistry.js';
import type { SubagentManager } from '../subagents/subagentManager.js';
import { resolveSafePath } from '../utils/pathSecurity.js';
import { redactSecrets } from '../utils/secretGuard.js';

const MAX_HARNIRULES_FILE_BYTES = 128 * 1024;
const MAX_HARNIRULES_TOTAL_BYTES = 512 * 1024;
const MAX_HARNIRULES_CACHE_ENTRIES = 64;

export interface RulesAndSkillsPluginOptions {
  skillRegistry: SkillRegistry;
  subagentManager: SubagentManager;
  getBaseCustomInstructions?: () => string | undefined;
}

interface FileCacheEntry {
  mtimeMs: number;
  size: number;
  content: string;
}

export class RulesAndSkillsPlugin implements WorkflowPlugin {
  public readonly id = 'harni.rules-skills';
  public readonly name = 'Rules & Skills Discovery Plugin';
  public readonly description =
    'Discovers workspace skills and parses .harnirules custom instructions.';
  public readonly priority = PluginPriority.DISCOVERY;
  public readonly category: WorkflowPluginCategory = 'context';
  public readonly isBuiltin = true;
  public enabled = true;
  public applyToSubagents = false;

  private harnirulesCache = new Map<string, FileCacheEntry>();

  constructor(private options: RulesAndSkillsPluginOptions) {}

  public async onTaskStart(ctx: WorkflowPluginContext): Promise<void> {
    try {
      await this.options.skillRegistry.discoverWorkspaceSkills(ctx.getWorkspaceRoot());
      await this.options.subagentManager.loadWorkspaceHarnirules(ctx.getWorkspaceRoot());
    } catch {
      // Safe to ignore skill/rules discovery failure
    }
  }

  private setCacheEntry(key: string, entry: FileCacheEntry): void {
    if (this.harnirulesCache.has(key)) {
      this.harnirulesCache.delete(key);
    }
    this.harnirulesCache.set(key, entry);
    while (this.harnirulesCache.size > MAX_HARNIRULES_CACHE_ENTRIES) {
      const oldestKey = this.harnirulesCache.keys().next().value;
      if (oldestKey === undefined) break;
      this.harnirulesCache.delete(oldestKey);
    }
  }

  public getHarnirulesCacheSize(): number {
    return this.harnirulesCache.size;
  }

  public async readHarnirules(workspaceRoot: string): Promise<string | undefined> {
    try {
      const rulesTarget = resolveSafePath('.harnirules', workspaceRoot);
      const stats = await fs.lstat(rulesTarget);
      if (stats.isSymbolicLink()) {
        return undefined;
      }

      if (stats.isDirectory()) {
        const dirents = await fs.readdir(rulesTarget, { withFileTypes: true });
        const mdFiles = dirents
          .filter((d) => d.name.endsWith('.md') && !d.isSymbolicLink() && d.isFile())
          .map((d) => d.name)
          .sort();
        const contents: string[] = [];
        let totalBytes = 0;

        for (const mdFile of mdFiles) {
          try {
            const filePath = resolveSafePath(path.join('.harnirules', mdFile), workspaceRoot);
            const fileStat = await fs.lstat(filePath);
            if (fileStat.isSymbolicLink() || !fileStat.isFile()) {
              continue;
            }
            if (fileStat.size > MAX_HARNIRULES_FILE_BYTES) {
              continue;
            }
            if (totalBytes + fileStat.size > MAX_HARNIRULES_TOTAL_BYTES) {
              break;
            }

            const cached = this.harnirulesCache.get(filePath);
            let fileContent: string;
            if (cached && cached.mtimeMs === fileStat.mtimeMs && cached.size === fileStat.size) {
              fileContent = cached.content;
              this.setCacheEntry(filePath, cached);
            } else {
              const rawContent = await fs.readFile(filePath, 'utf-8');
              fileContent = redactSecrets(rawContent).text;
              this.setCacheEntry(filePath, {
                mtimeMs: fileStat.mtimeMs,
                size: fileStat.size,
                content: fileContent,
              });
            }

            totalBytes += fileStat.size;
            if (fileContent.trim()) {
              contents.push(`=== .harnirules/${mdFile} ===\n${fileContent.trim()}`);
            }
          } catch {
            // Ignore unreadable or unsafe file
          }
        }

        if (contents.length > 0) {
          return contents.join('\n\n');
        }
      } else if (stats.isFile()) {
        if (stats.size > MAX_HARNIRULES_FILE_BYTES) {
          return undefined;
        }
        const cached = this.harnirulesCache.get(rulesTarget);
        let rulesText: string;

        if (cached && cached.mtimeMs === stats.mtimeMs && cached.size === stats.size) {
          rulesText = cached.content;
          this.setCacheEntry(rulesTarget, cached);
        } else {
          const rawText = await fs.readFile(rulesTarget, 'utf-8');
          rulesText = redactSecrets(rawText).text;
          this.setCacheEntry(rulesTarget, {
            mtimeMs: stats.mtimeMs,
            size: stats.size,
            content: rulesText,
          });
        }

        if (rulesText.trim()) {
          return rulesText.trim();
        }
      }
    } catch {
      // Safe to ignore if .harnirules does not exist or escapes workspace
    }

    return undefined;
  }

  public async resolveEffectiveCustomInstructions(
    workspaceRoot: string,
    baseCustomInstructions?: string,
  ): Promise<string | undefined> {
    let effective =
      baseCustomInstructions ??
      (this.options.getBaseCustomInstructions ? this.options.getBaseCustomInstructions() : undefined);

    const rules = await this.readHarnirules(workspaceRoot);
    if (rules) {
      effective = effective ? `${effective}\n\n${rules}` : rules;
    }

    return effective;
  }

  public getSkillsFormatted(): string {
    return this.options.skillRegistry.formatSkillsForPrompt();
  }

  public async onBuildSystemPrompt(
    ctx: WorkflowPluginContext,
  ): Promise<SystemPromptSection[]> {
    if (!this.enabled) return [];
    const sections: SystemPromptSection[] = [];

    const formattedSkills = this.options.skillRegistry.formatSkillsForPrompt();
    if (formattedSkills && formattedSkills.trim()) {
      sections.push({
        id: 'harni.skills',
        content: formattedSkills.trim(),
        order: 70,
      });
    }

    const rulesContent = await this.readHarnirules(ctx.getWorkspaceRoot());
    if (rulesContent && rulesContent.trim()) {
      sections.push({
        id: 'harni.harnirules',
        content: `==== WORKSPACE RULES (.harnirules) ====\n${rulesContent.trim()}`,
        order: 100,
      });
    }

    return sections;
  }
}
