import { EventEmitter } from 'node:events';
import type {
  SubagentStatus,
  SwarmBoardState,
  SwarmChannelInfo,
  SwarmMemberInfo,
  SwarmMessage,
  SwarmMessageKind,
  SwarmPersistenceAdapter,
  SwarmPlanOverview,
  SwarmScreenshot,
  SwarmWorkspaceMode,
} from '@harni/types';

export interface CoordinatorWaitState {
  waitingSinceSeq: number;
  mentionsOnly: boolean;
  channels?: string[];
}

interface InternalSwarmBoard {
  sessionId: string;
  title: string;
  headSeq: number;
  channels: Map<string, SwarmChannelInfo>;
  members: Map<string, SwarmMemberInfo>;
  subagentToMember: Map<string, string>;
  messages: SwarmMessage[];
  plan?: SwarmPlanOverview;
  coordinatorWaitState?: CoordinatorWaitState;
  stallMonitorEnabled?: boolean;
  lastActivityAt?: number;
  updatedAt: number;
}

export interface RegisterSwarmMemberParams {
  name: string;
  subagentId: string;
  role: string;
  typeName: string;
  model?: string;
  status: SubagentStatus;
  addedBy: string;
  workspaceIsolation?: SwarmWorkspaceMode;
  channels?: string[];
  worktreePath?: string;
  worktreeBranch?: string;
  forkedFrom?: string;
}

export interface PostSwarmMessageParams {
  sessionId: string;
  sender: string;
  senderSubagentId?: string;
  content: string;
  channel?: string;
  kind?: SwarmMessageKind;
}

export interface CreateSwarmChannelParams {
  name: string;
  topic?: string;
  createdBy: string;
}

export interface GetSwarmMessagesOptions {
  limit?: number;
  sinceId?: string;
  sinceSeq?: number;
  seqs?: number[];
  channel?: string;
}

export const MAX_SWARM_BOARD_MESSAGES = 500;

export function extractMentions(content: string): string[] {
  const mentions: string[] = [];
  const seen = new Set<string>();
  const regex = /(?:^|[\s(,;[])@([a-zA-Z0-9_-]+)/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(content)) !== null) {
    const tag = match[1];
    if (tag && !seen.has(tag)) {
      seen.add(tag);
      mentions.push(tag);
    }
  }
  return mentions;
}

export function extractChannelMentions(content: string): string[] {
  const channels: string[] = [];
  const seen = new Set<string>();
  const regex = /(?:^|[\s(,;[])@#([a-zA-Z0-9_-]+)/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(content)) !== null) {
    const ch = match[1];
    if (ch && !seen.has(ch.toLowerCase())) {
      seen.add(ch.toLowerCase());
      channels.push(ch);
    }
  }
  return channels;
}

export function classifySwarmMessageKind(
  content: string,
  explicitKind?: SwarmMessageKind,
): SwarmMessageKind {
  if (explicitKind) return explicitKind;
  if (content.includes('[done]')) return 'done';
  if (content.includes('[stall]')) return 'stall';
  if (content.includes('[quota]')) return 'quota';
  if (content.includes('[Assigned to ')) return 'brief';
  return 'message';
}

export function extractScreenshots(content: string): SwarmScreenshot[] | undefined {
  const screenshots: SwarmScreenshot[] = [];
  for (const rawLine of content.split(/\r?\n/)) {
    if (!rawLine.startsWith('Screenshot:')) continue;
    const rest = rawLine.slice('Screenshot:'.length);
    const pipeIdx = rest.indexOf('|');
    if (pipeIdx === -1) continue;
    const filePath = rest.slice(0, pipeIdx).trim();
    const caption = rest.slice(pipeIdx + 1).trim();
    if (filePath && caption) {
      screenshots.push({ path: filePath, caption });
    }
  }
  return screenshots.length > 0 ? screenshots : undefined;
}

function normalizeChannelName(raw?: string): string {
  const cleaned = (raw ?? '').trim().replace(/^#/, '');
  return cleaned || 'main';
}

function createDefaultMainChannel(now = Date.now()): SwarmChannelInfo {
  return {
    name: 'main',
    topic: 'Default swarm coordination channel',
    createdBy: 'system',
    createdAt: now,
    archived: false,
    members: [],
  };
}

function cloneMessage(m: SwarmMessage): SwarmMessage {
  return {
    ...m,
    mentions: [...m.mentions],
    ...(m.screenshots ? { screenshots: m.screenshots.map((s) => ({ ...s })) } : {}),
  };
}

function cloneMember(m: SwarmMemberInfo): SwarmMemberInfo {
  return {
    ...m,
    ...(m.channels ? { channels: [...m.channels] } : {}),
  };
}

function cloneChannel(c: SwarmChannelInfo): SwarmChannelInfo {
  return {
    ...c,
    members: [...c.members],
  };
}

function clonePlan(plan?: SwarmPlanOverview): SwarmPlanOverview | undefined {
  if (!plan) return undefined;
  return {
    goal: { ...plan.goal },
    tasks: { ...plan.tasks },
    threads: plan.threads.map((t) => ({ ...t, tasks: [...t.tasks] })),
    updatedAt: plan.updatedAt,
  };
}

export class SwarmBoardService extends EventEmitter {
  private boards = new Map<string, InternalSwarmBoard>();
  private msgCounter = 0;
  private persistenceAdapter?: SwarmPersistenceAdapter;

  public setPersistenceAdapter(adapter: SwarmPersistenceAdapter): void {
    this.persistenceAdapter = adapter;
  }

  private hydrateBoard(loaded: SwarmBoardState): InternalSwarmBoard {
    const now = loaded.updatedAt || Date.now();
    const channels = new Map<string, SwarmChannelInfo>();
    channels.set('main', createDefaultMainChannel(now));
    for (const ch of loaded.channels ?? []) {
      const norm = normalizeChannelName(ch.name);
      channels.set(norm.toLowerCase(), {
        ...ch,
        name: norm,
        members: [...(ch.members ?? [])],
      });
    }

    const members = new Map<string, SwarmMemberInfo>();
    const subagentToMember = new Map<string, string>();
    for (const m of loaded.members ?? []) {
      const cloned = cloneMember(m);
      if (!cloned.channels || cloned.channels.length === 0) {
        cloned.channels = ['main'];
      }
      members.set(cloned.name, cloned);
      subagentToMember.set(cloned.subagentId, cloned.name);
    }

    let maxMsgSeq = 0;
    const messages: SwarmMessage[] = (loaded.messages ?? []).map((m, idx) => {
      const seq = typeof m.seq === 'number' && m.seq > 0 ? m.seq : idx + 1;
      if (seq > maxMsgSeq) maxMsgSeq = seq;
      return {
        ...cloneMessage(m),
        seq,
        channel: normalizeChannelName(m.channel),
      };
    });

    const headSeq = Math.max(loaded.headSeq ?? 0, maxMsgSeq, 0);

    const internal: InternalSwarmBoard = {
      sessionId: loaded.sessionId,
      title: loaded.title ?? '',
      headSeq,
      channels,
      members,
      subagentToMember,
      messages,
      plan: clonePlan(loaded.plan),
      stallMonitorEnabled: loaded.stallMonitorEnabled,
      lastActivityAt: loaded.lastActivityAt,
      updatedAt: now,
    };
    this.boards.set(loaded.sessionId, internal);
    return internal;
  }

  private loadBoardIfExists(sessionId: string): InternalSwarmBoard | undefined {
    const existing = this.boards.get(sessionId);
    if (existing) return existing;
    if (!this.persistenceAdapter) return undefined;
    const loaded = this.persistenceAdapter.loadSwarmBoard(sessionId);
    if (!loaded) return undefined;
    return this.hydrateBoard(loaded);
  }

  private getOrCreateBoard(sessionId: string): InternalSwarmBoard {
    const existing = this.loadBoardIfExists(sessionId);
    if (existing) return existing;

    const now = Date.now();
    const channels = new Map<string, SwarmChannelInfo>();
    channels.set('main', createDefaultMainChannel(now));

    const board: InternalSwarmBoard = {
      sessionId,
      title: '',
      headSeq: 0,
      channels,
      members: new Map<string, SwarmMemberInfo>(),
      subagentToMember: new Map<string, string>(),
      messages: [],
      stallMonitorEnabled: true,
      lastActivityAt: now,
      updatedAt: now,
    };
    this.boards.set(sessionId, board);
    return board;
  }

  private ensureChannelInternal(
    board: InternalSwarmBoard,
    channelName: string,
    createdBy = 'system',
    topic?: string,
  ): SwarmChannelInfo {
    const norm = normalizeChannelName(channelName);
    const key = norm.toLowerCase();
    let ch = board.channels.get(key);
    if (!ch) {
      ch = {
        name: norm,
        topic,
        createdBy,
        createdAt: Date.now(),
        archived: false,
        members: [],
      };
      board.channels.set(key, ch);
    }
    return ch;
  }

  private persistBoard(board: InternalSwarmBoard, snapshot?: SwarmBoardState): void {
    if (!this.persistenceAdapter) return;
    this.persistenceAdapter.saveSwarmBoard(snapshot ?? this.toPublicBoard(board));
  }

  private toPublicBoard(board: InternalSwarmBoard): SwarmBoardState {
    return {
      sessionId: board.sessionId,
      title: board.title,
      headSeq: board.headSeq,
      channels: Array.from(board.channels.values()).map(cloneChannel),
      members: Array.from(board.members.values()).map(cloneMember),
      messages: board.messages.map(cloneMessage),
      ...(board.plan ? { plan: clonePlan(board.plan) } : {}),
      ...(board.stallMonitorEnabled !== undefined
        ? { stallMonitorEnabled: board.stallMonitorEnabled }
        : {}),
      ...(board.lastActivityAt !== undefined ? { lastActivityAt: board.lastActivityAt } : {}),
      updatedAt: board.updatedAt,
    };
  }

  public getBoardState(sessionId: string): SwarmBoardState {
    const board = this.loadBoardIfExists(sessionId);
    if (!board) {
      const now = Date.now();
      return {
        sessionId,
        title: '',
        headSeq: 0,
        channels: [createDefaultMainChannel(now)],
        members: [],
        messages: [],
        updatedAt: now,
      };
    }
    return this.toPublicBoard(board);
  }

  public listBoards(): SwarmBoardState[] {
    return Array.from(this.boards.values()).map((board) => this.toPublicBoard(board));
  }

  public setTitle(sessionId: string, title: string): SwarmBoardState {
    const board = this.getOrCreateBoard(sessionId);
    board.title = title.trim();
    board.updatedAt = Date.now();
    const snapshot = this.toPublicBoard(board);
    this.persistBoard(board, snapshot);
    this.emit('swarm:updated', snapshot);
    return snapshot;
  }

  public setPlan(sessionId: string, plan: SwarmPlanOverview): SwarmBoardState {
    const board = this.getOrCreateBoard(sessionId);
    const now = Date.now();
    board.plan = clonePlan({
      ...plan,
      updatedAt: plan.updatedAt || now,
    });
    board.updatedAt = now;
    const snapshot = this.toPublicBoard(board);
    this.persistBoard(board, snapshot);
    this.emit('swarm:updated', snapshot);
    return snapshot;
  }

  public createChannel(
    sessionId: string,
    params: CreateSwarmChannelParams,
  ): SwarmChannelInfo {
    const board = this.getOrCreateBoard(sessionId);
    const norm = normalizeChannelName(params.name);
    const key = norm.toLowerCase();
    const now = Date.now();
    let ch = board.channels.get(key);
    if (ch) {
      if (params.topic !== undefined) {
        ch.topic = params.topic;
      }
      if (ch.archived) {
        ch.archived = false;
      }
    } else {
      ch = {
        name: norm,
        topic: params.topic,
        createdBy: params.createdBy,
        createdAt: now,
        archived: false,
        members: [],
      };
      board.channels.set(key, ch);
    }
    board.updatedAt = now;
    const snapshot = this.toPublicBoard(board);
    this.persistBoard(board, snapshot);
    this.emit('swarm:updated', snapshot);
    return cloneChannel(ch);
  }

  public listChannels(sessionId: string): SwarmChannelInfo[] {
    const board = this.loadBoardIfExists(sessionId);
    if (!board) {
      return [createDefaultMainChannel()];
    }
    return Array.from(board.channels.values()).map(cloneChannel);
  }

  public subscribeChannel(
    sessionId: string,
    channel: string,
    memberName: string,
  ): SwarmChannelInfo {
    const board = this.getOrCreateBoard(sessionId);
    const norm = normalizeChannelName(channel);
    const existingChannel = board.channels.get(norm.toLowerCase());
    if (existingChannel?.archived) {
      throw new Error(
        `Channel #${existingChannel.name} is archived and cannot accept new subscriptions.`,
      );
    }

    const trimmedMember = memberName.trim();
    const isCoordinator = trimmedMember.toLowerCase() === 'coordinator';
    const member = isCoordinator ? undefined : this.findMemberInternal(board, trimmedMember);
    if (!isCoordinator && !member) {
      throw new Error(`Swarm member '${memberName}' is not registered on the board.`);
    }

    const resolvedName = isCoordinator ? 'coordinator' : member!.name;
    const ch = this.ensureChannelInternal(board, norm, resolvedName);
    if (!ch.members.some((m) => m.toLowerCase() === resolvedName.toLowerCase())) {
      ch.members.push(resolvedName);
    }
    if (member) {
      const existingChannels = member.channels ?? ['main'];
      if (!existingChannels.some((c) => c.toLowerCase() === norm.toLowerCase())) {
        member.channels = [...existingChannels, ch.name];
      }
      member.updatedAt = Date.now();
    }
    board.updatedAt = Date.now();
    const snapshot = this.toPublicBoard(board);
    this.persistBoard(board, snapshot);
    this.emit('swarm:updated', snapshot);
    return cloneChannel(ch);
  }

  public unsubscribeChannel(
    sessionId: string,
    channel: string,
    memberName: string,
  ): boolean {
    const board = this.loadBoardIfExists(sessionId);
    if (!board) return false;
    const norm = normalizeChannelName(channel);
    if (norm.toLowerCase() === 'main') {
      return false;
    }
    const ch = board.channels.get(norm.toLowerCase());
    let changed = false;
    if (ch) {
      const before = ch.members.length;
      ch.members = ch.members.filter((m) => m.toLowerCase() !== memberName.toLowerCase());
      if (ch.members.length !== before) changed = true;
    }
    const member = this.findMemberInternal(board, memberName);
    if (member && member.channels) {
      const before = member.channels.length;
      member.channels = member.channels.filter((c) => c.toLowerCase() !== norm.toLowerCase());
      if (member.channels.length !== before) {
        member.updatedAt = Date.now();
        changed = true;
      }
    }
    if (changed) {
      board.updatedAt = Date.now();
      const snapshot = this.toPublicBoard(board);
      this.persistBoard(board, snapshot);
      this.emit('swarm:updated', snapshot);
    }
    return changed;
  }

  public archiveChannel(sessionId: string, channel: string): boolean {
    const board = this.loadBoardIfExists(sessionId);
    if (!board) return false;
    const norm = normalizeChannelName(channel);
    if (norm.toLowerCase() === 'main') {
      return false;
    }
    const ch = board.channels.get(norm.toLowerCase());
    if (!ch) return false;
    if (ch.archived) return true;
    ch.archived = true;
    board.updatedAt = Date.now();
    const snapshot = this.toPublicBoard(board);
    this.persistBoard(board, snapshot);
    this.emit('swarm:updated', snapshot);
    return true;
  }

  public registerMember(
    sessionId: string,
    params: RegisterSwarmMemberParams,
  ): SwarmMemberInfo {
    const board = this.getOrCreateBoard(sessionId);
    const now = Date.now();

    const subscribedChannels: string[] = [];
    const seenChannels = new Set<string>();
    for (const rawCh of ['main', ...(params.channels ?? [])]) {
      const norm = normalizeChannelName(rawCh);
      const lower = norm.toLowerCase();
      if (!seenChannels.has(lower)) {
        seenChannels.add(lower);
        const chInfo = this.ensureChannelInternal(board, norm, params.addedBy);
        subscribedChannels.push(chInfo.name);
        if (!chInfo.members.some((m) => m.toLowerCase() === params.name.toLowerCase())) {
          chInfo.members.push(params.name);
        }
      }
    }

    const info: SwarmMemberInfo = {
      name: params.name,
      subagentId: params.subagentId,
      role: params.role,
      typeName: params.typeName,
      model: params.model,
      status: params.status,
      addedBy: params.addedBy,
      workspaceIsolation: params.workspaceIsolation,
      channels: subscribedChannels,
      worktreePath: params.worktreePath,
      worktreeBranch: params.worktreeBranch,
      forkedFrom: params.forkedFrom,
      createdAt: now,
      updatedAt: now,
    };

    const previous = board.members.get(params.name);
    if (previous && previous.subagentId !== params.subagentId) {
      board.subagentToMember.delete(previous.subagentId);
    }
    board.members.set(params.name, info);
    board.subagentToMember.set(params.subagentId, params.name);
    board.lastActivityAt = now;
    board.updatedAt = now;

    const snapshot = this.toPublicBoard(board);
    this.persistBoard(board, snapshot);
    this.emit('swarm:updated', snapshot);
    return cloneMember(info);
  }

  private findMemberInternal(
    board: InternalSwarmBoard,
    nameOrSubagentId: string,
  ): SwarmMemberInfo | undefined {
    const direct = board.members.get(nameOrSubagentId);
    if (direct) return direct;

    const bySubId = board.subagentToMember.get(nameOrSubagentId);
    if (bySubId) {
      const m = board.members.get(bySubId);
      if (m) return m;
    }

    const lower = nameOrSubagentId.toLowerCase();
    for (const m of board.members.values()) {
      if (m.name.toLowerCase() === lower) {
        return m;
      }
    }
    return undefined;
  }

  public updateMemberStatus(
    sessionId: string,
    subagentId: string,
    status: SubagentStatus,
  ): void {
    const board = this.loadBoardIfExists(sessionId);
    if (!board) return;
    const member = this.findMemberInternal(board, subagentId);
    if (!member) return;
    if (member.status === status) return;
    const now = Date.now();
    member.status = status;
    member.updatedAt = now;
    board.updatedAt = now;
    const snapshot = this.toPublicBoard(board);
    this.persistBoard(board, snapshot);
    this.emit('swarm:updated', snapshot);
  }

  public updateMemberModel(
    sessionId: string,
    subagentId: string,
    model: string,
  ): void {
    const board = this.loadBoardIfExists(sessionId);
    if (!board) return;
    const member = this.findMemberInternal(board, subagentId);
    if (!member) return;
    const now = Date.now();
    member.model = model;
    member.updatedAt = now;
    board.updatedAt = now;
    const snapshot = this.toPublicBoard(board);
    this.persistBoard(board, snapshot);
    this.emit('swarm:updated', snapshot);
  }

  public updateMemberWorktree(
    sessionId: string,
    subagentId: string,
    worktreePath?: string,
    worktreeBranch?: string,
  ): void {
    const board = this.loadBoardIfExists(sessionId);
    if (!board) return;
    const member = this.findMemberInternal(board, subagentId);
    if (!member) return;
    const now = Date.now();
    member.worktreePath = worktreePath;
    member.worktreeBranch = worktreeBranch;
    member.updatedAt = now;
    board.updatedAt = now;
    const snapshot = this.toPublicBoard(board);
    this.persistBoard(board, snapshot);
    this.emit('swarm:updated', snapshot);
  }

  public setCoordinatorWaitState(sessionId: string, state: CoordinatorWaitState): void {
    const board = this.getOrCreateBoard(sessionId);
    board.coordinatorWaitState = {
      waitingSinceSeq: state.waitingSinceSeq,
      mentionsOnly: state.mentionsOnly,
      ...(state.channels ? { channels: [...state.channels] } : {}),
    };
  }

  public getCoordinatorWaitState(sessionId: string): CoordinatorWaitState | undefined {
    const board = this.loadBoardIfExists(sessionId);
    if (!board?.coordinatorWaitState) return undefined;
    return {
      waitingSinceSeq: board.coordinatorWaitState.waitingSinceSeq,
      mentionsOnly: board.coordinatorWaitState.mentionsOnly,
      ...(board.coordinatorWaitState.channels
        ? { channels: [...board.coordinatorWaitState.channels] }
        : {}),
    };
  }

  public clearCoordinatorWaitState(sessionId: string): void {
    const board = this.loadBoardIfExists(sessionId);
    if (!board || !board.coordinatorWaitState) return;
    board.coordinatorWaitState = undefined;
  }

  public updateMemberWaitState(
    sessionId: string,
    subagentId: string,
    state: {
      waitingSinceSeq?: number;
      waitMentionsOnly?: boolean;
      waitReason?: string;
    },
  ): void {
    const board = this.loadBoardIfExists(sessionId);
    if (!board) return;
    const member = this.findMemberInternal(board, subagentId);
    if (!member) return;
    const now = Date.now();
    member.waitingSinceSeq = state.waitingSinceSeq;
    member.waitMentionsOnly = state.waitMentionsOnly;
    member.waitReason = state.waitReason;
    member.updatedAt = now;
    board.updatedAt = now;
    const snapshot = this.toPublicBoard(board);
    this.persistBoard(board, snapshot);
    this.emit('swarm:updated', snapshot);
  }

  public removeMember(
    sessionId: string,
    nameOrSubagentId: string,
  ): SwarmMemberInfo | undefined {
    const board = this.loadBoardIfExists(sessionId);
    if (!board) return undefined;
    const member = this.findMemberInternal(board, nameOrSubagentId);
    if (!member) return undefined;

    const removed = cloneMember(member);
    board.members.delete(member.name);
    board.subagentToMember.delete(member.subagentId);
    for (const ch of board.channels.values()) {
      ch.members = ch.members.filter((m) => m.toLowerCase() !== member.name.toLowerCase());
    }
    board.updatedAt = Date.now();
    const snapshot = this.toPublicBoard(board);
    this.persistBoard(board, snapshot);
    this.emit('swarm:updated', snapshot);
    return removed;
  }

  public resolveMember(
    sessionId: string,
    nameOrSubagentId: string,
  ): SwarmMemberInfo | undefined {
    const board = this.loadBoardIfExists(sessionId);
    if (!board) return undefined;
    const member = this.findMemberInternal(board, nameOrSubagentId);
    return member ? cloneMember(member) : undefined;
  }

  public resolveMembersByMention(sessionId: string, tag: string): SwarmMemberInfo[] {
    const board = this.loadBoardIfExists(sessionId);
    if (!board) return [];
    const trimmed = tag.trim();
    if (!trimmed) return [];

    const lower = trimmed.toLowerCase();
    const prefix = `${lower}-`;
    const matched: SwarmMemberInfo[] = [];
    const seenIds = new Set<string>();

    for (const m of board.members.values()) {
      const mLower = m.name.toLowerCase();
      if (
        mLower === lower ||
        m.subagentId === trimmed ||
        mLower.startsWith(prefix)
      ) {
        if (!seenIds.has(m.subagentId)) {
          seenIds.add(m.subagentId);
          matched.push(cloneMember(m));
        }
      }
    }

    return matched;
  }

  public listMembers(sessionId: string): SwarmMemberInfo[] {
    const board = this.loadBoardIfExists(sessionId);
    if (!board) return [];
    return Array.from(board.members.values()).map(cloneMember);
  }

  public postMessage(params: PostSwarmMessageParams): SwarmMessage {
    const board = this.getOrCreateBoard(params.sessionId);
    const now = Date.now();
    const channel = normalizeChannelName(params.channel);
    const existingChannel = board.channels.get(channel.toLowerCase());
    if (existingChannel?.archived) {
      throw new Error(`Channel #${existingChannel.name} is archived and cannot accept new messages.`);
    }
    this.ensureChannelInternal(board, channel, params.sender);

    const mentions = extractMentions(params.content);
    const kind = classifySwarmMessageKind(params.content, params.kind);
    const screenshots = extractScreenshots(params.content);
    const seq = ++board.headSeq;

    const message: SwarmMessage = {
      id: `swarm_msg_${now}_${++this.msgCounter}`,
      seq,
      sessionId: params.sessionId,
      channel,
      sender: params.sender,
      senderSubagentId: params.senderSubagentId,
      content: params.content,
      kind,
      mentions,
      ...(screenshots ? { screenshots } : {}),
      timestamp: now,
    };

    board.messages.push(message);
    if (board.messages.length > MAX_SWARM_BOARD_MESSAGES) {
      board.messages.splice(0, board.messages.length - MAX_SWARM_BOARD_MESSAGES);
    }
    board.lastActivityAt = now;
    board.updatedAt = now;

    this.persistenceAdapter?.appendSwarmMessage(cloneMessage(message));
    const snapshot = this.toPublicBoard(board);
    this.persistBoard(board, snapshot);

    this.emit('swarm:message', cloneMessage(message));
    this.emit('swarm:updated', snapshot);
    return cloneMessage(message);
  }

  public getMessages(
    sessionId: string,
    options?: GetSwarmMessagesOptions,
  ): SwarmMessage[] {
    const board = this.loadBoardIfExists(sessionId);
    if (!board) return [];

    let msgs = board.messages;

    if (options?.seqs !== undefined) {
      const seqSet = new Set(options.seqs);
      msgs = msgs.filter((m) => seqSet.has(m.seq));
      if (options.channel && options.channel !== '*') {
        const chLower = normalizeChannelName(options.channel).toLowerCase();
        msgs = msgs.filter((m) => m.channel.toLowerCase() === chLower);
      }
      return msgs.map(cloneMessage);
    }

    if (options?.sinceSeq !== undefined) {
      msgs = msgs.filter((m) => m.seq > options.sinceSeq!);
    } else if (options?.sinceId) {
      const idx = msgs.findIndex((m) => m.id === options.sinceId);
      if (idx >= 0) {
        msgs = msgs.slice(idx + 1);
      }
    }

    if (options?.channel && options.channel !== '*') {
      const chLower = normalizeChannelName(options.channel).toLowerCase();
      msgs = msgs.filter((m) => m.channel.toLowerCase() === chLower);
    }

    if (options?.limit && options.limit > 0 && msgs.length > options.limit) {
      msgs = msgs.slice(-options.limit);
    }

    return msgs.map(cloneMessage);
  }

  public clearSession(sessionId?: string): void {
    if (sessionId) {
      this.boards.delete(sessionId);
      this.persistenceAdapter?.deleteSwarmBoard(sessionId);
    } else {
      if (this.persistenceAdapter) {
        for (const sid of this.boards.keys()) {
          this.persistenceAdapter.deleteSwarmBoard(sid);
        }
      }
      this.boards.clear();
    }
  }

  public dispose(): void {
    this.boards.clear();
    this.removeAllListeners();
  }
}
