import React from 'react';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { SettingsModal } from './SettingsModal.js';
import { useAgentStore } from '../../store/useAgentStore.js';

describe('SettingsModal - Notifications & settingsInitialTab', () => {
  const originalNotification = globalThis.Notification;
  const originalActions = {
    fetchWorkflowPlugins: useAgentStore.getState().fetchWorkflowPlugins,
    fetchCredentials: useAgentStore.getState().fetchCredentials,
    fetchAnthropicAuthStatus: useAgentStore.getState().fetchAnthropicAuthStatus,
    fetchOpenAIAuthStatus: useAgentStore.getState().fetchOpenAIAuthStatus,
    fetchModels: useAgentStore.getState().fetchModels,
    fetchSkills: useAgentStore.getState().fetchSkills,
    setSettingsOpen: useAgentStore.getState().setSettingsOpen,
    setNotificationsEnabled: useAgentStore.getState().setNotificationsEnabled,
    setNotificationSoundEnabled: useAgentStore.getState().setNotificationSoundEnabled,
    setNotifyOnlyWhenHidden: useAgentStore.getState().setNotifyOnlyWhenHidden,
  };

  beforeEach(() => {
    localStorage.clear();
    vi.restoreAllMocks();
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ ok: true }), { status: 200 }),
    );
    useAgentStore.setState({
      ...originalActions,
      fetchWorkflowPlugins: vi.fn().mockResolvedValue(undefined),
      fetchCredentials: vi.fn().mockResolvedValue(undefined),
      fetchAnthropicAuthStatus: vi.fn().mockResolvedValue(undefined),
      fetchOpenAIAuthStatus: vi.fn().mockResolvedValue(undefined),
      fetchModels: vi.fn().mockResolvedValue(undefined),
      fetchSkills: vi.fn().mockResolvedValue(undefined),
      isSettingsOpen: false,
      settingsInitialTab: null,
      notificationsEnabled: true,
      notificationSoundEnabled: true,
      notifyOnlyWhenHidden: true,
    });
  });

  afterEach(() => {
    Object.defineProperty(globalThis, 'Notification', {
      configurable: true,
      writable: true,
      value: originalNotification,
    });
    useAgentStore.setState({
      ...originalActions,
      isSettingsOpen: false,
      settingsInitialTab: null,
    });
    vi.restoreAllMocks();
  });

  it('opens directly on Memory tab when openSettingsTab("memory") is called', () => {
    useAgentStore.getState().openSettingsTab('memory');
    render(<SettingsModal />);

    expect(screen.getByRole('dialog')).toBeInTheDocument();
    const memoryTabBtn = screen.getByRole('button', { name: /記憶 \(Memory\)/ });
    expect(memoryTabBtn.className).toContain('border-b-2');
  });

  it('renders notification settings in Appearance tab, requests permission, tests notification, and saves toggles', async () => {
    const requestPermission = vi.fn().mockResolvedValue('granted');
    const createdNotifications: Array<{ title: string }> = [];
    class MockNotification {
      static permission: NotificationPermission = 'default';
      static requestPermission = requestPermission;
      onclick: (() => void) | null = null;
      close = vi.fn();
      constructor(public title: string) {
        createdNotifications.push({ title });
      }
    }
    Object.defineProperty(globalThis, 'Notification', {
      configurable: true,
      writable: true,
      value: MockNotification,
    });

    useAgentStore.setState({
      isSettingsOpen: true,
      settingsInitialTab: 'appearance',
      notificationsEnabled: false,
      notificationSoundEnabled: true,
      notifyOnlyWhenHidden: true,
    });

    render(<SettingsModal />);

    expect(screen.getByText('系統通知提醒 (Notifications)')).toBeInTheDocument();
    expect(screen.getByTestId('notification-permission-status')).toHaveTextContent('尚未授權');

    // Toggle notifications ON -> automatically calls requestNotificationPermission
    const enableSwitch = screen.getByRole('switch', { name: '啟用桌面通知' });
    fireEvent.click(enableSwitch);
    await waitFor(() => {
      expect(requestPermission).toHaveBeenCalledTimes(1);
    });
    expect(screen.getByTestId('notification-permission-status')).toHaveTextContent('已授權');

    // Update permission to granted for test notification dispatch
    MockNotification.permission = 'granted';
    fireEvent.click(screen.getByRole('button', { name: '測試通知' }));
    expect(createdNotifications).toHaveLength(1);
    expect(createdNotifications[0]!.title).toContain('測試桌面通知');

    // Toggle onlyWhenHidden and sound OFF, then save
    fireEvent.click(screen.getByRole('switch', { name: '僅在背景視窗時通知' }));
    fireEvent.click(screen.getByRole('switch', { name: '啟用提示音效' }));
    fireEvent.click(screen.getByRole('button', { name: '儲存設定' }));

    expect(useAgentStore.getState().notificationsEnabled).toBe(true);
    expect(useAgentStore.getState().notifyOnlyWhenHidden).toBe(false);
    expect(useAgentStore.getState().notificationSoundEnabled).toBe(false);
  });
});
