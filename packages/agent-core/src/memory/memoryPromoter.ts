import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { stripEdgeChars, stripTrailingChars, type MemoryItem, type MemoryPromoteResult, type MemoryPromoteTarget } from '@harni/types';
import type { SkillRegistry } from '../skills/skillRegistry.js';
import { resolveSafePath } from '../utils/pathSecurity.js';
import type { MemoryService } from './memoryService.js';

function escapeYamlDoubleQuotes(value: string): string {
  return value.replace(/[\r\n]+/g, ' ').replace(/\\/g, '\\\\').replace(/"/g, '\\"').trim();
}

function buildHarnirulesMarkdown(memory: MemoryItem): string {
  const lines: string[] = [
    `# Learned Rule: ${memory.title}`,
    '',
    `- **Category**: ${memory.category}`,
    `- **Source Memory ID**: ${memory.id}`,
  ];
  if (memory.triggerCondition) {
    lines.push(`- **Trigger Condition**: ${memory.triggerCondition}`);
  }
  if (memory.relatedFiles.length > 0) {
    lines.push(`- **Related Files**: ${memory.relatedFiles.join(', ')}`);
  }
  if (memory.tags.length > 0) {
    lines.push(`- **Tags**: ${memory.tags.join(', ')}`);
  }
  lines.push('', '## Guidance', '', memory.content.trim(), '');
  return lines.join('\n');
}

function buildSkillMarkdown(memory: MemoryItem, skillName: string): string {
  const description = escapeYamlDoubleQuotes(memory.title);
  const lines: string[] = [
    '---',
    `name: ${skillName}`,
    `description: "${description}"`,
    'category: workflow',
    'tools: read_file, edit_file',
    '---',
    '',
    `# ${memory.title}`,
    '',
  ];
  if (memory.triggerCondition) {
    lines.push(`## When to Apply`, '', memory.triggerCondition, '');
  }
  lines.push('## Instructions', '', memory.content.trim(), '');
  if (memory.relatedFiles.length > 0) {
    lines.push('## Related Files', '', ...memory.relatedFiles.map((f) => `- \`${f}\``), '');
  }
  if (memory.tags.length > 0) {
    lines.push(`**Tags**: ${memory.tags.join(', ')}`, '');
  }
  return lines.join('\n');
}

/**
 * Promotes durable workspace memories into `.harnirules/learned-<slug>.md` rule files
 * or `.skills/learned-<slug>/SKILL.md` reusable agent skills.
 */
export class MemoryPromoter {
  constructor(
    private readonly memoryService: MemoryService,
    private readonly skillRegistry?: SkillRegistry,
  ) {}

  public buildSafeSlug(title: string, id: string): string {
    const idAlnum = id.replace(/[^a-zA-Z0-9]/g, '');
    const id6 = (idAlnum.slice(-6) || 'mem').toLowerCase();

    const asciiSlug = stripTrailingChars(
      stripEdgeChars(title.toLowerCase().replace(/[^a-z0-9]+/g, '-'), '-').slice(0, 40),
      '-',
    );

    const prefix = asciiSlug || 'rule';
    return `${prefix}-${id6}`;
  }

  public async promote(
    memoryId: string,
    target: MemoryPromoteTarget,
    workspaceRoot: string,
  ): Promise<MemoryPromoteResult> {
    const memory = this.memoryService.getMemory(memoryId);
    if (!memory) {
      throw new Error(`Memory not found: ${memoryId}`);
    }

    const slug = this.buildSafeSlug(memory.title, memory.id);
    const skillName = `learned-${slug}`;
    const relativePosixPath =
      target === 'harnirules'
        ? `.harnirules/${skillName}.md`
        : `.skills/${skillName}/SKILL.md`;

    const absolutePath = resolveSafePath(relativePosixPath, workspaceRoot);

    const fileContent =
      target === 'harnirules'
        ? buildHarnirulesMarkdown(memory)
        : buildSkillMarkdown(memory, skillName);

    await fs.mkdir(path.dirname(absolutePath), { recursive: true });
    await fs.writeFile(absolutePath, fileContent, 'utf-8');

    if (target === 'skill' && this.skillRegistry) {
      await this.skillRegistry.discoverWorkspaceSkills(workspaceRoot);
    }

    const updated = this.memoryService.getStore().setPromotedTo(memory.id, relativePosixPath);
    const resultMemory: MemoryItem = updated ?? {
      ...memory,
      promotedTo: relativePosixPath,
    };

    return {
      memory: resultMemory,
      target,
      promotedTo: relativePosixPath,
      absolutePath,
    };
  }
}
