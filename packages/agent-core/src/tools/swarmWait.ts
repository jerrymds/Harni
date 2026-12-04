import type { SwarmMessage, ToolParametersSchema, ToolResult } from '@harni/types';
import { BaseTool, type ToolExecutionContext } from './baseTool.js';
import { extractChannelMentions } from '../swarm/swarmBoardService.js';

export interface SwarmWaitToolParams {
  since: number;
  mentions_only?: boolean;
  reason?: string;
}

export class SwarmWaitTool extends BaseTool<SwarmWaitToolParams> {
  public readonly name = 'swarm_wait';
  public readonly description =
    'Sleep until another member of the swarm posts a relevant message on the shared board. Checks for unread messages after `since` on subscribed channels (plus "main"). If unread matches exist, returns them immediately; otherwise parks the caller so you can end your turn at zero token cost until woken.';
  public readonly requiresApproval = false;

  public readonly parameters: ToolParametersSchema = {
    type: 'object',
    properties: {
      since: {
        type: 'number',
        description:
          'Highest message sequence number (`seq`) you have already seen. Messages with seq > since are checked.',
      },
      mentions_only: {
        type: 'boolean',
        description:
          'Wake only for @your-name, @prefix, @all, or @#subscribedChannel (default: true). Set false to wake on any message in subscribed channels + "main".',
      },
      reason: {
        type: 'string',
        description: 'Optional brief reason describing what you are waiting for.',
      },
    },
    required: ['since'],
  };

  private matchesWaitCriteria(
    msg: SwarmMessage,
    callerName: string,
    callerSubagentId: string | undefined,
    subscribedChannels: Set<string>,
    mentionsOnly: boolean,
  ): boolean {
    if (msg.sender.toLowerCase() === callerName.toLowerCase()) {
      return false;
    }
    if (callerSubagentId && msg.senderSubagentId === callerSubagentId) {
      return false;
    }

    const msgChannel = (msg.channel || 'main').toLowerCase();
    if (!subscribedChannels.has(msgChannel)) {
      return false;
    }

    if (!mentionsOnly) {
      return true;
    }

    const callerLower = callerName.toLowerCase();
    for (const tag of msg.mentions) {
      const tagLower = tag.toLowerCase();
      if (tagLower === 'all') {
        return true;
      }
      if (tagLower === callerLower || callerLower.startsWith(`${tagLower}-`)) {
        return true;
      }
    }

    const channelMentions = extractChannelMentions(msg.content);
    for (const ch of channelMentions) {
      if (subscribedChannels.has(ch.toLowerCase())) {
        return true;
      }
    }

    return false;
  }

  public async execute(
    params: SwarmWaitToolParams,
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
    const since =
      typeof params.since === 'number' && Number.isFinite(params.since) && params.since >= 0
        ? Math.floor(params.since)
        : 0;
    const mentionsOnly = params.mentions_only ?? true;

    const callerLookup = context.agentAlias || context.taskId || 'coordinator';
    const member = context.agentAlias
      ? (board.resolveMember(sessionId, callerLookup) ??
          (context.taskId ? board.resolveMember(sessionId, context.taskId) : undefined))
      : undefined;

    const callerName = member?.name || context.agentAlias || 'coordinator';
    const callerSubagentId = member?.subagentId || (context.agentAlias ? context.taskId : undefined);
    const coordinatorChannels = !context.agentAlias
      ? board
          .listChannels(sessionId)
          .filter((c) => c.members.some((m) => m.toLowerCase() === 'coordinator'))
          .map((c) => c.name)
      : [];
    const subscribedList = Array.from(
      new Set(['main', ...(member?.channels ?? coordinatorChannels)]),
    );
    const subscribedSet = new Set(subscribedList.map((c) => c.toLowerCase()));

    const candidates = board.getMessages(sessionId, { sinceSeq: since });
    const matching = candidates.filter((msg) =>
      this.matchesWaitCriteria(msg, callerName, callerSubagentId, subscribedSet, mentionsOnly),
    );

    if (matching.length > 0) {
      if (member) {
        board.updateMemberWaitState(sessionId, member.subagentId, {
          waitingSinceSeq: undefined,
          waitMentionsOnly: undefined,
          waitReason: undefined,
        });
      } else if (!context.agentAlias) {
        board.clearCoordinatorWaitState(sessionId);
      }
      const headSeq = board.getBoardState(sessionId).headSeq;
      return {
        toolCallId: '',
        output: JSON.stringify(
          {
            status: 'messages_available',
            headSeq,
            messages: matching,
          },
          null,
          2,
        ),
        summary: `Found ${matching.length} unread swarm message(s) after #${since}`,
      };
    }

    const headSeq = board.getBoardState(sessionId).headSeq;

    if (member) {
      board.updateMemberWaitState(sessionId, member.subagentId, {
        waitingSinceSeq: since,
        waitMentionsOnly: mentionsOnly,
        waitReason: params.reason,
      });
    } else if (callerSubagentId) {
      board.updateMemberWaitState(sessionId, callerSubagentId, {
        waitingSinceSeq: since,
        waitMentionsOnly: mentionsOnly,
        waitReason: params.reason,
      });
    } else if (!context.agentAlias) {
      board.setCoordinatorWaitState(sessionId, {
        waitingSinceSeq: headSeq,
        mentionsOnly: Boolean(mentionsOnly),
        channels: subscribedList,
      });
    }

    return {
      toolCallId: '',
      output: JSON.stringify(
        {
          status: 'parked',
          waitingSinceSeq: since,
          headSeq,
          mentionsOnly,
          subscribedChannels: subscribedList,
          ...(params.reason ? { reason: params.reason } : {}),
          instruction:
            'No matching unread messages on the swarm board. End your turn now without calling further tools; you will wake automatically when a matching message arrives.',
        },
        null,
        2,
      ),
      summary: `Parked waiting for swarm messages (since #${since})`,
    };
  }
}
