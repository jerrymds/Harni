import type {
  ChatMessage,
  SwarmMessageKind,
  SwarmPlanOverview,
  SwarmWorkspaceMode,
  ToolParametersSchema,
  ToolResult,
} from '@harni/types';
import { BaseTool, type ToolExecutionContext } from './baseTool.js';

export type SwarmToolAction =
  | 'title'
  | 'add'
  | 'post'
  | 'read'
  | 'status'
  | 'kill'
  | 'model'
  | 'models'
  | 'channel'
  | 'plan';

export type SwarmChannelOp = 'create' | 'list' | 'subscribe' | 'unsubscribe' | 'archive';

export interface SwarmToolParams {
  action: SwarmToolAction;
  title?: string;
  name?: string;
  brief?: string;
  message?: string;
  typeName?: string;
  model?: string;
  fork?: string;
  workspace?: SwarmWorkspaceMode;
  autoMergeWorktree?: boolean;
  channels?: string[];
  n?: number;
  tasks?: string[];
  maxTokensBudget?: number;
  timeoutMs?: number;
  writablePaths?: string[];
  readonlyPaths?: string[];
  limit?: number;
  since?: number;
  sinceId?: string;
  seqs?: number[];
  channel?: string;
  kind?: SwarmMessageKind;
  op?: SwarmChannelOp;
  topic?: string;
  plan?: SwarmPlanOverview;
}

const VALID_WORKSPACE_MODES = new Set<SwarmWorkspaceMode>([
  'inherit',
  'worktree',
  'share',
  'branch',
]);

export class SwarmTool extends BaseTool<SwarmToolParams> {
  public readonly name = 'swarm';
  public readonly description =
    'Collaborate with a swarm of peer subagents on a shared message board. Actions: "title" (name the swarm), "add" (spawn worker(s) with optional tasks sharding, n copies, fork context, channels, or workspace isolation), "post" (post a message to a channel with optional @mentions / @#channel), "read" (read messages by since/seqs/channel/sinceId/limit), "status" (view members, channels, plan, and board state), "kill" (terminate a worker), "model" (switch a worker or self model), "models" (list available models and quota), "channel" (create/list/subscribe/unsubscribe/archive channels), "plan" (coordinator sets swarm goal/tasks/threads overview).';
  public readonly requiresApproval = false;

  public readonly parameters: ToolParametersSchema = {
    type: 'object',
    properties: {
      action: {
        type: 'string',
        enum: [
          'title',
          'add',
          'post',
          'read',
          'status',
          'kill',
          'model',
          'models',
          'channel',
          'plan',
        ],
        description: 'Swarm action to perform.',
      },
      title: {
        type: 'string',
        description: 'Swarm title (for action="title").',
      },
      name: {
        type: 'string',
        description:
          'Short lowercase member name (for action="add", "kill", "model", or member target in "channel"). Base name when "n" or "tasks" is set.',
      },
      brief: {
        type: 'string',
        description: 'Assignment brief for new worker(s) (for action="add").',
      },
      message: {
        type: 'string',
        description:
          'Message text to post to the shared board (for action="post"). Use @name, @prefix, @coordinator, @all, or @#channel to notify.',
      },
      typeName: {
        type: 'string',
        description:
          'Subagent archetype for new worker(s) (e.g. "researcher", "coder", "reviewer", "architect", or "self"). Defaults to "self".',
      },
      model: {
        type: 'string',
        description: 'Model ID (for action="add" override or action="model" switch).',
      },
      fork: {
        type: 'string',
        description:
          'Optional source to fork conversation history from: "coordinator", an existing member name, or a subagentId.',
      },
      workspace: {
        type: 'string',
        enum: ['inherit', 'worktree', 'share', 'branch'],
        description:
          'Workspace isolation mode for new worker(s): "inherit" (default), "share" (isolated worktree + copy uncommitted dirty & untracked files), "branch" (clean worktree from HEAD), or "worktree".',
      },
      autoMergeWorktree: {
        type: 'boolean',
        description: 'Whether to auto-merge worktree changes on completion (default: false).',
      },
      channels: {
        type: 'array',
        items: { type: 'string' },
        description: 'Channels to auto-subscribe new worker(s) to (in addition to "main").',
      },
      n: {
        type: 'number',
        description: 'Number of homogeneous copies (<name>-1 .. <name>-n) for action="add".',
      },
      tasks: {
        type: 'array',
        items: { type: 'string' },
        description:
          'Per-worker slice targets (<name>-1 .. <name>-k), each combined with "brief" for action="add".',
      },
      maxTokensBudget: {
        type: 'number',
        description: 'Optional token budget per worker.',
      },
      timeoutMs: {
        type: 'number',
        description: 'Optional wall-clock timeout in ms per worker.',
      },
      writablePaths: {
        type: 'array',
        items: { type: 'string' },
        description:
          'Optional whitelist of workspace-relative paths or globs new worker(s) are allowed to modify (for action="add").',
      },
      readonlyPaths: {
        type: 'array',
        items: { type: 'string' },
        description:
          'Optional blacklist of workspace-relative paths or globs new worker(s) must never modify (for action="add", takes precedence over writablePaths).',
      },
      limit: {
        type: 'number',
        description: 'Max messages to return (for action="read").',
      },
      since: {
        type: 'number',
        description: 'Return messages with seq > since (for action="read").',
      },
      sinceId: {
        type: 'string',
        description: 'Return messages after this message ID (for action="read").',
      },
      seqs: {
        type: 'array',
        items: { type: 'number' },
        description: 'Return exact messages matching these seq numbers (for action="read").',
      },
      channel: {
        type: 'string',
        description:
          'Channel name (for action="post", action="read" where "*" reads all channels, or action="channel").',
      },
      kind: {
        type: 'string',
        enum: ['message', 'brief', 'done', 'stall', 'quota', 'user'],
        description: 'Optional explicit message kind (for action="post").',
      },
      op: {
        type: 'string',
        enum: ['create', 'list', 'subscribe', 'unsubscribe', 'archive'],
        description: 'Channel operation (for action="channel").',
      },
      topic: {
        type: 'string',
        description: 'Optional topic when creating a channel (for action="channel", op="create").',
      },
      plan: {
        type: 'object',
        description:
          'Structured swarm plan overview { goal: { title, line }, tasks: Record<string, string>, threads: Array<{ id, title, goal, tasks }>, updatedAt } (for action="plan").',
      },
    },
    required: ['action'],
  };

  public async execute(
    params: SwarmToolParams,
    context: ToolExecutionContext,
  ): Promise<ToolResult> {
    const board = context.swarmBoardService;
    if (!board) {
      return {
        toolCallId: '',
        isError: true,
        output: 'SwarmBoardService is not available in this execution context.',
      };
    }

    const sessionId = context.sessionId || 'default';
    const sender = context.agentAlias || 'coordinator';

    if (params.action === 'title') {
      if (context.agentAlias) {
        return {
          toolCallId: '',
          isError: true,
          output: 'Only the coordinator may set the swarm title.',
        };
      }
      if (!params.title || !params.title.trim()) {
        return {
          toolCallId: '',
          isError: true,
          output: 'Parameter "title" is required for action="title".',
        };
      }
      const state = board.setTitle(sessionId, params.title);
      return {
        toolCallId: '',
        output: `Swarm title set to "${state.title}".`,
        summary: `Swarm title: ${state.title}`,
      };
    }

    if (params.action === 'status') {
      const state = board.getBoardState(sessionId);
      return {
        toolCallId: '',
        output: JSON.stringify(
          {
            title: state.title || '(untitled)',
            headSeq: state.headSeq,
            memberCount: state.members.length,
            channels: state.channels,
            plan: state.plan,
            members: state.members.map((m) => ({
              name: m.name,
              subagentId: m.subagentId,
              typeName: m.typeName,
              status: m.status,
              model: m.model,
              addedBy: m.addedBy,
              workspaceIsolation: m.workspaceIsolation,
              channels: m.channels,
              waitingSinceSeq: m.waitingSinceSeq,
              waitMentionsOnly: m.waitMentionsOnly,
              waitReason: m.waitReason,
              worktreePath: m.worktreePath,
              worktreeBranch: m.worktreeBranch,
              forkedFrom: m.forkedFrom,
            })),
            messageCount: state.messages.length,
          },
          null,
          2,
        ),
        summary: `Swarm status: ${state.members.length} member(s), #${state.headSeq} seq`,
      };
    }

    if (params.action === 'read') {
      const messages = board.getMessages(sessionId, {
        sinceSeq: params.since,
        sinceId: params.sinceId,
        seqs: params.seqs,
        channel: params.channel,
        limit: params.limit ?? (params.seqs ? undefined : 30),
      });
      return {
        toolCallId: '',
        output: JSON.stringify(messages, null, 2),
        summary: `Read ${messages.length} swarm message(s)`,
      };
    }

    if (params.action === 'post') {
      const content = params.message ?? params.brief;
      if (!content || !content.trim()) {
        return {
          toolCallId: '',
          isError: true,
          output: 'Parameter "message" is required for action="post".',
        };
      }
      try {
        const posted = board.postMessage({
          sessionId,
          sender,
          senderSubagentId: context.agentAlias ? context.taskId : undefined,
          content: content.trim(),
          channel: params.channel,
          kind: params.kind,
        });
        return {
          toolCallId: '',
          output: JSON.stringify(posted, null, 2),
          summary: `Posted #${posted.seq} to #${posted.channel} (${posted.mentions.length} mention(s))`,
        };
      } catch (err: unknown) {
        return {
          toolCallId: '',
          isError: true,
          output: err instanceof Error ? err.message : String(err),
        };
      }
    }

    if (params.action === 'kill') {
      if (!params.name || !params.name.trim()) {
        return {
          toolCallId: '',
          isError: true,
          output: 'Parameter "name" is required for action="kill".',
        };
      }
      const member = board.resolveMember(sessionId, params.name.trim());
      if (!member) {
        return {
          toolCallId: '',
          isError: true,
          output: `Swarm member '${params.name}' not found.`,
        };
      }
      if (context.agentAlias && member.addedBy !== context.agentAlias) {
        return {
          toolCallId: '',
          isError: true,
          output: `Permission denied: worker '${context.agentAlias}' can only kill helpers it added (addedBy='${member.addedBy}').`,
        };
      }
      context.subagentManager?.killSubagent(member.subagentId, sessionId);
      board.updateMemberStatus(sessionId, member.subagentId, 'cancelled');
      board.updateMemberWorktree(sessionId, member.subagentId, undefined, undefined);
      return {
        toolCallId: '',
        output: `Swarm member '${member.name}' (${member.subagentId}) terminated.`,
        summary: `Killed swarm member ${member.name}`,
      };
    }

    if (params.action === 'models') {
      const quotaResp = await context.getAvailableModelsWithQuota?.();
      if (!quotaResp) {
        return {
          toolCallId: '',
          output: JSON.stringify(
            {
              available: false,
              currentModel: context.model ?? null,
              provider: context.provider ?? null,
              message: 'No model quota provider is configured in this execution context.',
            },
            null,
            2,
          ),
          summary: 'Model quota provider not configured',
        };
      }

      const lines: string[] = [
        `Provider: ${quotaResp.provider} (updatedAt: ${new Date(quotaResp.updatedAt).toISOString()})`,
      ];
      for (const pool of quotaResp.pools) {
        lines.push(`- Pool: ${pool.name} (${pool.id})${pool.isShared ? ' [shared]' : ''}`);
        for (const item of pool.items) {
          const resetStr = item.resetTimeFormatted || item.resetTime || '';
          lines.push(
            `  * ${item.name} [${item.limitType}]: ${item.remainingPercent}% remaining${resetStr ? ` (resets ${resetStr})` : ''}`,
          );
        }
      }
      if (quotaResp.error) {
        lines.push(`Error: ${quotaResp.error}`);
      }

      return {
        toolCallId: '',
        output: `${lines.join('\n')}\n\n${JSON.stringify(quotaResp, null, 2)}`,
        summary: `Listed ${quotaResp.pools.length} model quota pool(s) for ${quotaResp.provider}`,
      };
    }

    if (params.action === 'model') {
      if (!context.subagentManager) {
        return {
          toolCallId: '',
          isError: true,
          output: 'SubagentManager is not available in this execution context.',
        };
      }
      if (!params.model || !params.model.trim()) {
        return {
          toolCallId: '',
          isError: true,
          output: 'Parameter "model" is required for action="model".',
        };
      }
      const newModel = params.model.trim();
      const targetNameInput = params.name?.trim() || context.agentAlias;
      if (!targetNameInput) {
        return {
          toolCallId: '',
          isError: true,
          output: 'Parameter "name" is required when switching a worker model from coordinator.',
        };
      }

      const isSelfSwitch = Boolean(
        context.agentAlias && targetNameInput.toLowerCase() === context.agentAlias.toLowerCase(),
      );

      let member = board.resolveMember(sessionId, targetNameInput);
      const targetSubagentId = isSelfSwitch
        ? (member?.subagentId || context.taskId)
        : member?.subagentId;

      if (!targetSubagentId) {
        return {
          toolCallId: '',
          isError: true,
          output: `Swarm member '${targetNameInput}' not found.`,
        };
      }

      if (
        context.agentAlias &&
        !isSelfSwitch &&
        member &&
        member.addedBy !== context.agentAlias
      ) {
        return {
          toolCallId: '',
          isError: true,
          output: `Permission denied: worker '${context.agentAlias}' can only switch models for itself or helpers it added.`,
        };
      }

      const switchRes = await context.subagentManager.switchSubagentModel(
        targetSubagentId,
        newModel,
        sessionId,
      );
      if (!switchRes.success) {
        return {
          toolCallId: '',
          isError: true,
          output: switchRes.message,
        };
      }

      const resolvedName = member?.name || targetNameInput;
      board.updateMemberModel(sessionId, targetSubagentId, newModel);
      board.postMessage({
        sessionId,
        sender,
        senderSubagentId: context.agentAlias ? context.taskId : undefined,
        content: `Swarm member '${resolvedName}' switched model to '${newModel}'${switchRes.resumed ? ' and resumed work.' : '.'}`,
        channel: 'main',
      });

      return {
        toolCallId: '',
        output: JSON.stringify(switchRes, null, 2),
        summary: `Switched ${resolvedName} model to ${newModel}`,
      };
    }

    if (params.action === 'channel') {
      const op = params.op || 'list';
      if (op === 'list') {
        const channels = board.listChannels(sessionId);
        return {
          toolCallId: '',
          output: JSON.stringify(channels, null, 2),
          summary: `Listed ${channels.length} swarm channel(s)`,
        };
      }

      const channelName = (params.channel || params.name || '').trim().replace(/^#/, '');
      if (!channelName) {
        return {
          toolCallId: '',
          isError: true,
          output: `Parameter "channel" is required for action="channel" with op="${op}".`,
        };
      }

      if (op === 'create') {
        const ch = board.createChannel(sessionId, {
          name: channelName,
          topic: params.topic,
          createdBy: sender,
        });
        return {
          toolCallId: '',
          output: JSON.stringify(ch, null, 2),
          summary: `Created channel #${ch.name}`,
        };
      }

      if (op === 'subscribe') {
        const targetMember =
          params.name && params.channel && params.name.trim() !== params.channel.trim()
            ? params.name.trim()
            : sender;
        if (context.agentAlias && targetMember.toLowerCase() !== sender.toLowerCase()) {
          return {
            toolCallId: '',
            isError: true,
            output: `Permission denied: worker '${context.agentAlias}' can only subscribe itself, not '${targetMember}'.`,
          };
        }
        try {
          const ch = board.subscribeChannel(sessionId, channelName, targetMember);
          return {
            toolCallId: '',
            output: JSON.stringify(ch, null, 2),
            summary: `Subscribed ${targetMember} to #${ch.name}`,
          };
        } catch (err: unknown) {
          return {
            toolCallId: '',
            isError: true,
            output: err instanceof Error ? err.message : String(err),
          };
        }
      }

      if (op === 'unsubscribe') {
        const targetMember =
          params.name && params.channel && params.name.trim() !== params.channel.trim()
            ? params.name.trim()
            : sender;
        if (context.agentAlias && targetMember.toLowerCase() !== sender.toLowerCase()) {
          return {
            toolCallId: '',
            isError: true,
            output: `Permission denied: worker '${context.agentAlias}' can only unsubscribe itself, not '${targetMember}'.`,
          };
        }
        const ok = board.unsubscribeChannel(sessionId, channelName, targetMember);
        return {
          toolCallId: '',
          isError: !ok,
          output: ok
            ? `Unsubscribed '${targetMember}' from #${channelName}.`
            : `Unable to unsubscribe '${targetMember}' from #${channelName} (cannot unsubscribe from main or channel/member not found).`,
          summary: ok
            ? `Unsubscribed ${targetMember} from #${channelName}`
            : `Unsubscribe skipped for #${channelName}`,
        };
      }

      if (op === 'archive') {
        const existingChannel = board
          .listChannels(sessionId)
          .find((c) => c.name.toLowerCase() === channelName.toLowerCase());
        if (
          context.agentAlias &&
          existingChannel &&
          existingChannel.createdBy.toLowerCase() !== context.agentAlias.toLowerCase()
        ) {
          return {
            toolCallId: '',
            isError: true,
            output: `Permission denied: only coordinator or channel creator ('${existingChannel.createdBy}') may archive '#${existingChannel.name}'.`,
          };
        }
        const ok = board.archiveChannel(sessionId, channelName);
        if (!ok) {
          return {
            toolCallId: '',
            isError: true,
            output: `Cannot archive channel '#${channelName}' (cannot archive 'main' or channel not found).`,
          };
        }
        return {
          toolCallId: '',
          output: `Archived channel #${channelName}.`,
          summary: `Archived channel #${channelName}`,
        };
      }

      return {
        toolCallId: '',
        isError: true,
        output: `Unsupported channel op '${String(op)}'.`,
      };
    }

    if (params.action === 'plan') {
      if (context.agentAlias) {
        return {
          toolCallId: '',
          isError: true,
          output: 'Only the coordinator may update the swarm plan overview.',
        };
      }
      if (!params.plan || typeof params.plan !== 'object' || !params.plan.goal) {
        return {
          toolCallId: '',
          isError: true,
          output: 'Parameter "plan" with { goal, tasks, threads } is required for action="plan".',
        };
      }
      const plan: SwarmPlanOverview = {
        goal: params.plan.goal,
        tasks: params.plan.tasks ?? {},
        threads: Array.isArray(params.plan.threads) ? params.plan.threads : [],
        updatedAt: params.plan.updatedAt || Date.now(),
      };
      const updated = board.setPlan(sessionId, plan);
      return {
        toolCallId: '',
        output: JSON.stringify(updated.plan, null, 2),
        summary: `Updated swarm plan: ${plan.goal.title}`,
      };
    }

    // action === 'add'
    if (!context.subagentManager) {
      return {
        toolCallId: '',
        isError: true,
        output: 'SubagentManager is not available in this execution context.',
      };
    }
    if (!params.name || !params.name.trim()) {
      return {
        toolCallId: '',
        isError: true,
        output: 'Parameter "name" is required for action="add".',
      };
    }
    if (!params.brief || !params.brief.trim()) {
      return {
        toolCallId: '',
        isError: true,
        output: 'Parameter "brief" is required for action="add".',
      };
    }

    const baseName = params.name.trim().toLowerCase().replace(/\s+/g, '-');
    const brief = params.brief.trim();
    const typeName = params.typeName?.trim() || 'self';
    const rawWorkspace = params.workspace?.trim().toLowerCase() as SwarmWorkspaceMode | undefined;
    const isolation: SwarmWorkspaceMode =
      rawWorkspace && VALID_WORKSPACE_MODES.has(rawWorkspace) ? rawWorkspace : 'inherit';
    const autoMergeWorktree = params.autoMergeWorktree === true;

    if (context.isReadOnlyAgent) {
      if (isolation !== 'inherit') {
        return {
          toolCallId: '',
          isError: true,
          output: `Read-only swarm member cannot spawn workers with workspace isolation '${isolation}'.`,
          summary: 'Blocked isolated swarm worker in read-only context',
        };
      }
      if (!context.subagentManager.isReadOnlyType(typeName)) {
        return {
          toolCallId: '',
          isError: true,
          output: `Read-only swarm member cannot spawn writable or command-executing worker type '${typeName}'.`,
          summary: 'Blocked writable swarm worker in read-only context',
        };
      }
    }

    let initialMessages: ChatMessage[] | undefined;
    if (params.fork) {
      initialMessages = context.resolveForkMessages?.(params.fork);
      if (!initialMessages) {
        return {
          toolCallId: '',
          isError: true,
          output: `Fork source '${params.fork}' was not found or has no conversation history.`,
        };
      }
    }

    const MAX_SWARM_BATCH = 20;
    const workers: Array<{ workerName: string; prompt: string }> = [];
    if (params.tasks && params.tasks.length > 0) {
      if (params.tasks.length > MAX_SWARM_BATCH) {
        return {
          toolCallId: '',
          isError: true,
          output: `Too many tasks (${params.tasks.length}); maximum allowed per batch is ${MAX_SWARM_BATCH}.`,
        };
      }
      params.tasks.forEach((slice, idx) => {
        workers.push({
          workerName: `${baseName}-${idx + 1}`,
          prompt: `${brief}\n\n[Assigned Slice ${idx + 1}/${params.tasks!.length}]:\n${slice}`,
        });
      });
    } else if (params.n !== undefined) {
      if (!Number.isFinite(params.n) || params.n < 1) {
        return {
          toolCallId: '',
          isError: true,
          output: `Parameter "n" must be a positive number, got ${params.n}.`,
        };
      }
      const count = Math.floor(params.n);
      if (count > MAX_SWARM_BATCH) {
        return {
          toolCallId: '',
          isError: true,
          output: `Requested worker count (${count}) exceeds maximum allowed per batch (${MAX_SWARM_BATCH}).`,
        };
      }
      if (count > 1) {
        for (let i = 1; i <= count; i++) {
          workers.push({
            workerName: `${baseName}-${i}`,
            prompt: `${brief}\n\n[Worker Copy ${i}/${count}]`,
          });
        }
      } else {
        workers.push({ workerName: baseName, prompt: brief });
      }
    } else {
      workers.push({ workerName: baseName, prompt: brief });
    }

    for (const w of workers) {
      const existing = board.resolveMember(sessionId, w.workerName);
      if (
        existing &&
        (existing.status === 'pending' ||
          existing.status === 'running' ||
          existing.status === 'waiting_for_input')
      ) {
        return {
          toolCallId: '',
          isError: true,
          output: `Swarm member '${w.workerName}' is already active (status: ${existing.status}).`,
        };
      }
    }

    const spawnParams = workers.map((w) => ({
      typeName,
      role: w.workerName,
      alias: w.workerName,
      prompt: `${w.prompt}\n\n[Swarm Collaboration]: You are swarm member "${w.workerName}" (added by "${sender}"). Use \`swarm\` (post/read/status/channel/model/models) and \`swarm_wait\` (zero-token sleep) to coordinate with peers or @${sender}.`,
      sessionId,
      parentId: context.taskId || 'parent',
      workspaceRoot: context.workspaceRoot,
      depth: (context.depth ?? 0) + 1,
      model: params.model,
      parentModel: context.model,
      locale: context.locale,
      modelTierMap: context.modelTierMap,
      provider: context.provider,
      apiKey: context.apiKey,
      baseURL: context.baseURL,
      parentSignal: context.parentSignal,
      onFileDiff: context.onFileDiff,
      onDiagnostics: context.onDiagnostics,
      onTerminalData: context.onTerminalData,
      onCodeModified: context.onCodeModified,
      anthropicOAuth: context.anthropicOAuth,
      openaiOAuth: context.openaiOAuth,
      openaiAccountId: context.openaiAccountId,
      localOnlyMode: context.localOnlyMode,
      background: true,
      maxTokensBudget: params.maxTokensBudget,
      timeoutMs: params.timeoutMs,
      writablePaths: params.writablePaths,
      readonlyPaths: params.readonlyPaths,
      parentFileScopePolicy: context.fileScopePolicy,
      callerIsReadOnly: context.isReadOnlyAgent,
      isolation,
      autoMergeWorktree,
      forkedFrom: params.fork,
      initialMessages,
      swarmEnabled: true,
      swarmBoardService: board,
      getSessionMessages: context.getSessionMessages,
      getAvailableModelsWithQuota: context.getAvailableModelsWithQuota,
    }));

    const results = await context.subagentManager.spawnSubagents(spawnParams);
    const failedIndex = results.findIndex((res) => !res || res.id.startsWith('failed_'));
    if (failedIndex !== -1) {
      const failedWorker = workers[failedIndex];
      const failedRes = results[failedIndex];
      for (const res of results) {
        if (res && !res.id.startsWith('failed_')) {
          context.subagentManager.manageSubagents('kill', [res.id], sessionId);
        }
      }
      return {
        toolCallId: '',
        isError: true,
        output: `Failed to spawn swarm worker '${failedWorker.workerName}': ${failedRes?.error || failedRes?.result || 'Unknown error'}`,
      };
    }

    const registered: Array<{ name: string; subagentId: string; status: string }> = [];

    for (let i = 0; i < workers.length; i++) {
      const w = workers[i];
      const res = results[i]!;
      const instInfo = context.subagentManager.getInstance(res.id)?.getInfo();
      board.registerMember(sessionId, {
        name: w.workerName,
        subagentId: res.id,
        role: w.workerName,
        typeName,
        model: instInfo?.model || params.model,
        status: res.status,
        addedBy: sender,
        workspaceIsolation: isolation,
        channels: params.channels,
        worktreePath: instInfo?.worktreePath,
        worktreeBranch: instInfo?.worktreeBranch,
        forkedFrom: params.fork,
      });
      // Publicly record the brief on the board without @mentioning the newly spawned worker itself
      board.postMessage({
        sessionId,
        sender,
        senderSubagentId: context.agentAlias ? context.taskId : undefined,
        content: `[Assigned to ${w.workerName}] ${w.prompt}`,
        channel: 'main',
        kind: 'brief',
      });
      registered.push({ name: w.workerName, subagentId: res.id, status: res.status });
    }

    return {
      toolCallId: '',
      output: JSON.stringify(registered, null, 2),
      summary: `Added ${registered.length} swarm worker(s): ${registered.map((r) => r.name).join(', ')}`,
    };
  }
}
