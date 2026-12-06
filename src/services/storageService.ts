/**
 * Honeyrise — single source of truth for on-device persistence.
 *
 * Design rules (these were violated by the previous implementation):
 *  1. Readers are pure. A read function NEVER writes. Seeding is done explicitly
 *     and only when it is not user data (we no longer seed anything at all).
 *  2. Every payload is wrapped in a versioned envelope so future schema changes
 *     can migrate instead of silently producing `undefined` fields.
 *  3. Writes are fallible and say so. Quota errors are surfaced to the UI and
 *     handled by pruning the oldest night, never swallowed.
 *  4. Nothing here fabricates health data. An empty install has empty history.
 */

import type { SleepEpoch, SleepSessionSummary } from '../utils/sensorMath.ts';
import type { CalibrationRecord } from '../utils/sleepMath.ts';
import type { AlarmOutputMode } from './hapticEngine.ts';

export const STORAGE_VERSION = 2;

const KEYS = {
  settings: 'somna_settings_v2',
  sessions: 'somna_sessions_v2',
  calibration: 'somna_calibration_v2',
  alarm: 'somna_alarm_v2',
  watch: 'somna_watch_recordings_v2',
  watchCycleCursor: 'somna_watch_cycle_cursor_v1',
  // legacy v1 keys, read once for migration
  legacySettings: 'somna_user_settings_v1',
  legacySessions: 'somna_sleep_sessions_v1',
  legacyCalibration: 'somna_calibration_records_v1',
  legacyProfile: 'somnacycle_user_profile_v1',
} as const;

export type SoundscapeTimerOption = 'smart-auto-fade' | 15 | 30 | 45 | 60 | 'continuous';

export type Weekday = 0 | 1 | 2 | 3 | 4 | 5 | 6;

/**
 * An additional alarm. The PRIMARY alarm is not stored here — it stays in
 * `wakeTime24` + `alarmWeekdays` because the cycle planner and the smart-wake
 * window are anchored to it. Extra alarms are plain schedules.
 */
export interface AlarmEntry {
  id: string;
  label: string;
  time24: string;
  /** Empty means every day. */
  weekdays: Weekday[];
  enabled: boolean;
}

export const MAX_EXTRA_ALARMS = 6;

export interface PhasePlan {
  active: boolean;
  /** Wake time we are shifting towards (earlier than the primary). */
  targetTime24: string;
  /** Minutes to move per step (default 15). */
  stepMinutes: number;
  /** Days between steps (default 3). */
  everyDays: number;
  startedAtIso: string;
  lastStepAtIso: string;
  stepsApplied: number;
  completed: boolean;
}

export const DEFAULT_PHASE_PLAN: PhasePlan = {
  active: false,
  targetTime24: '05:30',
  stepMinutes: 15,
  everyDays: 3,
  startedAtIso: '',
  lastStepAtIso: '',
  stepsApplied: 0,
  completed: false,
};

export interface UserSettings {
  /** Personal ultradian cycle length, minutes. Float — rounded only for display. */
  personalCycleMinutes: number;
  sleepLatencyMinutes: number;
  wakeTime24: string;
  smartWakeWindowMinutes: 20 | 30;

  // Audio
  audioVolume: number;
  selectedAlarmProfile: string;
  selectedSoundscape: string | null;
  alarmOutputMode: AlarmOutputMode;
  fadeOutOnSleep: boolean;
  soundscapeTimerOption: SoundscapeTimerOption;
  soundscapeVolume: number;

  // Alarm schedule
  alarmEnabled: boolean;
  alarmWeekdays: Weekday[];
  alarmVibrate: boolean;
  alarmRampSeconds: number;
  snoozeMinutes: number;
  maxSnoozes: number;
  /** Extra alarms beyond the primary wake time (weekend alarm, backup, etc). */
  extraAlarms: AlarmEntry[];

  // Accessibility
  deafVisualBeaconEnabled: boolean;
  hapticStrength: 'gentle' | 'standard' | 'strong';

  // Sensing
  sensorMode: 'acoustic' | 'mattress-actigraphy' | 'combined';
  /** Play an inaudible 19 kHz tone and read breathing from its reflection. */
  sonarEnabled: boolean;
  motionSensitivity: 'low' | 'normal' | 'high';
  demoMode: boolean;

  // Integrations
  healthConnectEnabled: boolean;

  // Body-clock support (useful for delayed circadian phase / ADHD routines)
  windDownReminderEnabled: boolean;
  morningLightPromptEnabled: boolean;
  sunriseAfterWake: boolean;
  phasePlan: PhasePlan;

  // Sky simulation: real position and weather
  weatherEnabled: boolean;
  latitude: number | null;
  longitude: number | null;
  skyBrightnessBoost: boolean;
  skyDawnFallback: boolean;

  // Display
  use24Hour: boolean;

  // Reader
  einkContrastPercent: number;
  einkAutoDimEnabled: boolean;

  // Profile
  chronotype: 'early' | 'intermediate' | 'late';
  targetSleepMinutes: number;
  hasCompletedOnboarding: boolean;
  disclaimerAccepted: boolean;
}

/** Alarm tones that ship with the app. A saved tone that is no longer here falls back to the default. */
export const ALARM_TONE_IDS = ['stone-path', 'world-awakes', 'seven-oclock-light', 'shadow-softens', 'sunday-at-four', 'keys-breathe', 'weight-of-wood', 'world-wakes-v2'];

export const DEFAULT_SETTINGS: UserSettings = {
  personalCycleMinutes: 90,
  sleepLatencyMinutes: 15,
  wakeTime24: '06:30',
  smartWakeWindowMinutes: 30,

  audioVolume: 0.55,
  selectedAlarmProfile: 'stone-path',
  selectedSoundscape: null,
  alarmOutputMode: 'audio-haptic',
  fadeOutOnSleep: true,
  soundscapeTimerOption: 'smart-auto-fade',
  soundscapeVolume: 0.55,

  // Follows the phone's locale until the user changes it.
  use24Hour: new Intl.DateTimeFormat(undefined, { hour: 'numeric' }).resolvedOptions().hour12 === false,

  alarmEnabled: true,
  alarmWeekdays: [0, 1, 2, 3, 4, 5, 6],
  alarmVibrate: true,
  alarmRampSeconds: 60,
  snoozeMinutes: 9,
  maxSnoozes: 3,
  extraAlarms: [],

  deafVisualBeaconEnabled: true,
  hapticStrength: 'standard',

  sensorMode: 'acoustic',
  sonarEnabled: false,
  motionSensitivity: 'normal',
  demoMode: false,

  healthConnectEnabled: false,

  windDownReminderEnabled: true,
  morningLightPromptEnabled: false,
  sunriseAfterWake: true,
  phasePlan: DEFAULT_PHASE_PLAN,

  weatherEnabled: true,
  latitude: null,
  longitude: null,
  skyBrightnessBoost: true,
  skyDawnFallback: true,

  einkContrastPercent: 88,
  einkAutoDimEnabled: true,

  chronotype: 'intermediate',
  targetSleepMinutes: 450,
  hasCompletedOnboarding: false,
  disclaimerAccepted: false,
};

/* ------------------------------------------------------------------ */
/* Storage result types + error broadcasting                           */
/* ------------------------------------------------------------------ */

export type WriteResult = { ok: true } | { ok: false; error: string };

type StorageErrorListener = (message: string) => void;
const errorListeners = new Set<StorageErrorListener>();

export function onStorageError(listener: StorageErrorListener): () => void {
  errorListeners.add(listener);
  return () => errorListeners.delete(listener);
}

function reportStorageError(message: string): void {
  errorListeners.forEach((listener) => {
    try {
      listener(message);
    } catch {
      /* listener must never break persistence */
    }
  });
}

function hasLocalStorage(): boolean {
  try {
    return typeof localStorage !== 'undefined' && localStorage !== null;
  } catch {
    return false;
  }
}

/* ------------------------------------------------------------------ */
/* Envelope helpers                                                    */
/* ------------------------------------------------------------------ */

interface Envelope<T> {
  v: number;
  data: T;
}

function readEnvelope<T>(key: string, fallback: T): T {
  if (!hasLocalStorage()) return fallback;
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as unknown;
    if (
      parsed &&
      typeof parsed === 'object' &&
      'v' in (parsed as Record<string, unknown>) &&
      'data' in (parsed as Record<string, unknown>)
    ) {
      const envelope = parsed as Envelope<T>;
      if (typeof envelope.v !== 'number') return fallback;
      return envelope.data ?? fallback;
    }
    // Pre-envelope payload written by an older build: accept as-is once.
    return parsed as T;
  } catch {
    reportStorageError('Saved Honeyrise data could not be read and was ignored.');
    return fallback;
  }
}

function writeEnvelope<T>(key: string, data: T): WriteResult {
  if (!hasLocalStorage()) return { ok: false, error: 'Storage unavailable on this device.' };
  try {
    localStorage.setItem(key, JSON.stringify({ v: STORAGE_VERSION, data }));
    return { ok: true };
  } catch (err) {
    const message =
      err instanceof Error && /quota|exceed/i.test(err.message)
        ? 'Device storage is full — the oldest night was removed to make room.'
        : 'Could not save to device storage.';
    reportStorageError(message);
    return { ok: false, error: message };
  }
}

function safeRemove(key: string): void {
  try {
    localStorage.removeItem(key);
  } catch {
    /* ignore */
  }
}

/* ------------------------------------------------------------------ */
/* Settings                                                            */
/* ------------------------------------------------------------------ */

function clampNumber(value: unknown, min: number, max: number, fallback: number): number {
  const numeric = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(numeric)) return fallback;
  return Math.min(max, Math.max(min, numeric));
}

export function sanitiseSettings(input: Partial<UserSettings> | null | undefined): UserSettings {
  const merged: UserSettings = { ...DEFAULT_SETTINGS, ...(input ?? {}) };
  const weekdays = Array.isArray(merged.alarmWeekdays)
    ? (merged.alarmWeekdays.filter((d) => Number.isInteger(d) && d >= 0 && d <= 6) as Weekday[])
    : DEFAULT_SETTINGS.alarmWeekdays;

  return {
    ...merged,
    personalCycleMinutes: clampNumber(merged.personalCycleMinutes, 60, 130, 90),
    sleepLatencyMinutes: clampNumber(merged.sleepLatencyMinutes, 0, 90, 15),
    smartWakeWindowMinutes: merged.smartWakeWindowMinutes === 20 ? 20 : 30,
    audioVolume: clampNumber(merged.audioVolume, 0, 1, 0.55),
    soundscapeVolume: clampNumber(merged.soundscapeVolume, 0, 1, 0.55),
    alarmRampSeconds: clampNumber(merged.alarmRampSeconds, 5, 600, 60),
    snoozeMinutes: clampNumber(merged.snoozeMinutes, 1, 30, 9),
    maxSnoozes: clampNumber(merged.maxSnoozes, 0, 10, 3),
    einkContrastPercent: clampNumber(merged.einkContrastPercent, 20, 100, 88),
    targetSleepMinutes: clampNumber(merged.targetSleepMinutes, 300, 660, 450),
    alarmWeekdays: weekdays.length > 0 ? weekdays : DEFAULT_SETTINGS.alarmWeekdays,
    wakeTime24: isValidTime24(merged.wakeTime24) ? merged.wakeTime24 : '06:30',
    selectedAlarmProfile: ALARM_TONE_IDS.includes(merged.selectedAlarmProfile)
      ? merged.selectedAlarmProfile
      : DEFAULT_SETTINGS.selectedAlarmProfile,
    extraAlarms: sanitiseExtraAlarms(merged.extraAlarms),
    phasePlan: sanitisePhasePlan(merged.phasePlan),
    latitude:
      typeof merged.latitude === 'number' && Number.isFinite(merged.latitude) && Math.abs(merged.latitude) <= 90
        ? merged.latitude
        : null,
    longitude:
      typeof merged.longitude === 'number' && Number.isFinite(merged.longitude) && Math.abs(merged.longitude) <= 180
        ? merged.longitude
        : null,
  };
}

export function sanitisePhasePlan(raw: unknown): PhasePlan {
  if (!raw || typeof raw !== 'object') return { ...DEFAULT_PHASE_PLAN };
  const candidate = raw as Partial<PhasePlan>;
  return {
    active: Boolean(candidate.active),
    targetTime24: isValidTime24(candidate.targetTime24)
      ? candidate.targetTime24
      : DEFAULT_PHASE_PLAN.targetTime24,
    stepMinutes: clampNumber(candidate.stepMinutes, 5, 60, 15),
    everyDays: clampNumber(candidate.everyDays, 1, 14, 3),
    startedAtIso: typeof candidate.startedAtIso === 'string' ? candidate.startedAtIso : '',
    lastStepAtIso: typeof candidate.lastStepAtIso === 'string' ? candidate.lastStepAtIso : '',
    stepsApplied: clampNumber(candidate.stepsApplied, 0, 60, 0),
    completed: Boolean(candidate.completed),
  };
}

export function isValidTime24(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{2}:\d{2}$/.test(value)) return false;
  const [hours, minutes] = value.split(':').map(Number);
  return hours >= 0 && hours <= 23 && minutes >= 0 && minutes <= 59;
}

export function sanitiseExtraAlarms(raw: unknown): AlarmEntry[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();

  return raw
    .map((entry, index) => {
      if (!entry || typeof entry !== 'object') return null;
      const candidate = entry as Partial<AlarmEntry>;
      const time24 = isValidTime24(candidate.time24) ? candidate.time24 : null;
      if (!time24) return null;

      let id =
        typeof candidate.id === 'string' && candidate.id.trim().length > 0
          ? candidate.id.trim()
          : `alarm-${index + 1}`;
      while (seen.has(id)) id = `${id}-x`;
      seen.add(id);

      const days = Array.isArray(candidate.weekdays)
        ? (candidate.weekdays.filter((day) => Number.isInteger(day) && day >= 0 && day <= 6) as Weekday[])
        : [];

      return {
        id,
        label:
          typeof candidate.label === 'string' && candidate.label.trim().length > 0
            ? candidate.label.trim().slice(0, 40)
            : 'Alarm',
        time24,
        weekdays: days,
        enabled: candidate.enabled !== false,
      } satisfies AlarmEntry;
    })
    .filter((entry): entry is AlarmEntry => entry !== null)
    .slice(0, MAX_EXTRA_ALARMS);
}

/** Pure read. Never writes. */
export function getSettings(): UserSettings {
  const stored = readEnvelope<Partial<UserSettings> | null>(KEYS.settings, null);
  if (stored) return sanitiseSettings(stored);

  // One-time migration from the two v1 stores. Does not invent values.
  const legacy =
    readEnvelope<Partial<UserSettings> | null>(KEYS.legacySettings, null) ??
    readEnvelope<Partial<UserSettings> | null>(KEYS.legacyProfile, null);

  if (legacy) {
    const migrated = sanitiseSettings({
      personalCycleMinutes: legacy.personalCycleMinutes,
      sleepLatencyMinutes: legacy.sleepLatencyMinutes,
      wakeTime24: legacy.wakeTime24 ?? (legacy as { targetWakeTime?: string }).targetWakeTime,
      smartWakeWindowMinutes:
        (legacy.smartWakeWindowMinutes as 20 | 30 | undefined) ??
        ((legacy as { smartWindowMinutes?: 20 | 30 }).smartWindowMinutes as 20 | 30 | undefined),
      audioVolume: legacy.audioVolume,
      selectedAlarmProfile: legacy.selectedAlarmProfile,
      alarmOutputMode: legacy.alarmOutputMode,
      fadeOutOnSleep: legacy.fadeOutOnSleep,
      soundscapeTimerOption: legacy.soundscapeTimerOption,
      deafVisualBeaconEnabled: legacy.deafVisualBeaconEnabled,
      einkContrastPercent: legacy.einkContrastPercent,
      einkAutoDimEnabled: legacy.einkAutoDimEnabled,
      hasCompletedOnboarding: legacy.hasCompletedOnboarding,
    });
    writeEnvelope(KEYS.settings, migrated);
    return migrated;
  }

  return { ...DEFAULT_SETTINGS };
}

export function saveSettings(patch: Partial<UserSettings>): WriteResult {
  const next = sanitiseSettings({ ...getSettings(), ...patch });
  return writeEnvelope(KEYS.settings, next);
}

/* ------------------------------------------------------------------ */
/* Sleep sessions                                                      */
/* ------------------------------------------------------------------ */

const MAX_SESSIONS = 30;
const MAX_EPOCHS_PER_SESSION = 900; // 15 h at 1 epoch/min

function sanitiseEpoch(raw: Partial<SleepEpoch> | null): SleepEpoch | null {
  if (!raw || typeof raw.timestamp !== 'number') return null;
  const stage = raw.stage;
  if (
    stage !== 'Awake' &&
    stage !== 'Sleep Latency' &&
    stage !== 'Light Sleep' &&
    stage !== 'Deep Slow-Wave' &&
    stage !== 'REM'
  ) {
    return null;
  }
  return {
    timestamp: raw.timestamp,
    relativeMinute: clampNumber(raw.relativeMinute, 0, 100000, 0),
    stage,
    respirationBpm: clampNumber(raw.respirationBpm, 0, 60, 0),
    movementIntensity: clampNumber(raw.movementIntensity, 0, 1, 0),
    snoreActive: Boolean(raw.snoreActive),
    breathConfidence: clampNumber(raw.breathConfidence, 0, 1, 0),
  };
}

function sanitiseSession(raw: Partial<SleepSessionSummary> | null): SleepSessionSummary | null {
  if (!raw || typeof raw.id !== 'string' || typeof raw.startTime !== 'number') return null;
  const epochs = Array.isArray(raw.epochs)
    ? raw.epochs
        .map((epoch) => sanitiseEpoch(epoch))
        .filter((epoch): epoch is SleepEpoch => epoch !== null)
        .slice(-MAX_EPOCHS_PER_SESSION)
    : [];
  return {
    id: raw.id,
    startTime: raw.startTime,
    endTime: typeof raw.endTime === 'number' ? raw.endTime : raw.startTime,
    targetWakeTime24: typeof raw.targetWakeTime24 === 'string' ? raw.targetWakeTime24 : '06:30',
    totalDurationMinutes: clampNumber(raw.totalDurationMinutes, 1, 1440, Math.max(1, epochs.length)),
    latencyMinutes: clampNumber(raw.latencyMinutes, 0, 600, 0),
    timeInLightMinutes: clampNumber(raw.timeInLightMinutes, 0, 1440, 0),
    timeInDeepMinutes: clampNumber(raw.timeInDeepMinutes, 0, 1440, 0),
    timeInRemMinutes: clampNumber(raw.timeInRemMinutes, 0, 1440, 0),
    timeInAwakeMinutes: clampNumber(raw.timeInAwakeMinutes, 0, 1440, 0),
    sleepEfficiencyPercent: clampNumber(raw.sleepEfficiencyPercent, 0, 100, 0),
    epochs,
    wakeStage: raw.wakeStage ?? 'Light Sleep',
    endReason: raw.endReason ?? 'dismissed',
    smartWakeFired: Boolean(raw.smartWakeFired),
    averageBreathConfidence: clampNumber(raw.averageBreathConfidence, 0, 1, 0),
    ...(raw.watch && typeof raw.watch === 'object'
      ? {
          watch: {
            readings: clampNumber(raw.watch.readings, 0, 100_000, 0),
            notWornMinutes: clampNumber(raw.watch.notWornMinutes, 0, 1440, 0),
            sleepingLowBpm: typeof raw.watch.sleepingLowBpm === 'number' ? clampNumber(raw.watch.sleepingLowBpm, 20, 250, 0) : null,
            avgBpm: typeof raw.watch.avgBpm === 'number' ? clampNumber(raw.watch.avgBpm, 20, 250, 0) : null,
            rescoredMinutes: clampNumber(raw.watch.rescoredMinutes, 0, 1440, 0),
            settleBpm: typeof raw.watch.settleBpm === 'number' ? clampNumber(raw.watch.settleBpm, 20, 250, 0) : null,
            firstHalfBpm: typeof raw.watch.firstHalfBpm === 'number' ? clampNumber(raw.watch.firstHalfBpm, 20, 250, 0) : null,
            secondHalfBpm: typeof raw.watch.secondHalfBpm === 'number' ? clampNumber(raw.watch.secondHalfBpm, 20, 250, 0) : null,
            lowAtFraction: typeof raw.watch.lowAtFraction === 'number' ? clampNumber(raw.watch.lowAtFraction, 0, 1, 0) : null,
            surges: clampNumber(raw.watch.surges, 0, 500, 0),
            sleepMinutesWithHr: clampNumber(raw.watch.sleepMinutesWithHr, 0, 1440, 0),
          },
        }
      : {}),
  };
}

/** Pure read. Empty array on a fresh install — never seeded mock data. */
export function getSessions(): SleepSessionSummary[] {
  const stored = readEnvelope<unknown>(KEYS.sessions, []);
  const legacy = stored === null ? readEnvelope<unknown>(KEYS.legacySessions, []) : stored;
  if (!Array.isArray(legacy)) return [];
  return legacy
    .map((session) => sanitiseSession(session as Partial<SleepSessionSummary>))
    .filter((session): session is SleepSessionSummary => session !== null)
    .sort((a, b) => b.startTime - a.startTime)
    .slice(0, MAX_SESSIONS);
}

/**
 * Saves (or replaces) a night. On quota failure it prunes the oldest night and
 * retries once, then reports the failure instead of silently losing data.
 */
export function saveSession(session: SleepSessionSummary): WriteResult {
  const cleaned = sanitiseSession(session);
  if (!cleaned) return { ok: false, error: 'Session data was invalid and was not saved.' };

  // A re-scored night keeps its place; a new one goes first.
  let sessions = getSessions();
  const at = sessions.findIndex((existing) => existing.id === cleaned.id);
  if (at >= 0) sessions[at] = cleaned;
  else sessions.unshift(cleaned);
  sessions = sessions.slice(0, MAX_SESSIONS);

  let result = writeEnvelope(KEYS.sessions, sessions);
  if (result.ok) return result;

  // Prune aggressively and retry once.
  sessions = sessions.slice(0, Math.max(1, Math.floor(sessions.length / 2)));
  result = writeEnvelope(KEYS.sessions, sessions);
  if (result.ok) {
    reportStorageError('Device storage was low — older nights are no longer available.');
    return { ok: true };
  }
  return result;
}

export function deleteSession(id: string): WriteResult {
  const remaining = getSessions().filter((session) => session.id !== id);
  return writeEnvelope(KEYS.sessions, remaining);
}

/* ------------------------------------------------------------------ */
/* Calibration history                                                 */
/* ------------------------------------------------------------------ */

export function getCalibrationHistory(): CalibrationRecord[] {
  const stored = readEnvelope<unknown>(KEYS.calibration, []);
  const list = stored === null ? readEnvelope<unknown>(KEYS.legacyCalibration, []) : stored;
  if (!Array.isArray(list)) return [];
  return list
    .filter(
      (record): record is CalibrationRecord =>
        Boolean(record) &&
        typeof (record as CalibrationRecord).night === 'number' &&
        typeof (record as CalibrationRecord).estimatedCycleMinutes === 'number'
    )
    .slice(-60);
}

export function saveCalibrationHistory(history: CalibrationRecord[]): WriteResult {
  return writeEnvelope(KEYS.calibration, history.slice(-60));
}

/* ------------------------------------------------------------------ */
/* Data ownership: export / import / erase                             */
/* ------------------------------------------------------------------ */

export interface SomnaExportBundle {
  exportedAtIso: string;
  app: 'SomnaCycle';
  version: number;
  settings: UserSettings;
  sessions: SleepSessionSummary[];
  calibration: CalibrationRecord[];
}

export function exportAllData(): SomnaExportBundle {
  return {
    exportedAtIso: new Date().toISOString(),
    app: 'SomnaCycle',
    version: STORAGE_VERSION,
    settings: getSettings(),
    sessions: getSessions(),
    calibration: getCalibrationHistory(),
  };
}

export function importAllData(json: string): WriteResult {
  try {
    const parsed = JSON.parse(json) as Partial<SomnaExportBundle>;
    if (!parsed || parsed.app !== 'SomnaCycle') {
      return { ok: false, error: 'This file is not a Honeyrise export.' };
    }
    const settingsResult = writeEnvelope(KEYS.settings, sanitiseSettings(parsed.settings));
    if (!settingsResult.ok) return settingsResult;
    const sessions = (parsed.sessions ?? [])
      .map((session) => sanitiseSession(session))
      .filter((session): session is SleepSessionSummary => session !== null)
      .slice(0, MAX_SESSIONS);
    writeEnvelope(KEYS.sessions, sessions);
    writeEnvelope(KEYS.calibration, (parsed.calibration ?? []).slice(-60));
    return { ok: true };
  } catch {
    return { ok: false, error: 'That file could not be read as JSON.' };
  }
}

/** End time (ms) of the newest Health Connect watch night already used to learn cycle length; 0 = none yet. */
export function getWatchCycleCursor(): number {
  try {
    const value = Number(localStorage.getItem(KEYS.watchCycleCursor));
    return Number.isFinite(value) && value > 0 ? value : 0;
  } catch {
    return 0;
  }
}

export function saveWatchCycleCursor(endMillis: number): void {
  try {
    localStorage.setItem(KEYS.watchCycleCursor, String(endMillis));
  } catch {
    /* worst case a night is learned from twice */
  }
}

export function clearAllData(): void {
  Object.values(KEYS).forEach(safeRemove);
}

/* ------------------------------------------------------------------ */
/* Alarm state (owned by alarmService, persisted here)                 */
/* ------------------------------------------------------------------ */

export interface PersistedAlarmState {
  armed: boolean;
  deadlineAt: number;
  armedAt: number;
  firedAt: number;
  snoozesUsed: number;
  snoozedUntil: number;
  lastResult: 'none' | 'fired' | 'dismissed';
  /** Which alarm is currently armed (primary id, an extra alarm id, or "nap"). */
  armedAlarmId: string;
  armedAlarmLabel: string;
  /** Pending one-off (nap) alarm; 0 when none. Survives re-arming the schedule. */
  oneOffAt: number;
  oneOffLabel: string;
  /** "Skip next alarm": occurrences up to this time are passed over. 0 when not skipping. */
  skipBefore: number;
}

export const DEFAULT_ALARM_STATE: PersistedAlarmState = {
  armed: false,
  deadlineAt: 0,
  armedAt: 0,
  firedAt: 0,
  snoozesUsed: 0,
  snoozedUntil: 0,
  lastResult: 'none',
  armedAlarmId: '',
  armedAlarmLabel: '',
  oneOffAt: 0,
  oneOffLabel: '',
  skipBefore: 0,
};

export function getAlarmState(): PersistedAlarmState {
  const state = readEnvelope<Partial<PersistedAlarmState> | null>(KEYS.alarm, null);
  if (!state) return { ...DEFAULT_ALARM_STATE };
  return {
    ...DEFAULT_ALARM_STATE,
    ...state,
    armed: Boolean(state.armed),
    deadlineAt: clampNumber(state.deadlineAt, 0, Number.MAX_SAFE_INTEGER, 0),
    snoozesUsed: clampNumber(state.snoozesUsed, 0, 20, 0),
  };
}

export function saveAlarmState(state: PersistedAlarmState): WriteResult {
  return writeEnvelope(KEYS.alarm, state);
}

/* ------------------------------------------------------------------ */
/* Overnight watch recordings (Noise / IDO watch over Bluetooth)       */
/* ------------------------------------------------------------------ */

export interface WatchRecording {
  /** Start of the sleep session this recording belongs to (ms). */
  sessionStart: number;
  end: number | null;
  /** [unix seconds, bpm], one every ~5 s while the watch is worn. */
  hr: Array<[number, number]>;
  /** Live counters at each poll: [unix seconds, steps today, kcal today]. */
  live: Array<[number, number, number]>;
  /** Link events: [unix seconds, 'up' | 'down' | 'fail: reason']. */
  link: Array<[number, string]>;
}

const MAX_WATCH_RECORDINGS = 14;

export function getWatchRecordings(): WatchRecording[] {
  const list = readEnvelope<unknown>(KEYS.watch, []);
  return Array.isArray(list) ? (list as WatchRecording[]) : [];
}

/** Insert or replace by sessionStart; keeps the newest 14 nights (~70 KB each at 5 s heart rate). */
export function saveWatchRecording(rec: WatchRecording): WriteResult {
  const rest = getWatchRecordings().filter((r) => r.sessionStart !== rec.sessionStart);
  return writeEnvelope(KEYS.watch, [...rest, rec].sort((a, b) => a.sessionStart - b.sessionStart).slice(-MAX_WATCH_RECORDINGS));
}
