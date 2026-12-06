/**
 * Honeyrise — alarm scheduling.
 *
 * The alarm is modelled as an ABSOLUTE DEADLINE, persisted to storage and
 * mirrored into Android's AlarmManager as a backstop. The previous
 * implementation compared "minutes since midnight" against a 30-minute window
 * and a one-minute-wide hard deadline, so a single throttled tick past the
 * target minute meant the alarm never fired at all.
 *
 * Rules:
 *  - Once `deadlineAt` passes we fire, regardless of how many ticks were
 *    skipped (catch-up), up to CATCH_UP_LIMIT_MINUTES. Beyond that we report a
 *    missed alarm instead of waking the user hours late.
 *  - The native alarm is always scheduled for the hard deadline. Smart wake may
 *    fire EARLIER; it can never fire later.
 */

import { cancelNativeAlarm, getAlarmCapabilities, isNative, scheduleNativeAlarm } from './nativeBackgroundService.ts';
import type { AlarmCapabilities } from './nativeBackgroundService.ts';
import { DEFAULT_ALARM_STATE, getAlarmState, getSettings, saveAlarmState } from './storageService.ts';
import type { PersistedAlarmState, UserSettings } from './storageService.ts';
import type { SleepStageType } from '../utils/sensorMath.ts';
import { computeNextDeadline } from '../utils/sleepMath.ts';

export { computeNextDeadline };

export type AlarmPhase = 'disarmed' | 'armed' | 'ringing' | 'snoozed';
export type AlarmFireReason = 'deadline' | 'deadline-fallback' | 'smart-wake' | 'native' | 'test';
export type AlarmMissReason = 'stale' | 'no-permission';

export interface AlarmStatus {
  phase: AlarmPhase;
  /** Absolute epoch-ms of the next ring. 0 when disarmed. */
  deadlineAt: number;
  snoozesUsed: number;
  capabilities: AlarmCapabilities;
  nativeScheduled: boolean;
  lastFireReason: AlarmFireReason | 'none';
  /** Alarm that is armed next, and the one currently ringing (if any). */
  armedAlarmId: string;
  armedAlarmLabel: string;
  activeAlarmId: string;
  activeAlarmLabel: string;
  /** How many enabled alarms the schedule contains (primary + extras). */
  scheduledCount: number;
  /** Non-zero while "skip next alarm" is active. */
  skippedUntil: number;
}

const CATCH_UP_LIMIT_MINUTES = 90;
const NATIVE_GRACE_MS = 30_000;

function weekdayOf(date: Date): number {
  return date.getDay(); // 0 = Sunday
}

class AlarmService {
  private settings: UserSettings = getSettings();
  private state: PersistedAlarmState = getAlarmState();
  private capabilities: AlarmCapabilities = {
    canScheduleExactAlarms: false,
    ignoringBatteryOptimizations: false,
    notificationsEnabled: false,
    dndAccessGranted: false,
    alarmVolumePercent: 70,
    isRinging: false,
    pendingTriggerAtMillis: 0,
    lastFiredAtMillis: 0,
    platform: 'web',
  };

  private nativeScheduled = false;
  private settlingOverdue = false;
  /** Set by an early (smart) wake: the original time that must not ring again. */
  private skipUntil = 0;
  private lastFireReason: AlarmFireReason | 'none' = 'none';
  private tickTimerId: number | null = null;
  private ringingSince = 0;
  private activeAlarmId = '';
  private activeAlarmLabel = '';
  private lastStatusKey = '';

  private fireListeners = new Set<(reason: AlarmFireReason) => void>();
  private statusListeners = new Set<(status: AlarmStatus) => void>();
  private missListeners = new Set<(reason: AlarmMissReason) => void>();

  constructor() {
    this.refreshCapabilities().catch(() => undefined);
  }

  /* ------------------------------ wiring ------------------------------ */

  public configure(settings: UserSettings): void {
    this.settings = settings;
  }

  public onFire(listener: (reason: AlarmFireReason) => void): () => void {
    this.fireListeners.add(listener);
    return () => this.fireListeners.delete(listener);
  }

  public onStatus(listener: (status: AlarmStatus) => void): () => void {
    this.statusListeners.add(listener);
    listener(this.getStatus());
    return () => this.statusListeners.delete(listener);
  }

  public onMissed(listener: (reason: AlarmMissReason) => void): () => void {
    this.missListeners.add(listener);
    return () => this.missListeners.delete(listener);
  }

  public getStatus(): AlarmStatus {
    const phase: AlarmPhase =
      this.lastFireReason !== 'none' && this.ringingSince > 0
        ? 'ringing'
        : this.state.snoozedUntil > Date.now()
        ? 'snoozed'
        : this.state.armed
        ? 'armed'
        : 'disarmed';

    return {
      phase,
      deadlineAt:
        this.state.snoozedUntil > Date.now() ? this.state.snoozedUntil : this.state.deadlineAt,
      snoozesUsed: this.state.snoozesUsed,
      capabilities: this.capabilities,
      nativeScheduled: this.nativeScheduled,
      lastFireReason: this.lastFireReason,
      armedAlarmId: this.state.armedAlarmId ?? '',
      armedAlarmLabel: this.state.armedAlarmLabel ?? '',
      activeAlarmId: this.activeAlarmId,
      activeAlarmLabel: this.activeAlarmLabel,
      scheduledCount: this.enabledSchedules().length,
      skippedUntil: (this.state.skipBefore ?? 0) > Date.now() ? this.state.skipBefore : 0,
    };
  }

  /**
   * Every enabled alarm with its next occurrence. The native layer only ever
   * holds ONE alarm at a time — the earliest — which keeps the verified
   * single-slot backstop intact while supporting an arbitrary list.
   */
  private enabledSchedules(
    from: Date = new Date()
  ): Array<{ id: string; label: string; time24: string; at: number }> {
    const schedules: Array<{ id: string; label: string; time24: string; at: number }> = [];

    // The primary switch only governs the primary alarm; extra alarms have
    // their own on/off and must keep ringing when the primary is off.
    if (this.settings.alarmEnabled) {
      schedules.push({
        id: 'primary',
        label: 'Primary wake',
        time24: this.settings.wakeTime24,
        at: computeNextDeadline(from, this.settings.wakeTime24, this.settings.alarmWeekdays),
      });
    }

    for (const extra of this.settings.extraAlarms ?? []) {
      if (!extra.enabled) continue;
      schedules.push({
        id: extra.id,
        label: extra.label,
        time24: extra.time24,
        at: computeNextDeadline(from, extra.time24, extra.weekdays),
      });
    }

    // A pending nap is just another candidate, so re-arming (settings change,
    // app relaunch, "Start night") can no longer silently replace it.
    const oneOffAt = this.state.oneOffAt ?? 0;
    if (oneOffAt > Date.now()) {
      schedules.push({ id: 'nap', label: this.state.oneOffLabel || 'Nap', time24: '', at: oneOffAt });
    }

    return schedules.sort((a, b) => a.at - b.at);
  }

  /** Options sent with every native schedule call, including the repeat list. */
  private nativeOptions(label: string) {
    const mode = this.settings.alarmOutputMode;
    const recurring = [
      ...(this.settings.alarmEnabled
        ? [{ time24: this.settings.wakeTime24, weekdays: this.settings.alarmWeekdays, label: 'Primary wake' }]
        : []),
      ...(this.settings.extraAlarms ?? [])
        .filter((extra) => extra.enabled)
        .map((extra) => ({ time24: extra.time24, weekdays: extra.weekdays, label: extra.label })),
    ];
    return {
      label,
      profile: this.settings.selectedAlarmProfile,
      silent: mode === 'haptic-silent',
      vibrate: mode === 'haptic-silent' ? true : mode === 'audio-only' ? false : this.settings.alarmVibrate,
      rampSeconds: this.settings.alarmRampSeconds,
      // The native ringing screen snoozes without the WebView, so it needs the rules.
      snoozeMinutes: this.settings.snoozeMinutes,
      maxSnoozes: this.settings.maxSnoozes,
      snoozesLeft: Math.max(0, this.settings.maxSnoozes - this.state.snoozesUsed),
      // Android schedules the next occurrence from this when an alarm fires,
      // so a repeat survives a dismissal that never reaches the WebView.
      schedule: JSON.stringify(recurring),
    };
  }

  public getSecondsUntilRing(): number | null {
    const status = this.getStatus();
    if (!status.deadlineAt || status.phase === 'disarmed' || status.phase === 'ringing') return null;
    return Math.max(0, Math.round((status.deadlineAt - Date.now()) / 1000));
  }

  private emitStatus(force = false): void {
    const status = this.getStatus();
    // The tick runs once per second, but the status only matters when something
    // actually changed; emitting every second re-rendered the whole app.
    const key = [
      status.phase,
      status.deadlineAt,
      status.snoozesUsed,
      status.nativeScheduled,
      status.armedAlarmId,
      status.activeAlarmId,
      status.capabilities.canScheduleExactAlarms,
      status.capabilities.ignoringBatteryOptimizations,
      status.capabilities.notificationsEnabled,
    ].join('|');

    if (!force && key === this.lastStatusKey) return;
    this.lastStatusKey = key;

    this.statusListeners.forEach((listener) => {
      try {
        listener(status);
      } catch {
        /* ignore */
      }
    });
  }

  /* --------------------------- capabilities --------------------------- */

  public async refreshCapabilities(): Promise<AlarmCapabilities> {
    this.capabilities = await getAlarmCapabilities();
    this.emitStatus();
    return this.capabilities;
  }

  /* ----------------------------- lifecycle ---------------------------- */

  /**
   * Arms the next alarm and registers the OS-level backstop.
   * `notBefore` skips occurrences up to that time (used after an early wake).
   */
  public async arm(reason: 'manual' | 'resume' = 'manual', notBefore = 0): Promise<AlarmStatus> {
    this.settings = getSettings();
    // Never re-arm underneath a ringing alarm: that wiped the ringing state and
    // let a second alarm start on top of it.
    if (this.ringingSince > 0) return this.getStatus();

    const skipBefore = (this.state.skipBefore ?? 0) > Date.now() ? this.state.skipBefore : 0;
    const next = this.enabledSchedules(new Date(Math.max(Date.now(), notBefore, skipBefore)))[0] ?? null;
    this.skipUntil = 0;
    if (!next) {
      return this.disarm();
    }

    this.state = {
      armed: true,
      deadlineAt: next.at,
      armedAt: Date.now(),
      firedAt: 0,
      snoozesUsed: 0,
      snoozedUntil: 0,
      lastResult: 'none',
      armedAlarmId: next.id,
      armedAlarmLabel: next.label,
      oneOffAt: this.state.oneOffAt ?? 0,
      oneOffLabel: this.state.oneOffLabel ?? '',
      skipBefore,
    };
    this.lastFireReason = 'none';
    this.activeAlarmId = '';
    this.activeAlarmLabel = '';
    saveAlarmState(this.state);

    const result = await scheduleNativeAlarm(
      next.at,
      this.nativeOptions(next.time24 ? `${next.label} · ${next.time24}` : next.label)
    );
    this.nativeScheduled = result.scheduled;

    this.startTicking();
    this.emitStatus();
    if (reason === 'resume') {
      await this.refreshCapabilities();
    }
    return this.getStatus();
  }

  /**
   * One-off alarm for naps and "wake me in N minutes". It joins the schedule
   * rather than replacing it: an earlier regular alarm still rings first.
   */
  public async armOneOff(delayMinutes: number, label?: string): Promise<AlarmStatus> {
    this.state = {
      ...this.state,
      oneOffAt: Date.now() + Math.max(1, delayMinutes) * 60_000,
      oneOffLabel: label ?? 'Nap',
    };
    saveAlarmState(this.state);
    return this.arm();
  }

  /** Passes over the alarm that is armed right now, once. Repeat days are untouched. */
  public async skipNext(): Promise<AlarmStatus> {
    if (!this.state.armed || this.ringingSince > 0) return this.getStatus();
    this.state =
      this.state.armedAlarmId === 'nap'
        ? { ...this.state, oneOffAt: 0, oneOffLabel: '' }
        : { ...this.state, skipBefore: this.state.deadlineAt };
    saveAlarmState(this.state);
    return this.arm();
  }

  public async clearSkip(): Promise<AlarmStatus> {
    this.state = { ...this.state, skipBefore: 0 };
    saveAlarmState(this.state);
    return this.arm();
  }

  /** A snooze taken on the native ringing screen; mirror it here. True when adopted. */
  private adoptNativeSnooze(caps: AlarmCapabilities): boolean {
    const until = caps.snoozedUntilMillis ?? 0;
    if (until <= Date.now() || this.state.snoozedUntil === until) return false;
    this.ringingSince = 0;
    this.lastFireReason = 'none';
    this.state = {
      ...this.state,
      armed: true,
      firedAt: 0,
      snoozedUntil: until,
      snoozesUsed: this.state.snoozesUsed + 1,
    };
    saveAlarmState(this.state);
    this.nativeScheduled = true;
    this.startTicking();
    this.emitStatus();
    return true;
  }

  /** Polled while the app shows a native alarm as ringing. */
  public async syncNativeSnooze(): Promise<boolean> {
    if (!isNative || this.ringingSince === 0) return false;
    return this.adoptNativeSnooze(await getAlarmCapabilities());
  }

  public disarm(): AlarmStatus {
    this.state = { ...DEFAULT_ALARM_STATE };
    saveAlarmState(this.state);
    this.lastFireReason = 'none';
    this.ringingSince = 0;
    this.nativeScheduled = false;
    void cancelNativeAlarm();
    this.stopTicking();
    this.emitStatus();
    return this.getStatus();
  }

  /**
   * Called by the wake gate when the user completes the check-in.
   * Re-arms for the next scheduled day.
   */
  public async dismiss(): Promise<AlarmStatus> {
    // After an early (smart) wake the original time is still ahead of us.
    // Skip it, otherwise the same morning's alarm rings a second time.
    const hardDeadline = this.skipUntil;
    this.ringingSince = 0;
    this.lastFireReason = 'none';
    this.state = {
      ...this.state,
      armed: true,
      firedAt: 0,
      snoozesUsed: 0,
      snoozedUntil: 0,
      lastResult: 'dismissed',
    };
    saveAlarmState(this.state);

    // Re-arm explicitly so the next occurrence is registered natively.
    return this.arm('manual', hardDeadline);
  }

  /** Snoozes if the user has snoozes left. Returns false when exhausted. */
  public async snooze(): Promise<boolean> {
    if (this.state.snoozesUsed >= this.settings.maxSnoozes) return false;

    let snoozedUntil = Date.now() + this.settings.snoozeMinutes * 60_000;
    // Snoozing an early wake must not push the ring past the real wake time.
    if (this.state.deadlineAt > Date.now()) snoozedUntil = Math.min(snoozedUntil, this.state.deadlineAt);
    this.state = {
      ...this.state,
      armed: true,
      snoozedUntil,
      snoozesUsed: this.state.snoozesUsed + 1,
      firedAt: 0,
    };
    saveAlarmState(this.state);
    this.ringingSince = 0;
    this.lastFireReason = 'none';
    this.activeAlarmId = '';
    this.activeAlarmLabel = '';

    const result = await scheduleNativeAlarm(
      snoozedUntil,
      { ...this.nativeOptions(`${this.state.armedAlarmLabel || 'Alarm'} · snooze ${this.state.snoozesUsed}`), snooze: true }
    );
    this.nativeScheduled = result.scheduled;
    this.startTicking();
    this.emitStatus();
    return true;
  }

  /* ------------------------------ firing ------------------------------ */

  /** Fires from a native event or a pending-launch handshake. */
  public fireFromNative(at: number): void {
    if (this.ringingSince > 0) {
      // The in-app alarm (e.g. an early smart wake) was already ringing when
      // Android's alarm arrived. Hand over so only one of them makes sound.
      if (this.lastFireReason !== 'native') {
        this.lastFireReason = 'native';
        this.notifyFire('native');
      }
      return;
    }
    this.fire('native', at);
  }

  private notifyFire(reason: AlarmFireReason): void {
    this.fireListeners.forEach((listener) => {
      try {
        listener(reason);
      } catch {
        /* a broken listener must not stop the alarm */
      }
    });
  }

  private fire(reason: AlarmFireReason, at: number = Date.now()): void {
    if (this.ringingSince > 0) return;
    this.ringingSince = at;
    this.lastFireReason = reason;
    if (reason === 'smart-wake') this.skipUntil = this.state.deadlineAt;
    this.activeAlarmId = this.state.armedAlarmId || 'primary';
    this.activeAlarmLabel = this.state.armedAlarmLabel || 'Alarm';
    this.state = {
      ...this.state,
      firedAt: at,
      lastResult: 'fired',
      // A nap is a one-off: once it rings it is spent.
      ...(this.state.armedAlarmId === 'nap' ? { oneOffAt: 0, oneOffLabel: '' } : {}),
    };
    saveAlarmState(this.state);
    this.emitStatus();
    this.notifyFire(reason);
  }

  /** Smart-wake: fire early only inside the configured window, and only for the primary alarm. */
  public requestSmartWake(stage: SleepStageType): boolean {
    if (!this.settings.alarmEnabled) return false;
    if (!this.state.armed || this.ringingSince > 0) return false;
    if (stage !== 'Light Sleep' && stage !== 'Awake') return false;
    // The cycle model and wake window belong to the primary wake time. An extra
    // alarm (weekend, backup) must ring at its own time, not early.
    if ((this.state.armedAlarmId || 'primary') !== 'primary') return false;

    const deadline = this.state.snoozedUntil || this.state.deadlineAt;
    if (!deadline) return false;

    const windowMs = this.settings.smartWakeWindowMinutes * 60_000;
    const now = Date.now();
    if (now < deadline - windowMs || now > deadline) return false;

    this.fire('smart-wake');
    return true;
  }

  /* ------------------------------ ticking ----------------------------- */

  private startTicking(): void {
    if (this.tickTimerId !== null) return;
    this.tickTimerId = window.setInterval(() => this.tick(), 1000);
  }

  private stopTicking(): void {
    if (this.tickTimerId !== null) {
      window.clearInterval(this.tickTimerId);
      this.tickTimerId = null;
    }
  }

  /** Public so the app can force a re-evaluation on resume/visibility. */
  public tick(): void {
    if (!this.state.armed) {
      this.stopTicking();
      return;
    }
    if (this.ringingSince > 0) return;

    const deadline = this.state.snoozedUntil || this.state.deadlineAt;
    if (!deadline) return;

    const now = Date.now();
    if (now < deadline) {
      this.emitStatus();
      return;
    }

    const lateMs = now - deadline;

    if (isNative) {
      if (this.nativeScheduled && lateMs < NATIVE_GRACE_MS) {
        // Give the OS alarm a grace period to deliver its own event first.
        this.emitStatus();
        return;
      }
      if (!this.settlingOverdue) {
        this.settlingOverdue = true;
        void this.settleOverdueOnNative(deadline).finally(() => {
          this.settlingOverdue = false;
        });
      }
      return;
    }

    if (lateMs > CATCH_UP_LIMIT_MINUTES * 60_000) {
      // The tab was closed for hours. Waking the user now would be worse than
      // telling them the alarm was missed.
      this.missMissed('stale');
      return;
    }
    this.fire('deadline', deadline);
  }

  /**
   * The deadline passed on Android. Ask the OS what actually happened before
   * doing anything, so the in-app alarm never starts on top of the native one
   * and never re-rings an alarm the user already dismissed from the notification.
   */
  private async settleOverdueOnNative(deadline: number): Promise<void> {
    const caps = await getAlarmCapabilities();
    const current = this.state.snoozedUntil || this.state.deadlineAt;
    if (this.ringingSince > 0 || !this.state.armed || current !== deadline) return;
    if (this.adoptNativeSnooze(caps)) return;

    const delivered = (caps.lastFiredAtMillis ?? 0) >= deadline - 2000;
    if (caps.isRinging) {
      this.fire('native', deadline);
    } else if (delivered) {
      // Android rang it and it was already silenced; just move to the next one.
      await this.dismiss();
    } else if (Date.now() - deadline > CATCH_UP_LIMIT_MINUTES * 60_000) {
      this.missMissed('stale');
    } else {
      this.fire('deadline-fallback', deadline);
    }
  }

  private missMissed(reason: AlarmMissReason): void {
    this.state = { ...this.state, armed: true, deadlineAt: 0, snoozedUntil: 0, firedAt: 0 };
    saveAlarmState(this.state);
    this.ringingSince = 0;
    this.lastFireReason = 'none';
    this.nativeScheduled = false;
    this.stopTicking();
    this.missListeners.forEach((listener) => {
      try {
        listener(reason);
      } catch {
        /* ignore */
      }
    });
    // Re-arm for tomorrow.
    void this.arm('manual');
  }

  /** Remaining seconds of the currently ringing alarm before we escalate. */
  public getRingElapsedSeconds(): number {
    if (this.ringingSince <= 0) return 0;
    return Math.max(0, Math.round((Date.now() - this.ringingSince) / 1000));
  }

  /**
   * Called on cold start / resume. Picks up an alarm that the OS fired while the
   * WebView was dead, and re-syncs the schedule if the day rolled over.
   */
  public async syncOnResume(): Promise<void> {
    this.settings = getSettings();
    const caps = await this.refreshCapabilities();

    // A ringing alarm stays ringing. Resetting it here on every focus change is
    // what let a second alarm start over the first.
    if (this.ringingSince > 0) return;

    // Not persisted, so recover it after a restart from what Android holds.
    this.nativeScheduled = caps.pendingTriggerAtMillis > 0;

    if (this.state.armed && this.state.deadlineAt) {
      this.startTicking();
      this.tick();
    } else {
      await this.arm('resume');
    }
  }
}

export const alarmService = new AlarmService();
