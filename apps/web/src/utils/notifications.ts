export type NotificationKind = 'completed' | 'attention' | 'error';

export interface SendDesktopNotificationOptions {
  title: string;
  body: string;
  tag?: string;
  kind: NotificationKind;
  enabled: boolean;
  soundEnabled: boolean;
  onlyWhenHidden: boolean;
  onClick?: () => void;
}

interface WindowWithWebkitAudioContext {
  AudioContext?: typeof AudioContext;
  webkitAudioContext?: typeof AudioContext;
}

export function isNotificationSupported(): boolean {
  return typeof window !== 'undefined' && typeof Notification !== 'undefined';
}

export function getNotificationPermission(): NotificationPermission | 'unsupported' {
  if (!isNotificationSupported()) return 'unsupported';
  return Notification.permission;
}

export async function requestNotificationPermission(): Promise<NotificationPermission | 'unsupported'> {
  if (!isNotificationSupported()) return 'unsupported';
  if (Notification.permission !== 'default') {
    return Notification.permission;
  }
  try {
    return await Notification.requestPermission();
  } catch {
    return Notification.permission;
  }
}

function getAudioContextConstructor(): typeof AudioContext | undefined {
  if (typeof window === 'undefined') return undefined;
  const win = window as unknown as WindowWithWebkitAudioContext;
  return win.AudioContext ?? win.webkitAudioContext;
}

function tryPlayNotificationChime(kind: NotificationKind): boolean {
  try {
    const AudioCtx = getAudioContextConstructor();
    if (!AudioCtx) return false;

    const ctx = new AudioCtx();
    const now = ctx.currentTime;
    const notes: Array<{ freq: number; offset: number; duration: number }> =
      kind === 'completed'
        ? [
            { freq: 523.25, offset: 0, duration: 0.14 },
            { freq: 659.25, offset: 0.11, duration: 0.2 },
          ]
        : kind === 'attention'
          ? [
              { freq: 587.33, offset: 0, duration: 0.14 },
              { freq: 783.99, offset: 0.12, duration: 0.22 },
            ]
          : [
              { freq: 440, offset: 0, duration: 0.16 },
              { freq: 349.23, offset: 0.14, duration: 0.22 },
            ];

    for (const note of notes) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(note.freq, now + note.offset);
      gain.gain.setValueAtTime(0.08, now + note.offset);
      gain.gain.exponentialRampToValueAtTime(0.001, now + note.offset + note.duration);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + note.offset);
      osc.stop(now + note.offset + note.duration);
    }

    if (typeof ctx.close === 'function') {
      setTimeout(() => {
        void ctx.close().catch(() => {});
      }, 600);
    }
    return true;
  } catch {
    return false;
  }
}

export function playNotificationChime(kind: NotificationKind): void {
  tryPlayNotificationChime(kind);
}

export function sendDesktopNotification(options: SendDesktopNotificationOptions): boolean {
  if (!options.enabled) {
    return false;
  }

  if (
    options.onlyWhenHidden &&
    typeof document !== 'undefined' &&
    !document.hidden &&
    typeof document.hasFocus === 'function' &&
    document.hasFocus()
  ) {
    return false;
  }

  let dispatched = false;

  if (options.soundEnabled) {
    if (tryPlayNotificationChime(options.kind)) {
      dispatched = true;
    }
  }

  if (isNotificationSupported() && Notification.permission === 'granted') {
    try {
      const notification = new Notification(options.title, {
        body: options.body,
        tag: options.tag,
      });
      notification.onclick = () => {
        try {
          if (typeof window !== 'undefined' && typeof window.focus === 'function') {
            window.focus();
          }
          options.onClick?.();
          notification.close();
        } catch {
          // Ignore focus/close errors
        }
      };
      dispatched = true;
    } catch {
      // Ignore Notification errors
    }
  }

  return dispatched;
}
