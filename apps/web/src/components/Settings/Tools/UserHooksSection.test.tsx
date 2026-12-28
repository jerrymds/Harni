import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createDefaultUserHooksConfig } from '@harni/types';
import { setCurrentLocale } from '../../../i18n/index.js';
import { useAgentStore } from '../../../store/useAgentStore.js';
import { UserHooksSection } from './UserHooksSection.js';

describe('UserHooksSection', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    setCurrentLocale('en');
    useAgentStore.setState({ locale: 'en', workspaceInfo: null });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('loads status, adds template rule, tests hook, toggles workspace trust, and saves config', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.includes('/api/hooks/status')) {
        return new Response(
          JSON.stringify({
            pluginEnabled: true,
            config: createDefaultUserHooksConfig(),
            workspaceHooks: {
              detectedFiles: ['.harni/hooks.json'],
              loadedCount: 1,
              rules: [],
              errors: [],
            },
            recentExecutions: [],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.includes('/api/hooks/test') && init?.method === 'POST') {
        return new Response(
          JSON.stringify({
            success: true,
            execution: {
              id: 'exec_1',
              hookId: 'tpl_1',
              hookName: 'Block Dangerous Shell Commands',
              event: 'PreToolUse',
              source: 'global',
              outcome: 'allowed',
              exitCode: 0,
              durationMs: 12,
              timestamp: Date.now(),
            },
            parsed: {
              decision: 'allow',
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.includes('/api/hooks/config') && init?.method === 'POST') {
        const body = JSON.parse(String(init.body));
        return new Response(
          JSON.stringify({
            success: true,
            pluginEnabled: true,
            config: body,
            workspaceHooks: {
              detectedFiles: ['.harni/hooks.json'],
              loadedCount: 1,
              rules: [],
              errors: [],
            },
            recentExecutions: [],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(JSON.stringify({}), { status: 404 });
    });

    render(<UserHooksSection />);

    expect(await screen.findByTestId('user-hooks-count-badge')).toHaveTextContent('0/0 active');
    expect(
      screen.getByText(/Detected workspace hook files \(\.harni\/hooks\.json\): 1 rules/i),
    ).toBeInTheDocument();

    // Add a template rule
    fireEvent.click(screen.getByRole('button', { name: /\+ Block rm -rf/i }));
    expect(screen.getByTestId('user-hooks-count-badge')).toHaveTextContent('1/1 active');

    // Run Test button
    fireEvent.click(screen.getByRole('button', { name: /^Test$/i }));
    await waitFor(() => {
      expect(screen.getByText(/decision=allow/i)).toBeInTheDocument();
    });

    // Enable workspace hooks trust checkbox
    fireEvent.click(screen.getByLabelText(/Allow Workspace Hooks/i));

    // Save Hooks Settings
    fireEvent.click(screen.getByRole('button', { name: /Save Hooks Settings/i }));
    await waitFor(() => {
      expect(screen.getByText('Saved')).toBeInTheDocument();
    });

    const saveCall = fetchSpy.mock.calls.find(([url]) =>
      String(url).includes('/api/hooks/config'),
    );
    expect(saveCall).toBeDefined();
    const sent = JSON.parse(String(saveCall?.[1]?.body));
    expect(sent.allowWorkspaceHooks).toBe(true);
    expect(sent.hooks).toHaveLength(1);
    expect(sent.hooks[0].event).toBe('PreToolUse');
  });

  it('filters rules by event tab and supports JSON editor toggle', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          pluginEnabled: true,
          config: {
            ...createDefaultUserHooksConfig(),
            hooks: [
              {
                id: 'r_pre',
                name: 'Pre Rule',
                event: 'PreToolUse',
                matcher: 'run_command',
                command: 'echo pre',
                enabled: true,
                timeoutMs: 5000,
                failClosed: false,
                applyToSubagents: true,
                source: 'global',
              },
              {
                id: 'r_stop',
                name: 'Stop Rule',
                event: 'Stop',
                matcher: '*',
                command: 'echo stop',
                enabled: true,
                timeoutMs: 5000,
                failClosed: false,
                applyToSubagents: false,
                source: 'global',
              },
            ],
          },
          workspaceHooks: {
            detectedFiles: [],
            loadedCount: 0,
            rules: [],
            errors: [],
          },
          recentExecutions: [],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );

    render(<UserHooksSection />);

    expect(await screen.findByTestId('hook-rule-card-r_pre')).toBeInTheDocument();
    expect(screen.getByTestId('hook-rule-card-r_stop')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Stop (1)' }));
    expect(screen.queryByTestId('hook-rule-card-r_pre')).not.toBeInTheDocument();
    expect(screen.getByTestId('hook-rule-card-r_stop')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /^JSON$/i }));
    expect(screen.getByLabelText('Hooks JSON editor')).toBeInTheDocument();
  });

  it('forwards active workspaceInfo.rootPath to status, test, and config endpoints', async () => {
    const customRoot = 'D:/Work/OtherRepo';
    useAgentStore.setState({
      workspaceInfo: {
        rootPath: customRoot,
        totalFiles: 10,
        isGitRepo: true,
      },
    });

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.includes('/api/hooks/status')) {
        return new Response(
          JSON.stringify({
            pluginEnabled: true,
            config: createDefaultUserHooksConfig(),
            workspaceHooks: {
              detectedFiles: ['.harni/hooks.json'],
              loadedCount: 0,
              rules: [],
              errors: [],
            },
            recentExecutions: [],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.includes('/api/hooks/test') && init?.method === 'POST') {
        return new Response(
          JSON.stringify({
            success: true,
            execution: {
              id: 'exec_ws',
              hookId: 'tpl_ws',
              hookName: 'WS Hook',
              event: 'PreToolUse',
              source: 'global',
              outcome: 'allowed',
              exitCode: 0,
              durationMs: 5,
              timestamp: Date.now(),
            },
            parsed: { decision: 'allow' },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.includes('/api/hooks/config') && init?.method === 'POST') {
        const body = JSON.parse(String(init.body));
        return new Response(
          JSON.stringify({
            success: true,
            pluginEnabled: true,
            config: body,
            workspaceHooks: {
              detectedFiles: ['.harni/hooks.json'],
              loadedCount: 0,
              rules: [],
              errors: [],
            },
            recentExecutions: [],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(JSON.stringify({}), { status: 404 });
    });

    render(<UserHooksSection />);
    await screen.findByTestId('user-hooks-count-badge');

    const statusCall = fetchSpy.mock.calls.find(([url]) =>
      String(url).includes('/api/hooks/status'),
    );
    expect(String(statusCall?.[0])).toContain(
      `/api/hooks/status?workspaceRoot=${encodeURIComponent(customRoot)}`,
    );

    fireEvent.click(screen.getByRole('button', { name: /\+ Block rm -rf/i }));
    fireEvent.click(screen.getByRole('button', { name: /^Test$/i }));
    await waitFor(() => {
      expect(screen.getByText(/decision=allow/i)).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: /Save Hooks Settings/i }));
    await waitFor(() => {
      expect(screen.getByText('Saved')).toBeInTheDocument();
    });

    const testCall = fetchSpy.mock.calls.find(([url]) =>
      String(url).includes('/api/hooks/test'),
    );
    expect(JSON.parse(String(testCall?.[1]?.body)).workspaceRoot).toBe(customRoot);

    const saveCall = fetchSpy.mock.calls.find(([url]) =>
      String(url).includes('/api/hooks/config'),
    );
    expect(JSON.parse(String(saveCall?.[1]?.body)).workspaceRoot).toBe(customRoot);
  });
});
