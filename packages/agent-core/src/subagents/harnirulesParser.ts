import { stripEdgeChars, type SubagentDefinition, type SubagentModelTier } from '@harni/types';
import { redactSecrets } from '../utils/secretGuard.js';

export interface ParsedSubagentRule {
  name: string;
  role?: string;
  model?: string;
  modelTier?: SubagentModelTier;
  allowedTools?: string[];
  writablePaths?: string[];
  readonlyPaths?: string[];
  systemPrompt?: string;
  maxTurns?: number;
  maxTokensBudget?: number;
  timeoutMs?: number;
}

function parsePathList(raw: string): string[] {
  return raw
    .split(/[,，]/)
    .map((item) => stripEdgeChars(item.trim(), '`\'"').trim())
    .filter(Boolean);
}

const WRITE_TOOL_NAMES = new Set([
  'write_file',
  'edit_file',
  'write_to_file',
  'replace_file_content',
]);

const EXEC_OR_ORCHESTRATION_TOOL_NAMES = new Set([
  'run_command',
  'execute_command',
  'invoke_subagent',
  'swarm',
  'swarm_wait',
  'define_subagent',
  'schedule',
  'memory_save',
  'memory_forget',
]);

export interface ApplyHarnirulesOptions {
  strictReadOnlyBuiltins?: ReadonlySet<string>;
  noWriteBuiltins?: ReadonlySet<string>;
}

function hasWriteTools(allowedTools: string[]): boolean {
  return allowedTools.some((tool) => WRITE_TOOL_NAMES.has(tool.trim().toLowerCase()));
}

export class HarnirulesParser {
  /**
   * Parse markdown content from .harnirules or sub-agent.md to extract subagent roles and models.
   * @param content Markdown file contents.
   * @param isDedicatedSubagentFile When true (e.g. sub-agent.md), parses all role headings directly.
   */
  public static parse(content: string, isDedicatedSubagentFile = false): ParsedSubagentRule[] {
    if (!content || content.trim().length === 0) {
      return [];
    }

    const lines = content.split(/\r?\n/);
    const rules: ParsedSubagentRule[] = [];

    // If it's a dedicated sub-agent.md file, treat the whole file as inSubagentSection by default
    let inSubagentSection = isDedicatedSubagentFile;
    let currentRule: ParsedSubagentRule | null = null;

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];

      // Check for section or role headers (#, ##, ###, ####) without overlapping regex
      let hashCount = 0;
      while (hashCount < line.length && hashCount < 4 && line[hashCount] === '#') {
        hashCount += 1;
      }
      if (hashCount >= 1 && hashCount < line.length && /\s/.test(line[hashCount]!)) {
        const level = hashCount;
        const title = line.slice(level + 1).trim();
        const lowerTitle = title.toLowerCase();

        // 1. Detect entering a subagent section
        if (
          lowerTitle.includes('subagent') ||
          lowerTitle.includes('子代理人') ||
          lowerTitle.includes('多代理') ||
          lowerTitle.includes('multi-agent') ||
          lowerTitle.includes('roles & models')
        ) {
          inSubagentSection = true;
          if (currentRule) {
            rules.push(currentRule);
            currentRule = null;
          }
          continue;
        }

        // 2. In a subagent section (or dedicated subagent file), detect a role definition
        if (inSubagentSection && (level === 2 || level === 3 || level === 4)) {
          const rawName = title.split(/[\s(]/)[0].toLowerCase();
          const metaTitles = ['overview', 'instructions', 'notes', 'rules', 'summary', '說明', '規範', '介紹'];
          if (!metaTitles.includes(rawName)) {
            if (currentRule) {
              rules.push(currentRule);
            }
            currentRule = {
              name: rawName,
            };
            continue;
          }
        }

        // 3. Exiting subagent section if hitting an unrelated top-level H1 or H2 in a general file
        if (!isDedicatedSubagentFile && inSubagentSection && level <= 2) {
          if (currentRule) {
            rules.push(currentRule);
            currentRule = null;
          }
          inSubagentSection = false;
        }
      }

      if (!inSubagentSection) {
        continue;
      }

      // Inside a subagent definition, parse bullet points
      if (currentRule) {
        const trimmedLine = line.trimStart();
        if (
          trimmedLine.length >= 2 &&
          (trimmedLine[0] === '-' || trimmedLine[0] === '*') &&
          /\s/.test(trimmedLine[1]!)
        ) {
          const itemText = trimmedLine.slice(2).trim();

          // Model Tier: fast | reasoning | inherit
          const tierMatch = itemText.match(
            /^(?:\*{1,2}|_{1,2})?(?:model\s*tier|tier|模型分流)(?:\*{1,2}|_{1,2})?\s*:\s*[`'"]?(fast|reasoning|inherit)[`'"]?/i,
          );
          if (tierMatch) {
            currentRule.modelTier = tierMatch[1].toLowerCase() as SubagentModelTier;
            continue;
          }

          // Model: gemini-3.8-flash (or fast / reasoning / inherit keyword)
          const modelMatch = itemText.match(
            /^(?:\*{1,2}|_{1,2})?model(?:\*{1,2}|_{1,2})?\s*:\s*[`'"]?([^`'"\r\n]+)[`'"]?/i,
          );
          if (modelMatch) {
            const rawModel = modelMatch[1].trim();
            const lowerModel = rawModel.toLowerCase();
            if (lowerModel === 'fast' || lowerModel === 'reasoning' || lowerModel === 'inherit') {
              currentRule.modelTier = lowerModel as SubagentModelTier;
            } else {
              currentRule.model = rawModel;
            }
            continue;
          }

          // Role: 代碼庫深度檢索
          const roleMatch = itemText.match(
            /^(?:\*{1,2}|_{1,2})?(?:role|title|角色)(?:\*{1,2}|_{1,2})?\s*:\s*[`'"]?([^`'"\r\n]+)[`'"]?/i,
          );
          if (roleMatch) {
            currentRule.role = roleMatch[1].trim();
            continue;
          }

          // Allowed Tools: read_file, search_files
          const toolsMatch = itemText.match(
            /^(?:\*{1,2}|_{1,2})?(?:allowed\s*tools|tools|工具)(?:\*{1,2}|_{1,2})?\s*:\s*([^`'"\r\n]+)/i,
          );
          if (toolsMatch) {
            const rawTools = toolsMatch[1]
              .replace(/[`'"]/g, '')
              .split(/[,，]/)
              .map((t) => t.trim())
              .filter(Boolean);
            currentRule.allowedTools = rawTools;
            continue;
          }

          const colonIdx = itemText.indexOf(':');
          const keyPart = colonIdx !== -1 ? itemText.slice(0, colonIdx).trim() : '';
          const valuePart = colonIdx !== -1 ? itemText.slice(colonIdx + 1).trim() : '';

          // Writable Paths: apps/web/**, packages/types/src/ui.ts
          if (
            colonIdx !== -1 &&
            valuePart &&
            /^(?:\*{1,2}|_{1,2})?(?:writable\s*paths?|writable|可寫路徑|允許修改(?:路徑)?)(?:\*{1,2}|_{1,2})?$/i.test(
              keyPart,
            )
          ) {
            const parsedPaths = parsePathList(valuePart);
            if (parsedPaths.length > 0) {
              currentRule.writablePaths = parsedPaths;
            }
            continue;
          }

          // Readonly Paths: apps/web/package.json, *.lock
          if (
            colonIdx !== -1 &&
            valuePart &&
            /^(?:\*{1,2}|_{1,2})?(?:read[-_\s]?only\s*paths?|readonly|唯讀路徑|禁止修改(?:路徑)?)(?:\*{1,2}|_{1,2})?$/i.test(
              keyPart,
            )
          ) {
            const parsedPaths = parsePathList(valuePart);
            if (parsedPaths.length > 0) {
              currentRule.readonlyPaths = parsedPaths;
            }
            continue;
          }

          // Instructions: 專門進行長上下文搜索
          if (
            colonIdx !== -1 &&
            valuePart &&
            /^(?:\*{1,2}|_{1,2})?(?:instructions?|system\s*prompt|prompt|指引|提示詞)(?:\*{1,2}|_{1,2})?$/i.test(
              keyPart,
            )
          ) {
            currentRule.systemPrompt = valuePart;
            continue;
          }

          // Max Turns: 20
          const turnsMatch = itemText.match(
            /^(?:\*{1,2}|_{1,2})?(?:max\s*turns?|輪次上限)(?:\*{1,2}|_{1,2})?\s*:\s*(\d+)/i,
          );
          if (turnsMatch) {
            currentRule.maxTurns = parseInt(turnsMatch[1], 10);
            continue;
          }

          // Max Tokens / Token Budget: 50000
          const tokensMatch = itemText.match(
            /^(?:\*{1,2}|_{1,2})?(?:max\s*tokens?(?:\s*budget)?|tokens?\s*budget|token預算|token上限)(?:\*{1,2}|_{1,2})?\s*:\s*(\d+)/i,
          );
          if (tokensMatch) {
            currentRule.maxTokensBudget = parseInt(tokensMatch[1], 10);
            continue;
          }

          // Timeout: 60000 / Timeout (ms): 60000
          const timeoutMatch = itemText.match(
            /^(?:\*{1,2}|_{1,2})?(?:timeout(?:\s*\(ms\))?|逾時(?:\(毫秒\))?|超時)(?:\*{1,2}|_{1,2})?\s*:\s*(\d+)/i,
          );
          if (timeoutMatch) {
            currentRule.timeoutMs = parseInt(timeoutMatch[1], 10);
            continue;
          }
        }
      }
    }

    if (currentRule) {
      rules.push(currentRule);
    }

    return rules;
  }

  /**
   * Apply parsed rules onto a target SubagentDefinition Map or SubagentRegistry
   */
  public static applyRules(
    rules: ParsedSubagentRule[],
    definitions: Map<string, SubagentDefinition>,
    options?: ApplyHarnirulesOptions,
  ): number {
    let appliedCount = 0;

    for (const rule of rules) {
      const normalizedName = rule.name.toLowerCase();
      const sanitizedPrompt = rule.systemPrompt
        ? redactSecrets(rule.systemPrompt).text
        : undefined;
      const existing = definitions.get(normalizedName);
      if (existing) {
        const isStrictReadOnly = options?.strictReadOnlyBuiltins?.has(normalizedName) ?? false;
        const isNoWrite = isStrictReadOnly || (options?.noWriteBuiltins?.has(normalizedName) ?? false);

        // Update existing definition with specified model, role, instructions, tools, budgets
        if (rule.model) {
          existing.model = rule.model;
        } else if (rule.modelTier) {
          existing.model = undefined;
        }
        if (rule.modelTier) existing.modelTier = rule.modelTier;
        if (rule.role) existing.role = rule.role;
        if (rule.allowedTools && rule.allowedTools.length > 0) {
          if (isStrictReadOnly) {
            const filtered = rule.allowedTools.filter((t) => {
              const lower = t.trim().toLowerCase();
              return !WRITE_TOOL_NAMES.has(lower) && !EXEC_OR_ORCHESTRATION_TOOL_NAMES.has(lower);
            });
            if (filtered.length > 0) {
              existing.allowedTools = filtered;
            }
            existing.enableWriteTools = false;
            existing.enableSubagentTools = false;
          } else if (isNoWrite) {
            const filtered = rule.allowedTools.filter(
              (t) => !WRITE_TOOL_NAMES.has(t.trim().toLowerCase()),
            );
            if (filtered.length > 0) {
              existing.allowedTools = filtered;
            }
            existing.enableWriteTools = false;
          } else {
            existing.allowedTools = rule.allowedTools;
            existing.enableWriteTools = hasWriteTools(rule.allowedTools);
          }
        } else if (isStrictReadOnly) {
          existing.enableWriteTools = false;
          existing.enableSubagentTools = false;
        } else if (isNoWrite) {
          existing.enableWriteTools = false;
        }
        if (sanitizedPrompt && !existing.systemPrompt.includes(sanitizedPrompt)) {
          existing.systemPrompt = `${existing.systemPrompt}\n\n[Project Custom Instructions (.harnirules)]:\n${sanitizedPrompt}`;
        }
        if (rule.maxTurns) existing.maxTurns = rule.maxTurns;
        if (rule.maxTokensBudget) existing.maxTokensBudget = rule.maxTokensBudget;
        if (rule.timeoutMs) existing.timeoutMs = rule.timeoutMs;
        if (rule.writablePaths && rule.writablePaths.length > 0) {
          existing.writablePaths = [...rule.writablePaths];
        }
        if (rule.readonlyPaths && rule.readonlyPaths.length > 0) {
          existing.readonlyPaths = [...rule.readonlyPaths];
        }
        appliedCount++;
      } else {
        // Create new dynamic subagent definition
        const newDef: SubagentDefinition = {
          name: normalizedName,
          role: rule.role || rule.name,
          description: `Custom subagent defined in .harnirules`,
          systemPrompt:
            sanitizedPrompt || `You are a specialized subagent for ${rule.role || rule.name}.`,
          model: rule.model,
          modelTier: rule.modelTier,
          allowedTools: rule.allowedTools,
          enableWriteTools: rule.allowedTools
            ? hasWriteTools(rule.allowedTools)
            : true,
          maxTurns: rule.maxTurns || 15,
          maxTokensBudget: rule.maxTokensBudget,
          timeoutMs: rule.timeoutMs,
          ...(rule.writablePaths && rule.writablePaths.length > 0
            ? { writablePaths: [...rule.writablePaths] }
            : {}),
          ...(rule.readonlyPaths && rule.readonlyPaths.length > 0
            ? { readonlyPaths: [...rule.readonlyPaths] }
            : {}),
        };
        definitions.set(newDef.name, newDef);
        appliedCount++;
      }
    }

    return appliedCount;
  }
}
