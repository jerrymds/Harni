import React from 'react';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, within } from '@testing-library/react';
import type { ChatSession, SwarmBoardState, SwarmMessage } from '@harni/types';
import { OrchestratorInspector } from './OrchestratorInspector.js';
import { useAgentStore } from '../../store/useAgentStore.js';

function createRichSwarmBoard(): SwarmBoardState {
  const messages: SwarmMessage[] = Array.from({ length: 10 }, (_, idx) => {
    const seq = idx + 1;
    if (seq === 1) {
      return {
        id: 'm1',
        seq,
        sessionId: 'sess_swarm',
        channel: 'main',
        sender: 'coordinator',
        content: 'Initial Swarm brief for everyone',
        kind: 'brief',
        mentions: ['ui-worker', 'api-worker'],
        timestamp: 1000 + seq * 100,
      };
    }
    if (seq === 9) {
      return {
        id: 'm9',
        seq,
        sessionId: 'sess_swarm',
        channel: 'frontend',
        sender: 'ui-worker',
        content: '@coordinator UI screenshot attached for review',
        kind: 'done',
        mentions: ['coordinator'],
        screenshots: [
          {
            path: '/screenshots/ui-preview.png',
            caption: 'Swarm Board Preview Card',
          },
        ],
        timestamp: 1000 + seq * 100,
      };
    }
    if (seq === 10) {
      return {
        id: 'm10',
        seq,
        sessionId: 'sess_swarm',
        channel: 'legacy',
        sender: 'monitor',
        content: 'Stall warning on legacy channel',
        kind: 'stall',
        mentions: ['coordinator'],
        timestamp: 1000 + seq * 100,
      };
    }
    return {
      id: `m${seq}`,
      seq,
      sessionId: 'sess_swarm',
      channel: seq % 2 === 0 ? 'frontend' : 'main',
      sender: seq % 2 === 0 ? 'ui-worker' : 'api-worker',
      content: `Progress update #${seq}`,
      kind: seq === 4 ? 'quota' : seq === 5 ? 'user' : 'message',
      mentions: [],
      timestamp: 1000 + seq * 100,
    };
  });

  return {
    sessionId: 'sess_swarm',
    title: 'Swarm Wave 3 Upgrade',
    headSeq: 10,
    channels: [
      { name: 'main', topic: 'Coordination', createdBy: 'coordinator', createdAt: 100, members: ['coordinator', 'ui-worker'] },
      { name: 'frontend', topic: 'UI tasks', createdBy: 'coordinator', createdAt: 110, members: ['ui-worker'] },
      { name: 'legacy', topic: 'Old channel', createdBy: 'coordinator', createdAt: 120, archived: true, members: [] },
    ],
    members: [
      {
        name: 'ui-worker',
        subagentId: 'sub_ui',
        role: 'UI Developer',
        typeName: 'coder',
        model: 'gemini-2.5-flash',
        status: 'running',
        addedBy: 'coordinator',
        workspaceIsolation: 'share',
        worktreeBranch: 'harni/swarm-ui-worker',
        waitingSinceSeq: 7,
        createdAt: 100,
        updatedAt: 200,
      },
      {
        name: 'reader-worker',
        subagentId: 'sub_reader',
        role: 'Codebase Reader',
        typeName: 'researcher',
        model: 'claude-sonnet-4',
        status: 'idle',
        addedBy: 'coordinator',
        workspaceIsolation: 'inherit',
        createdAt: 100,
        updatedAt: 200,
      },
    ],
    messages,
    plan: {
      goal: {
        title: 'Wave 3 Swarm UI',
        line: 'Deliver interactive Swarm Board & /swarm slash command',
      },
      tasks: {
        T1: 'Upgrade store slices',
        T2: 'Render plan overview & channels',
        T3: 'Add Vitest coverage',
      },
      threads: [
        {
          id: 'th_ui',
          title: 'Frontend Thread',
          goal: 'Update ChatPanel & Inspector',
          tasks: ['T1', 'T2'],
        },
        {
          id: 'th_qa',
          title: 'Verification Thread',
          goal: 'Verify components & build',
          tasks: ['T3'],
        },
      ],
      updatedAt: 500,
    },
    updatedAt: 2000,
  };
}

describe('OrchestratorInspector - Wave 3 Swarm Board', () => {
  const sendSpy = vi.fn();
  const baseSessions: ChatSession[] = [
    {
      id: 'sess_swarm',
      title: 'Swarm Session',
      createdAt: 100,
      messageCount: 3,
      mode: 'code',
      status: 'thinking',
    },
  ];

  beforeEach(() => {
    sendSpy.mockReset();
    useAgentStore.setState({
      ws: { readyState: 1, send: sendSpy } as unknown as WebSocket,
      selectedProvider: 'antigravity',
      availableModels: {
        antigravity: [
          { id: 'gemini-2.5-flash', name: 'Gemini 2.5 Flash' },
          { id: 'gemini-2.5-pro', name: 'Gemini 2.5 Pro' },
          { id: 'claude-sonnet-4', name: 'Claude Sonnet 4' },
        ],
      },
      swarmAlerts: {
        sess_swarm: [
          {
            id: 'alert_q1',
            type: 'quota',
            sessionId: 'sess_swarm',
            memberName: 'ui-worker',
            model: 'gemini-2.5-flash',
            message: 'Quota running low on gemini-2.5-flash',
            timestamp: 1900,
          },
          {
            id: 'alert_s1',
            type: 'stall',
            sessionId: 'sess_swarm',
            idleMs: 45000,
            headSeq: 10,
            message: 'No board activity for 45s',
            timestamp: 1950,
          },
        ],
      },
      subagents: {},
      folders: [],
    });
  });

  function renderSwarmTab(board: SwarmBoardState = createRichSwarmBoard()) {
    render(
      <OrchestratorInspector
        sessions={baseSessions}
        selectedSessionId="sess_swarm"
        onClearFilter={vi.fn()}
        sessionChangedFiles={{}}
        swarmBoards={{ sess_swarm: board }}
        sessionSchedules={{}}
        wakeupLogs={{}}
        onOpenChangedFile={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: /Swarm 看板/ }));
  }

  it('renders board.plan overview with goal and grouped threads/tasks', () => {
    renderSwarmTab();

    const planCard = screen.getByTestId('swarm-plan-sess_swarm');
    expect(within(planCard).getByText('Wave 3 Swarm UI')).toBeInTheDocument();
    expect(
      within(planCard).getByText('Deliver interactive Swarm Board & /swarm slash command'),
    ).toBeInTheDocument();
    expect(within(planCard).getByText('Frontend Thread')).toBeInTheDocument();
    expect(within(planCard).getByText('Verification Thread')).toBeInTheDocument();
    expect(within(planCard).getByText('Upgrade store slices')).toBeInTheDocument();
    expect(within(planCard).getByText('Render plan overview & channels')).toBeInTheDocument();
    expect(within(planCard).getByText('Verify components & build')).toBeInTheDocument();
  });

  it('renders full message history without 8-message truncation, seq/kind/channel badges, and screenshots', () => {
    renderSwarmTab();

    const messagesContainer = screen.getByTestId('swarm-messages-sess_swarm');
    // Message #1 and Message #10 must both be visible (not truncated to last 8)
    expect(within(messagesContainer).getByText('Initial Swarm brief for everyone')).toBeInTheDocument();
    expect(within(messagesContainer).getByText('Progress update #2')).toBeInTheDocument();
    expect(within(messagesContainer).getByText('Stall warning on legacy channel')).toBeInTheDocument();

    // #seq badges & kind badges
    expect(within(messagesContainer).getByText('#1')).toBeInTheDocument();
    expect(within(messagesContainer).getByText('#10')).toBeInTheDocument();
    expect(within(messagesContainer).getByText('brief')).toBeInTheDocument();
    expect(within(messagesContainer).getByText('quota')).toBeInTheDocument();
    expect(within(messagesContainer).getByText('user')).toBeInTheDocument();
    expect(within(messagesContainer).getByText('done')).toBeInTheDocument();
    expect(within(messagesContainer).getByText('stall')).toBeInTheDocument();

    // Screenshot thumbnail and caption
    const shots = screen.getByTestId('swarm-screenshots-m9');
    const img = within(shots).getByRole('img', { name: 'Swarm Board Preview Card' });
    expect(img).toHaveAttribute('src', '/screenshots/ui-preview.png');
    expect(within(shots).getByText('Swarm Board Preview Card')).toBeInTheDocument();
  });

  it('filters messages by channel tab and marks archived channels visually', () => {
    renderSwarmTab();

    const legacyTab = screen.getByRole('tab', { name: /legacy/i });
    expect(legacyTab).toHaveAttribute('data-archived', 'true');
    expect(legacyTab).toHaveTextContent('archived');

    // Filter to #frontend
    fireEvent.click(screen.getByRole('tab', { name: /^frontend/i }));
    const messagesContainer = screen.getByTestId('swarm-messages-sess_swarm');
    expect(
      within(messagesContainer).getByText('@coordinator UI screenshot attached for review'),
    ).toBeInTheDocument();
    expect(
      within(messagesContainer).queryByText('Initial Swarm brief for everyone'),
    ).not.toBeInTheDocument();

    // Switch back to All
    fireEvent.click(screen.getByRole('tab', { name: /All/i }));
    expect(
      within(messagesContainer).getByText('Initial Swarm brief for everyone'),
    ).toBeInTheDocument();
  });

  it('posts user feedback to the selected channel via postSwarmMessage', () => {
    renderSwarmTab();

    // Select #frontend channel so composer defaults to frontend
    fireEvent.click(screen.getByRole('tab', { name: /^frontend/i }));

    const channelSelect = screen.getByLabelText('發送目標頻道 (sess_swarm)') as HTMLSelectElement;
    expect(channelSelect.value).toBe('frontend');

    const input = screen.getByLabelText('發送 Swarm 訊息 (sess_swarm)') as HTMLInputElement;
    fireEvent.change(input, { target: { value: '@ui-worker please polish padding' } });
    fireEvent.click(screen.getByLabelText('送出 Swarm 訊息 (sess_swarm)'));

    expect(sendSpy).toHaveBeenCalledWith(
      JSON.stringify({
        type: 'swarm:post',
        payload: {
          sessionId: 'sess_swarm',
          content: '@ui-worker please polish padding',
          channel: 'frontend',
        },
      }),
    );
    expect(input.value).toBe('');
  });

  it('displays member isolation/waiting badges, switches member model, and triggers worktree merge/discard', () => {
    renderSwarmTab();

    const uiMember = screen.getByTestId('swarm-member-ui-worker');
    expect(within(uiMember).getByText('@ui-worker')).toBeInTheDocument();
    expect(within(uiMember).getByText('share')).toBeInTheDocument();
    expect(within(uiMember).getByText('wait #7')).toBeInTheDocument();
    expect(within(uiMember).getByText('harni/swarm-ui-worker')).toBeInTheDocument();

    // Switch model via select
    const modelSelect = screen.getByTestId('swarm-member-model-select-ui-worker') as HTMLSelectElement;
    fireEvent.change(modelSelect, { target: { value: 'gemini-2.5-pro' } });
    expect(sendSpy).toHaveBeenCalledWith(
      JSON.stringify({
        type: 'swarm:model',
        payload: {
          sessionId: 'sess_swarm',
          name: 'ui-worker',
          model: 'gemini-2.5-pro',
        },
      }),
    );

    // Custom model entry
    fireEvent.change(modelSelect, { target: { value: '__custom__' } });
    const customInput = screen.getByLabelText('自訂 @ui-worker 模型');
    fireEvent.change(customInput, { target: { value: 'gpt-5-codex' } });
    fireEvent.click(within(uiMember).getByRole('button', { name: '套用' }));
    expect(sendSpy).toHaveBeenCalledWith(
      JSON.stringify({
        type: 'swarm:model',
        payload: {
          sessionId: 'sess_swarm',
          name: 'ui-worker',
          model: 'gpt-5-codex',
        },
      }),
    );

    // Merge & Discard for isolated worker
    fireEvent.click(screen.getByLabelText('合併 @ui-worker Worktree'));
    expect(sendSpy).toHaveBeenCalledWith(
      JSON.stringify({
        type: 'swarm:worktree',
        payload: {
          sessionId: 'sess_swarm',
          subagentId: 'sub_ui',
          action: 'merge',
        },
      }),
    );

    fireEvent.click(screen.getByLabelText('放棄 @ui-worker Worktree'));
    expect(sendSpy).toHaveBeenCalledWith(
      JSON.stringify({
        type: 'swarm:worktree',
        payload: {
          sessionId: 'sess_swarm',
          subagentId: 'sub_ui',
          action: 'discard',
        },
      }),
    );

    // Inherit worker should NOT show Merge / Discard buttons
    const readerMember = screen.getByTestId('swarm-member-reader-worker');
    expect(within(readerMember).getByText('inherit')).toBeInTheDocument();
    expect(within(readerMember).queryByText('Merge')).not.toBeInTheDocument();
    expect(within(readerMember).queryByText('Discard')).not.toBeInTheDocument();
  });

  it('renders and dismisses swarm quota and stall alerts', () => {
    renderSwarmTab();

    const alertsList = screen.getByTestId('swarm-alerts-list');
    expect(within(alertsList).getByText('Quota running low on gemini-2.5-flash')).toBeInTheDocument();
    expect(within(alertsList).getByText('No board activity for 45s')).toBeInTheDocument();
    expect(within(alertsList).getByText('idle 45s')).toBeInTheDocument();

    const dismissBtns = within(alertsList).getAllByLabelText('關閉 Swarm 警示');
    fireEvent.click(dismissBtns[0]);
    expect(useAgentStore.getState().swarmAlerts['sess_swarm']).toHaveLength(1);
  });
});
