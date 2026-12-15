/**
 * Tool Alias & Parameter Adapter for Antigravity CLI (`agy`) and cross-provider compatibility.
 *
 * `agy` has a built-in system prompt and fine-tuned weights that bias the model toward its own
 * native tool names (`view_file`, `run_command`, `grep_search`, `list_dir`, `find_by_name`,
 * `multi_replace_file_content`) and PascalCase argument keys (`TargetFile`, `CodeContent`,
 * `TargetContent`, `ReplacementContent`, `AbsolutePath`, `CommandLine`, `Cwd`, etc.).
 *
 * This adapter transparently maps `agy` tool names and parameter schemas to Harni's canonical
 * `ToolRegistry` definitions so Harni can control tool execution, Git Checkpoints, Monaco Diff
 * previews, and Linter feedback without single-turn monolith timeouts.
 */

import { HARNI_ACP_MCP_TOOL_PREFIX } from '../providers/harniAcpMcpBridge.js';

export const AGY_TOOL_NAME_ALIASES: Readonly<Record<string, string>> = {
  // File reading
  view_file: 'read_file',
  view_file_outline: 'read_file',
  view_code_item: 'read_file',
  read: 'read_file',

  // File writing
  write_file: 'write_file',
  write_to_file: 'write_file',
  create_file: 'write_file',

  // File editing / replacement
  edit_file: 'edit_file',
  replace_file_content: 'edit_file',
  multi_replace_file_content: 'edit_file',
  str_replace_editor: 'edit_file',

  // Command execution
  run_command: 'run_command',
  execute_command: 'run_command',
  bash: 'run_command',
  shell: 'run_command',

  // Directory listing & file finding
  list_dir: 'list_files',
  find_by_name: 'list_files',
  ls: 'list_files',

  // Code / content search
  grep_search: 'search_files',
  grep: 'search_files',
  ripgrep: 'search_files',
};

/**
 * Resolves an incoming tool name (including `agy` built-in tool names) to Harni's canonical tool name.
 */
export function resolveCanonicalToolName(rawName: string): string {
  if (!rawName) return rawName;
  let trimmed = rawName.trim();
  if (trimmed.startsWith(HARNI_ACP_MCP_TOOL_PREFIX)) {
    trimmed = trimmed.slice(HARNI_ACP_MCP_TOOL_PREFIX.length);
  }
  return (
    AGY_TOOL_NAME_ALIASES[trimmed] ??
    AGY_TOOL_NAME_ALIASES[trimmed.toLowerCase()] ??
    trimmed
  );
}

/**
 * Canonical tool names considered mutating/destructive when enforcing read-only
 * native ACP tool guards (Ask mode, strict orchestration, or read-only subagents).
 */
export const NATIVE_MUTATING_TOOL_NAMES: ReadonlySet<string> = new Set([
  'write_file',
  'edit_file',
  'run_command',
  'delete_file',
  'remove_file',
  'move_file',
  'rename_file',
  'apply_patch',
  'notebook_edit',
  'multi_edit',
  'write_notebook',
  'schedule',
  'define_subagent',
  'swarm',
  'swarm_wait',
  'memory_save',
  'memory_forget',
  'invoke_subagent',
  'send_message',
  'manage_subagents',
  'create_directory',
  'copy_file',
  'patch_file',
  'send_command_input',
]);

/**
 * Returns true if the given raw native ACP tool name resolves to a mutating tool.
 */
export function isMutatingNativeTool(rawName: string): boolean {
  if (!rawName) return false;
  const canonical = resolveCanonicalToolName(rawName).toLowerCase();
  return NATIVE_MUTATING_TOOL_NAMES.has(canonical);
}

function firstDefined<T = unknown>(
  obj: Record<string, unknown>,
  keys: string[],
): T | undefined {
  for (const key of keys) {
    if (obj[key] !== undefined && obj[key] !== null) {
      return obj[key] as T;
    }
  }
  return undefined;
}

function toOptionalNumber(val: unknown): number | undefined {
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  if (typeof val === 'string' && val.trim() !== '') {
    const parsed = Number(val);
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
}

function toOptionalBoolean(val: unknown): boolean | undefined {
  if (typeof val === 'boolean') return val;
  if (typeof val === 'string') {
    const lower = val.trim().toLowerCase();
    if (lower === 'true' || lower === '1') return true;
    if (lower === 'false' || lower === '0') return false;
  }
  return undefined;
}

function toOptionalStringArray(val: unknown): string[] | undefined {
  if (Array.isArray(val)) {
    return val.map((v) => String(v).trim()).filter(Boolean);
  }
  if (typeof val === 'string' && val.trim() !== '') {
    return val
      .split(',')
      .map((v) => v.trim())
      .filter(Boolean);
  }
  return undefined;
}

/**
 * Normalizes tool arguments from `agy` (PascalCase / native schema) or other LLM variants
 * into Harni's canonical camelCase tool parameter schema.
 */
export function normalizeToolArguments(
  rawName: string,
  rawArgs: Record<string, unknown> | undefined | null,
): Record<string, unknown> {
  const args: Record<string, unknown> =
    rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs) ? { ...rawArgs } : {};
  const canonical = resolveCanonicalToolName(rawName);

  switch (canonical) {
    case 'read_file': {
      const filePath = firstDefined<string>(args, [
        'path',
        'AbsolutePath',
        'TargetFile',
        'File',
        'file_path',
        'filepath',
        'filePath',
      ]);
      if (filePath !== undefined) args.path = String(filePath);

      const startLine = toOptionalNumber(
        firstDefined(args, ['startLine', 'StartLine', 'start_line']),
      );
      if (startLine !== undefined) args.startLine = startLine;

      const endLine = toOptionalNumber(firstDefined(args, ['endLine', 'EndLine', 'end_line']));
      if (endLine !== undefined) args.endLine = endLine;
      break;
    }

    case 'write_file':
    case 'write_to_file': {
      const filePath = firstDefined<string>(args, [
        'path',
        'TargetFile',
        'AbsolutePath',
        'File',
        'file_path',
        'filepath',
        'filePath',
      ]);
      if (filePath !== undefined) args.path = String(filePath);

      const content = firstDefined<string>(args, [
        'content',
        'CodeContent',
        'code_content',
        'text',
        'fileText',
      ]);
      if (content !== undefined) args.content = String(content);
      delete args.ArtifactMetadata;
      break;
    }

    case 'edit_file':
    case 'replace_file_content': {
      const filePath = firstDefined<string>(args, [
        'path',
        'TargetFile',
        'AbsolutePath',
        'File',
        'file_path',
        'filepath',
        'filePath',
      ]);
      if (filePath !== undefined) args.path = String(filePath);

      const targetContent = firstDefined<string>(args, [
        'targetContent',
        'TargetContent',
        'target_content',
        'old_str',
        'oldString',
        'search',
      ]);
      if (targetContent !== undefined) args.targetContent = String(targetContent);

      const replacementContent = firstDefined<string>(args, [
        'replacementContent',
        'ReplacementContent',
        'replacement_content',
        'new_str',
        'newString',
        'replace',
      ]);
      if (replacementContent !== undefined) args.replacementContent = String(replacementContent);

      const allowMultiple = toOptionalBoolean(
        firstDefined(args, ['allowMultiple', 'AllowMultiple', 'allow_multiple']),
      );
      if (allowMultiple !== undefined) args.allowMultiple = allowMultiple;

      const rawChunks = firstDefined<unknown[]>(args, [
        'replacementChunks',
        'ReplacementChunks',
        'replacement_chunks',
        'chunks',
      ]);
      if (Array.isArray(rawChunks) && rawChunks.length > 0) {
        const normalizedChunks = rawChunks
          .filter((c): c is Record<string, unknown> => Boolean(c && typeof c === 'object'))
          .map((c) => {
            const tc = firstDefined<string>(c, [
              'targetContent',
              'TargetContent',
              'target_content',
              'old_str',
              'search',
            ]);
            const rc = firstDefined<string>(c, [
              'replacementContent',
              'ReplacementContent',
              'replacement_content',
              'new_str',
              'replace',
            ]);
            const am = toOptionalBoolean(
              firstDefined(c, ['allowMultiple', 'AllowMultiple', 'allow_multiple']),
            );
            return {
              targetContent: tc !== undefined ? String(tc) : '',
              replacementContent: rc !== undefined ? String(rc) : '',
              ...(am !== undefined ? { allowMultiple: am } : {}),
            };
          });
        args.replacementChunks = normalizedChunks;

        if (normalizedChunks.length === 1 && args.targetContent === undefined) {
          args.targetContent = normalizedChunks[0]!.targetContent;
          args.replacementContent = normalizedChunks[0]!.replacementContent;
          if (normalizedChunks[0]!.allowMultiple !== undefined && args.allowMultiple === undefined) {
            args.allowMultiple = normalizedChunks[0]!.allowMultiple;
          }
        }
      }
      break;
    }

    case 'run_command':
    case 'execute_command': {
      const command = firstDefined<string>(args, [
        'command',
        'CommandLine',
        'command_line',
        'cmd',
      ]);
      if (command !== undefined) args.command = String(command);

      const cwd = firstDefined<string>(args, [
        'cwd',
        'Cwd',
        'WorkingDirectory',
        'working_directory',
        'DirectoryPath',
      ]);
      if (cwd !== undefined) args.cwd = String(cwd);
      break;
    }

    case 'list_files': {
      const dirPath = firstDefined<string>(args, [
        'path',
        'DirectoryPath',
        'SearchDirectory',
        'TargetDirectory',
        'directory_path',
        'dir',
      ]);
      if (dirPath !== undefined) args.path = String(dirPath);

      const recursive = toOptionalBoolean(firstDefined(args, ['recursive', 'Recursive']));
      if (recursive !== undefined) {
        args.recursive = recursive;
      } else if (rawName.trim().toLowerCase() === 'list_dir') {
        // agy's `list_dir` only lists immediate children of DirectoryPath
        args.recursive = false;
      }

      const pattern = firstDefined<string>(args, ['pattern', 'Pattern', 'glob']);
      if (pattern !== undefined) args.pattern = String(pattern);
      break;
    }

    case 'search_files': {
      const query = firstDefined<string>(args, [
        'query',
        'Query',
        'Pattern',
        'search_term',
        'regex',
      ]);
      if (query !== undefined) args.query = String(query);

      const searchPath = firstDefined<string>(args, [
        'path',
        'SearchPath',
        'SearchDirectory',
        'DirectoryPath',
        'search_path',
      ]);
      if (searchPath !== undefined) args.path = String(searchPath);

      const isRegex = toOptionalBoolean(firstDefined(args, ['isRegex', 'IsRegex', 'is_regex']));
      if (isRegex !== undefined) args.isRegex = isRegex;
      break;
    }

    case 'invoke_subagent': {
      let rawSubagents = firstDefined<unknown[]>(args, ['subagents', 'Subagents']);
      if (
        !Array.isArray(rawSubagents) &&
        firstDefined(args, [
          'prompt',
          'Prompt',
          'role',
          'Role',
          'typeName',
          'TypeName',
          'type',
        ]) !== undefined
      ) {
        rawSubagents = [args];
      }
      if (Array.isArray(rawSubagents)) {
        args.subagents = rawSubagents
          .filter((s): s is Record<string, unknown> => Boolean(s && typeof s === 'object'))
          .map((s) => {
            const typeName = firstDefined<string>(s, [
              'typeName',
              'TypeName',
              'type_name',
              'type',
            ]);
            const role = firstDefined<string>(s, ['role', 'Role']);
            const prompt = firstDefined<string>(s, ['prompt', 'Prompt']);
            const model = firstDefined<string>(s, ['model', 'Model']);
            const background = toOptionalBoolean(firstDefined(s, ['background', 'Background']));
            const maxTokensBudget = toOptionalNumber(
              firstDefined(s, ['maxTokensBudget', 'max_tokens_budget']),
            );
            const timeoutMs = toOptionalNumber(firstDefined(s, ['timeoutMs', 'timeout_ms']));
            const rawIsolation = firstDefined<string>(s, [
              'isolation',
              'Isolation',
              'Workspace',
              'workspace',
            ]);
            let isolation: 'worktree' | 'share' | 'branch' | 'inherit' | undefined;
            if (rawIsolation !== undefined) {
              const isoLower = String(rawIsolation).trim().toLowerCase();
              if (
                isoLower === 'worktree' ||
                isoLower === 'branch' ||
                isoLower === 'share' ||
                isoLower === 'inherit'
              ) {
                isolation = isoLower;
              }
            }
            const autoMergeWorktree = toOptionalBoolean(
              firstDefined(s, ['autoMergeWorktree', 'auto_merge_worktree']),
            );
            const fork = firstDefined<string>(s, ['fork', 'Fork']);
            const writablePaths = toOptionalStringArray(
              firstDefined(s, ['writablePaths', 'writable_paths', 'WritablePaths']),
            );
            const readonlyPaths = toOptionalStringArray(
              firstDefined(s, ['readonlyPaths', 'readonly_paths', 'ReadonlyPaths']),
            );

            return {
              typeName: typeName !== undefined ? String(typeName) : 'self',
              role: role !== undefined ? String(role) : 'Subagent',
              prompt: prompt !== undefined ? String(prompt) : '',
              ...(model !== undefined && model !== 'inherit' ? { model: String(model) } : {}),
              ...(background !== undefined ? { background } : {}),
              ...(maxTokensBudget !== undefined ? { maxTokensBudget } : {}),
              ...(timeoutMs !== undefined ? { timeoutMs } : {}),
              ...(isolation !== undefined ? { isolation } : {}),
              ...(autoMergeWorktree !== undefined ? { autoMergeWorktree } : {}),
              ...(fork !== undefined ? { fork: String(fork) } : {}),
              ...(writablePaths !== undefined ? { writablePaths } : {}),
              ...(readonlyPaths !== undefined ? { readonlyPaths } : {}),
            };
          });
      }
      break;
    }

    case 'send_message': {
      const subagentId = firstDefined<string>(args, [
        'subagentId',
        'Recipient',
        'recipient',
        'ConversationId',
        'conversationId',
        'subagent_id',
      ]);
      if (subagentId !== undefined) args.subagentId = String(subagentId);

      const message = firstDefined<string>(args, ['message', 'Message', 'content', 'prompt']);
      if (message !== undefined) args.message = String(message);
      break;
    }

    case 'manage_subagents': {
      const action = firstDefined<string>(args, ['action', 'Action']);
      if (action !== undefined) args.action = String(action).toLowerCase();

      const subagentIds = firstDefined<unknown[]>(args, [
        'subagentIds',
        'ConversationIds',
        'conversationIds',
        'subagent_ids',
      ]);
      if (Array.isArray(subagentIds)) {
        args.subagentIds = subagentIds.map((id) => String(id));
      }
      break;
    }

    case 'define_subagent': {
      const name = firstDefined<string>(args, ['name', 'Name']);
      if (name !== undefined) args.name = String(name);

      const description = firstDefined<string>(args, ['description', 'Description']);
      if (description !== undefined) args.description = String(description);

      const systemPrompt = firstDefined<string>(args, [
        'systemPrompt',
        'system_prompt',
        'SystemPrompt',
      ]);
      if (systemPrompt !== undefined) args.systemPrompt = String(systemPrompt);

      const role = firstDefined<string>(args, ['role', 'Role']);
      if (role !== undefined) args.role = String(role);

      const enableWriteTools = toOptionalBoolean(
        firstDefined(args, ['enableWriteTools', 'enable_write_tools', 'EnableWriteTools']),
      );
      if (enableWriteTools !== undefined) args.enableWriteTools = enableWriteTools;

      const enableSubagentTools = toOptionalBoolean(
        firstDefined(args, ['enableSubagentTools', 'enable_subagent_tools', 'EnableSubagentTools']),
      );
      if (enableSubagentTools !== undefined) args.enableSubagentTools = enableSubagentTools;
      break;
    }

    case 'ask_question': {
      const questionsList = firstDefined<unknown[]>(args, ['questions', 'Questions']);
      if (!args.question && Array.isArray(questionsList) && questionsList.length > 0) {
        const firstQ = questionsList[0];
        if (firstQ && typeof firstQ === 'object' && !Array.isArray(firstQ)) {
          const qObj = firstQ as Record<string, unknown>;
          const qText = firstDefined<string>(qObj, ['question', 'Question']);
          if (qText !== undefined) args.question = String(qText);
          const qOpts = firstDefined<unknown[]>(qObj, ['options', 'Options']);
          if (Array.isArray(qOpts)) args.options = qOpts.map((o) => String(o));
          const qMulti = toOptionalBoolean(
            firstDefined(qObj, ['is_multi_select', 'isMultiSelect', 'IsMultiSelect']),
          );
          if (qMulti !== undefined) args.is_multi_select = qMulti;
        }
      } else {
        const qText = firstDefined<string>(args, ['question', 'Question']);
        if (qText !== undefined) args.question = String(qText);
        const qOpts = firstDefined<unknown[]>(args, ['options', 'Options']);
        if (Array.isArray(qOpts)) args.options = qOpts.map((o) => String(o));
        const qMulti = toOptionalBoolean(
          firstDefined(args, ['is_multi_select', 'isMultiSelect', 'IsMultiSelect']),
        );
        if (qMulti !== undefined) args.is_multi_select = qMulti;
      }
      break;
    }

    case 'use_skill': {
      const skillName = firstDefined<string>(args, [
        'skill_name',
        'skillName',
        'SkillName',
        'name',
        'Name',
      ]);
      if (skillName !== undefined) args.skillName = String(skillName);
      break;
    }

    case 'contrastive_probe': {
      const taskDescription = firstDefined<string>(args, [
        'taskDescription',
        'task_description',
        'TaskDescription',
      ]);
      if (taskDescription !== undefined) args.taskDescription = String(taskDescription);

      const candidates = firstDefined<unknown[]>(args, ['candidates', 'Candidates']);
      if (Array.isArray(candidates)) {
        args.candidates = candidates;
      }
      break;
    }

    case 'memory_search': {
      const query = firstDefined<string>(args, ['query', 'Query', 'q', 'search']);
      if (query !== undefined) args.query = String(query);

      const scope = firstDefined<string>(args, ['scope', 'Scope']);
      if (scope !== undefined) args.scope = String(scope).trim().toLowerCase();

      const category = firstDefined<string>(args, ['category', 'Category']);
      if (category !== undefined) args.category = String(category).trim().toLowerCase();

      const tags = toOptionalStringArray(firstDefined(args, ['tags', 'Tags']));
      if (tags !== undefined) args.tags = tags;

      const relatedFile = firstDefined<string>(args, [
        'relatedFile',
        'related_file',
        'RelatedFile',
        'file',
      ]);
      if (relatedFile !== undefined) args.relatedFile = String(relatedFile);

      const pinnedOnly = toOptionalBoolean(
        firstDefined(args, ['pinnedOnly', 'pinned_only', 'PinnedOnly']),
      );
      if (pinnedOnly !== undefined) args.pinnedOnly = pinnedOnly;

      const includeEpisodes = toOptionalBoolean(
        firstDefined(args, ['includeEpisodes', 'include_episodes', 'IncludeEpisodes']),
      );
      if (includeEpisodes !== undefined) args.includeEpisodes = includeEpisodes;

      const limit = toOptionalNumber(firstDefined(args, ['limit', 'Limit']));
      if (limit !== undefined) args.limit = limit;
      break;
    }

    case 'memory_save': {
      const id = firstDefined<string>(args, ['id', 'Id', 'memoryId', 'memory_id']);
      if (id !== undefined) args.id = String(id);

      const title = firstDefined<string>(args, ['title', 'Title']);
      if (title !== undefined) args.title = String(title);

      const content = firstDefined<string>(args, ['content', 'Content', 'body', 'text']);
      if (content !== undefined) args.content = String(content);

      const scope = firstDefined<string>(args, ['scope', 'Scope']);
      if (scope !== undefined) args.scope = String(scope).trim().toLowerCase();

      const category = firstDefined<string>(args, ['category', 'Category']);
      if (category !== undefined) args.category = String(category).trim().toLowerCase();

      const triggerCondition = firstDefined<string>(args, [
        'triggerCondition',
        'trigger_condition',
        'TriggerCondition',
      ]);
      if (triggerCondition !== undefined) args.triggerCondition = String(triggerCondition);

      const tags = toOptionalStringArray(firstDefined(args, ['tags', 'Tags']));
      if (tags !== undefined) args.tags = tags;

      const relatedFiles = toOptionalStringArray(
        firstDefined(args, ['relatedFiles', 'related_files', 'RelatedFiles', 'files']),
      );
      if (relatedFiles !== undefined) args.relatedFiles = relatedFiles;

      const pinned = toOptionalBoolean(firstDefined(args, ['pinned', 'Pinned']));
      if (pinned !== undefined) args.pinned = pinned;

      const confidence = toOptionalNumber(firstDefined(args, ['confidence', 'Confidence']));
      if (confidence !== undefined) args.confidence = confidence;
      break;
    }

    case 'memory_forget': {
      const id = firstDefined<string>(args, ['id', 'Id', 'memoryId', 'memory_id']);
      if (id !== undefined) args.id = String(id);

      const query = firstDefined<string>(args, ['query', 'Query', 'q', 'search']);
      if (query !== undefined) args.query = String(query);
      break;
    }

    case 'swarm': {
      const action = firstDefined<string>(args, ['action', 'Action']);
      if (action !== undefined) args.action = String(action).trim().toLowerCase();

      const title = firstDefined<string>(args, ['title', 'Title']);
      if (title !== undefined) args.title = String(title);

      const name = firstDefined<string>(args, ['name', 'Name']);
      if (name !== undefined) args.name = String(name);

      const brief = firstDefined<string>(args, ['brief', 'Brief']);
      if (brief !== undefined) args.brief = String(brief);

      const message = firstDefined<string>(args, ['message', 'Message', 'content', 'Content']);
      if (message !== undefined) args.message = String(message);

      const typeName = firstDefined<string>(args, ['typeName', 'TypeName', 'type_name']);
      if (typeName !== undefined) args.typeName = String(typeName);

      const model = firstDefined<string>(args, ['model', 'Model']);
      if (model !== undefined) args.model = String(model);

      const fork = firstDefined<string>(args, ['fork', 'Fork']);
      if (fork !== undefined) args.fork = String(fork);

      const rawWorkspace = firstDefined<string>(args, ['workspace', 'Workspace', 'isolation', 'Isolation']);
      if (rawWorkspace !== undefined) {
        const wsLower = String(rawWorkspace).trim().toLowerCase();
        if (
          wsLower === 'inherit' ||
          wsLower === 'worktree' ||
          wsLower === 'share' ||
          wsLower === 'branch'
        ) {
          args.workspace = wsLower;
        }
      }

      const autoMergeWorktree = toOptionalBoolean(
        firstDefined(args, ['autoMergeWorktree', 'auto_merge_worktree', 'AutoMergeWorktree']),
      );
      if (autoMergeWorktree !== undefined) args.autoMergeWorktree = autoMergeWorktree;

      const channels = toOptionalStringArray(firstDefined(args, ['channels', 'Channels']));
      if (channels !== undefined) args.channels = channels;

      const writablePaths = toOptionalStringArray(
        firstDefined(args, ['writablePaths', 'writable_paths', 'WritablePaths']),
      );
      if (writablePaths !== undefined) args.writablePaths = writablePaths;

      const readonlyPaths = toOptionalStringArray(
        firstDefined(args, ['readonlyPaths', 'readonly_paths', 'ReadonlyPaths']),
      );
      if (readonlyPaths !== undefined) args.readonlyPaths = readonlyPaths;

      const channel = firstDefined<string>(args, ['channel', 'Channel']);
      if (channel !== undefined) args.channel = String(channel);

      const op = firstDefined<string>(args, ['op', 'Op']);
      if (op !== undefined) args.op = String(op).trim().toLowerCase();

      const topic = firstDefined<string>(args, ['topic', 'Topic']);
      if (topic !== undefined) args.topic = String(topic);

      const since = toOptionalNumber(firstDefined(args, ['since', 'Since', 'sinceSeq', 'since_seq']));
      if (since !== undefined) args.since = since;

      const sinceId = firstDefined<string>(args, ['sinceId', 'since_id', 'SinceId']);
      if (sinceId !== undefined) args.sinceId = String(sinceId);

      const limit = toOptionalNumber(firstDefined(args, ['limit', 'Limit']));
      if (limit !== undefined) args.limit = limit;
      break;
    }

    case 'swarm_wait': {
      const since = toOptionalNumber(firstDefined(args, ['since', 'Since', 'sinceSeq', 'since_seq']));
      if (since !== undefined) args.since = since;

      const mentionsOnly = toOptionalBoolean(
        firstDefined(args, ['mentions_only', 'mentionsOnly', 'MentionsOnly']),
      );
      if (mentionsOnly !== undefined) args.mentions_only = mentionsOnly;

      const reason = firstDefined<string>(args, ['reason', 'Reason']);
      if (reason !== undefined) args.reason = String(reason);
      break;
    }
  }

  return args;
}

/**
 * Normalizes both tool name and arguments in a single call.
 */
export function normalizeToolCall(
  rawName: string,
  rawArgs: Record<string, unknown> | undefined | null,
): { name: string; arguments: Record<string, unknown> } {
  const name = resolveCanonicalToolName(rawName);
  const normalizedArgs = normalizeToolArguments(rawName, rawArgs);
  return { name, arguments: normalizedArgs };
}
