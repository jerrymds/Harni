import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  isNotificationSupported,
  getNotificationPermission,
  requestNotificationPermission,
  playNotificationChime,
  sendDesktopNotification,
} from './notifications.js';

describe('notifications utility', () => {
  const originalNotification = globalThis.Notification;
  const originalAudioContext = window.AudioContext;
  const originalHasFocus = document.hasFocus;
  const originalHiddenDescriptor = Object.getOwnPropertyDescriptor(document, 'hidden');

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    Object.defineProperty(globalThis, 'Notification', {
      configurable: true,
      writable: true,
      value: originalNotification,
    });
    Object.defineProperty(window, 'AudioContext', {
      configurable: true,
      writable: true,
      value: originalAudioContext,
    });
    document.hasFocus = originalHasFocus;
    if (originalHiddenDescriptor) {
      Object.defineProperty(document, 'hidden', originalHiddenDescriptor);
    }
  });

  it('detects support, permission, and requests permission when default', async () => {
    const requestPermission = vi.fn().mockResolvedValue('granted');
    class MockNotification {
      static permission: NotificationPermission = 'default';
      static requestPermission = requestPermission;
      onclick: ((this: Notification, ev: Event) => unknown) | null = null;
      close = vi.fn();
      constructor(public title: string, public options?: NotificationOptions) {}
    }

    Object.defineProperty(globalThis, 'Notification', {
      configurable: true,
      writable: true,
      value: MockNotification,
    });

    expect(isNotificationSupported()).toBe(true);
    expect(getNotificationPermission()).toBe('default');
    const perm = await requestNotificationPermission();
    expect(perm).toBe('granted');
    expect(requestPermission).toHaveBeenCalledTimes(1);
  });

  it('returns false when disabled or when onlyWhenHidden=true and window is visible & focused', () => {
    Object.defineProperty(document, 'hidden', { configurable: true, value: false });
    document.hasFocus = vi.fn().mockReturnValue(true);

    expect(
      sendDesktopNotification({
        title: 'Test',
        body: 'Body',
        kind: 'completed',
        enabled: false,
        soundEnabled: true,
        onlyWhenHidden: false,
      }),
    ).toBe(false);

    expect(
      sendDesktopNotification({
        title: 'Test',
        body: 'Body',
        kind: 'completed',
        enabled: true,
        soundEnabled: true,
        onlyWhenHidden: true,
      }),
    ).toBe(false);
  });

  it('dispatches Notification, plays AudioContext chime, and runs onClick + window.focus + close', () => {
    const instances: MockNotification[] = [];
    class MockNotification {
      static permission: NotificationPermission = 'granted';
      static requestPermission = vi.fn().mockResolvedValue('granted');
      onclick: (() => void) | null = null;
      close = vi.fn();
      constructor(public title: string, public options?: NotificationOptions) {
        instances.push(this);
      }
    }
    Object.defineProperty(globalThis, 'Notification', {
      configurable: true,
      writable: true,
      value: MockNotification,
    });

    const startSpy = vi.fn();
    const stopSpy = vi.fn();
    class MockAudioContext {
      currentTime = 0;
      destination = {};
      createOscillator() {
        return {
          type: 'sine',
          frequency: { setValueAtTime: vi.fn() },
          connect: vi.fn(),
          start: startSpy,
          stop: stopSpy,
        };
      }
      createGain() {
        return {
          gain: {
            setValueAtTime: vi.fn(),
            exponentialRampToValueAtTime: vi.fn(),
          },
          connect: vi.fn(),
        };
      }
      close = vi.fn().mockResolvedValue(undefined);
    }
    Object.defineProperty(window, 'AudioContext', {
      configurable: true,
      writable: true,
      value: MockAudioContext,
    });

    const focusSpy = vi.spyOn(window, 'focus').mockImplementation(() => {});
    const onClick = vi.fn();

    Object.defineProperty(document, 'hidden', { configurable: true, value: true });

    const sent = sendDesktopNotification({
      title: 'Harni Done',
      body: 'Task finished',
      tag: 'task-1',
      kind: 'completed',
      enabled: true,
      soundEnabled: true,
      onlyWhenHidden: true,
      onClick,
    });

    expect(sent).toBe(true);
    expect(startSpy).toHaveBeenCalled();
    expect(instances).toHaveLength(1);
    expect(instances[0]!.title).toBe('Harni Done');
    expect(instances[0]!.options).toEqual({ body: 'Task finished', tag: 'task-1' });

    instances[0]!.onclick?.();
    expect(focusSpy).toHaveBeenCalledTimes(1);
    expect(onClick).toHaveBeenCalledTimes(1);
    expect(instances[0]!.close).toHaveBeenCalledTimes(1);

    expect(() => playNotificationChime('error')).not.toThrow();
  });
});
