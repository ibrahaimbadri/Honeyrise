/**
 * Typed wrapper around the Honeyrise native Android bridge.
 *
 * Every method degrades to a safe web implementation so the same React code
 * runs in the browser (dev) and in the Capacitor WebView (device).
 */

import { Capacitor, registerPlugin } from '@capacitor/core';
import type { PluginListenerHandle } from '@capacitor/core';

export interface TrackingPermissionResult {
  granted: boolean;
  microphone: string;
  notifications: string;
}

export interface AlarmCapabilities {
  canScheduleExactAlarms: boolean;
  ignoringBatteryOptimizations: boolean;
  notificationsEnabled: boolean;
  dndAccessGranted: boolean;
  alarmVolumePercent: number;
  isRinging: boolean;
  pendingTriggerAtMillis: number;
  /** Due time of the alarm Android most recently delivered (0 = never). */
  lastFiredAtMillis?: number;
  /** Set while a snooze taken on the native ringing screen is pending (0 otherwise). */
  snoozedUntilMillis?: number;
  platform: string;
}

export interface ScheduledAlarmResult {
  scheduled: boolean;
  exact: boolean;
}

export interface SomnaNativeBridgePlugin {
  requestTrackingPermissions(options?: { microphone?: boolean }): Promise<TrackingPermissionResult>;
  startForegroundTracking(options?: {
    microphone?: boolean;
    motion?: boolean;
  }): Promise<{ success: boolean; message: string }>;
  stopForegroundTracking(): Promise<{ success: boolean; message: string }>;

  scheduleAlarm(options: {
    triggerAtMillis: number;
    label?: string;
    vibrate: boolean;
    /** Which rendered alert tone the native service should play. */
    profile?: string;
    /** Vibrate-only alarm: the native service plays no sound. */
    silent?: boolean;
    rampSeconds?: number;
    /** JSON repeat schedule, so Android can register the next occurrence without the WebView. */
    schedule?: string;
    snoozeMinutes?: number;
    maxSnoozes?: number;
    snoozesLeft?: number;
    /** True when this schedule call is itself a snooze. */
    snooze?: boolean;
  }): Promise<ScheduledAlarmResult>;
  cancelAlarm(): Promise<{ cancelled: boolean }>;
  getAlarmCapabilities(): Promise<AlarmCapabilities>;
  openExactAlarmSettings(): Promise<void>;
  openBatteryOptimizationSettings(): Promise<void>;
  openNotificationSettings(): Promise<void>;
  openDndSettings(): Promise<void>;
  fireTestAlarm(options: { delaySeconds: number; profile?: string }): Promise<{ scheduled: boolean }>;
  dismissRingingAlarm(): Promise<{ dismissed: boolean }>;
  consumePendingAlarmLaunch(): Promise<{ pending: boolean; at: number }>;
  setKeepScreenOn(options: { on: boolean }): Promise<{ ok: boolean }>;
  setScreenBrightness(options: { value: number }): Promise<{ ok: boolean; value?: number }>;
  vibratePattern(options: {
    pattern: number[];
    amplitudes?: number[];
    repeat: boolean;
  }): Promise<{ ok: boolean }>;
  cancelVibration(): Promise<{ ok: boolean }>;
  notifyNow(options: { id: number; title: string; body: string }): Promise<{ ok: boolean }>;
  scheduleNotification(options: {
    id: number;
    title: string;
    body: string;
    triggerAtMillis: number;
    weekdays?: number[];
  }): Promise<{ ok: boolean }>;
  cancelNotification(options: { id: number }): Promise<{ ok: boolean }>;

  addListener(
    eventName: 'alarmRang' | 'alarmDismissed',
    listener: (payload: { at: number }) => void
  ): Promise<PluginListenerHandle>;
  addListener(eventName: 'motion', listener: (payload: { jerk: number }) => void): Promise<PluginListenerHandle>;
}

const SomnaNativeBridge: SomnaNativeBridgePlugin = (() => {
  if (typeof window === 'undefined') return null as unknown as SomnaNativeBridgePlugin;
  try {
    return registerPlugin<SomnaNativeBridgePlugin>('SomnaNativeBridge');
  } catch {
    return null as unknown as SomnaNativeBridgePlugin;
  }
})();

export const isNative =
  typeof window !== 'undefined' && (() => {
    try {
      return Capacitor.isNativePlatform();
    } catch {
      return false;
    }
  })();

const WEB_CAPABILITIES: AlarmCapabilities = {
  canScheduleExactAlarms: false,
  ignoringBatteryOptimizations: false,
  notificationsEnabled:
    typeof Notification !== 'undefined' ? Notification.permission === 'granted' : false,
  dndAccessGranted: false,
  alarmVolumePercent: 70,
  isRinging: false,
  pendingTriggerAtMillis: 0,
  platform: 'web',
};

/** `granted` reports the microphone. Pass `microphone: false` to ask for notifications only. */
export async function requestTrackingPermissions(microphone = true): Promise<TrackingPermissionResult> {
  if (!isNative) {
    return { granted: true, microphone: 'web', notifications: 'web' };
  }
  try {
    return await SomnaNativeBridge.requestTrackingPermissions({ microphone });
  } catch {
    return { granted: false, microphone: 'unknown', notifications: 'unknown' };
  }
}

export async function startForegroundTracking(
  options: { microphone: boolean; motion: boolean } = { microphone: true, motion: false }
): Promise<boolean> {
  if (!isNative) return true;
  try {
    const result = await SomnaNativeBridge.startForegroundTracking(options);
    return Boolean(result?.success);
  } catch {
    return false;
  }
}

export async function stopForegroundTracking(): Promise<boolean> {
  if (!isNative) return true;
  try {
    const result = await SomnaNativeBridge.stopForegroundTracking();
    return Boolean(result?.success);
  } catch {
    return false;
  }
}

/**
 * Registers the OS-level backstop alarm. This is what guarantees the wake-up
 * even if the WebView is frozen, throttled, or the process is killed.
 */
export async function scheduleNativeAlarm(
  triggerAtMillis: number,
  options: {
    label?: string;
    vibrate?: boolean;
    profile?: string;
    silent?: boolean;
    rampSeconds?: number;
    schedule?: string;
    snoozeMinutes?: number;
    maxSnoozes?: number;
    snoozesLeft?: number;
    /** True when this schedule call is itself a snooze. */
    snooze?: boolean;
  } = {}
): Promise<ScheduledAlarmResult> {
  if (!isNative) return { scheduled: false, exact: false };
  try {
    return await SomnaNativeBridge.scheduleAlarm({
      triggerAtMillis,
      ...options,
      vibrate: options.vibrate ?? true,
    });
  } catch {
    return { scheduled: false, exact: false };
  }
}

export async function cancelNativeAlarm(): Promise<boolean> {
  if (!isNative) return true;
  try {
    const result = await SomnaNativeBridge.cancelAlarm();
    return Boolean(result?.cancelled);
  } catch {
    return false;
  }
}

export async function getAlarmCapabilities(): Promise<AlarmCapabilities> {
  if (!isNative) return { ...WEB_CAPABILITIES };
  try {
    return await SomnaNativeBridge.getAlarmCapabilities();
  } catch {
    return { ...WEB_CAPABILITIES, platform: 'android' };
  }
}

export async function openExactAlarmSettings(): Promise<void> {
  if (!isNative) return;
  try {
    await SomnaNativeBridge.openExactAlarmSettings();
  } catch {
    /* user can still use the in-app guidance */
  }
}

export async function openBatteryOptimizationSettings(): Promise<void> {
  if (!isNative) return;
  try {
    await SomnaNativeBridge.openBatteryOptimizationSettings();
  } catch {
    /* ignore */
  }
}

export async function openNotificationSettings(): Promise<void> {
  if (!isNative) return;
  try {
    await SomnaNativeBridge.openNotificationSettings();
  } catch {
    /* ignore */
  }
}

export async function openDndSettings(): Promise<void> {
  if (!isNative) return;
  try {
    await SomnaNativeBridge.openDndSettings();
  } catch {
    /* ignore */
  }
}

export async function fireTestAlarm(delaySeconds = 10, profile?: string): Promise<boolean> {
  if (!isNative) return false;
  try {
    const result = await SomnaNativeBridge.fireTestAlarm({ delaySeconds, profile });
    return Boolean(result?.scheduled);
  } catch {
    return false;
  }
}

export async function dismissRingingAlarm(): Promise<void> {
  if (!isNative) return;
  try {
    await SomnaNativeBridge.dismissRingingAlarm();
  } catch {
    /* ignore */
  }
}

/** Returns and clears a native alarm launch that happened while JS was asleep. */
export async function consumePendingAlarmLaunch(): Promise<{ pending: boolean; at: number }> {
  if (!isNative) return { pending: false, at: 0 };
  try {
    return await SomnaNativeBridge.consumePendingAlarmLaunch();
  } catch {
    return { pending: false, at: 0 };
  }
}

export async function setKeepScreenOn(on: boolean): Promise<void> {
  if (!isNative) {
    try {
      if (on && 'wakeLock' in navigator) {
        await navigator.wakeLock.request('screen');
      }
    } catch {
      /* ignore */
    }
    return;
  }
  try {
    await SomnaNativeBridge.setKeepScreenOn({ on });
  } catch {
    /* ignore */
  }
}

/**
 * Overrides this window's brightness. `value` is 0..1, or -1 to restore the
 * user's own setting. Native only — a WebView cannot change screen brightness.
 */
export async function setScreenBrightness(value: number): Promise<boolean> {
  if (!isNative) return false;
  try {
    const result = await SomnaNativeBridge.setScreenBrightness({ value });
    return Boolean(result?.ok);
  } catch {
    return false;
  }
}

export async function vibratePattern(
  pattern: number[],
  options: { amplitudes?: number[]; repeat?: boolean } = {}
): Promise<boolean> {
  if (!isNative) {
    try {
      if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
        return navigator.vibrate(pattern);
      }
    } catch {
      /* ignore */
    }
    return false;
  }
  try {
    const result = await SomnaNativeBridge.vibratePattern({
      pattern,
      amplitudes: options.amplitudes,
      repeat: options.repeat ?? false,
    });
    return Boolean(result?.ok);
  } catch {
    return false;
  }
}

export async function cancelVibration(): Promise<void> {
  if (!isNative) {
    try {
      navigator?.vibrate?.(0);
    } catch {
      /* ignore */
    }
    return;
  }
  try {
    await SomnaNativeBridge.cancelVibration();
  } catch {
    /* ignore */
  }
}

export async function notifyNow(id: number, title: string, body: string): Promise<boolean> {
  if (!isNative) {
    try {
      if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
        new Notification(title, { body });
        return true;
      }
    } catch {
      /* ignore */
    }
    return false;
  }
  try {
    const result = await SomnaNativeBridge.notifyNow({ id, title, body });
    return Boolean(result?.ok);
  } catch {
    return false;
  }
}

export async function scheduleNotification(
  id: number,
  title: string,
  body: string,
  triggerAtMillis: number,
  /** Days (0 = Sunday) the reminder may show on; empty = every day. It repeats daily by itself. */
  weekdays: number[] = []
): Promise<boolean> {
  if (!isNative) return false;
  try {
    const result = await SomnaNativeBridge.scheduleNotification({
      id,
      title,
      body,
      triggerAtMillis,
      weekdays,
    });
    return Boolean(result?.ok);
  } catch {
    return false;
  }
}

export async function cancelNotification(id: number): Promise<void> {
  if (!isNative) return;
  try {
    await SomnaNativeBridge.cancelNotification({ id });
  } catch {
    /* ignore */
  }
}

/**
 * Per-second accelerometer jerk (m/s^2) sampled by the Android tracking service.
 * The WebView's own `devicemotion` events stop when the screen turns off.
 */
export async function onNativeMotion(listener: (jerk: number) => void): Promise<() => void> {
  if (!isNative) return () => undefined;
  try {
    const handle = await SomnaNativeBridge.addListener('motion', (payload) => listener(payload?.jerk ?? 0));
    return () => handle.remove();
  } catch {
    return () => undefined;
  }
}

export async function onAlarmRang(listener: (at: number) => void): Promise<() => void> {
  if (!isNative) return () => undefined;
  try {
    const handle = await SomnaNativeBridge.addListener('alarmRang', (payload) =>
      listener(payload?.at ?? Date.now())
    );
    return () => handle.remove();
  } catch {
    return () => undefined;
  }
}
