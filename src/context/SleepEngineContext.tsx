import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';

import { alarmService, computeNextDeadline } from '../services/alarmService.ts';
import type { AlarmFireReason, AlarmStatus } from '../services/alarmService.ts';
import { applyMorningCalibration, learnCycleFromLateNight, learnCycleFromWatchNights } from '../services/calibrationService.ts';
import type { CalibrationResult } from '../services/calibrationService.ts';
import { somnaHaptics } from '../services/hapticEngine.ts';
import type { AlarmOutputMode, HapticStrength } from '../services/hapticEngine.ts';
import { currentWatchHeartRate, startWatchNight, stopWatchNight } from '../services/watchNight.ts';
import { dismissRingingAlarm, getAlarmCapabilities, openBatteryOptimizationSettings, openDndSettings, openExactAlarmSettings, openNotificationSettings, requestTrackingPermissions, consumePendingAlarmLaunch, cancelNotification, scheduleNotification, setKeepScreenOn, startForegroundTracking, stopForegroundTracking, fireTestAlarm, isNative, onAlarmRang } from '../services/nativeBackgroundService.ts';
import type { AlarmCapabilities } from '../services/nativeBackgroundService.ts';
import type { PvtResult } from '../services/pvt.ts';
import { somnaSensor } from '../services/sensorEngine.ts';
import type { SensorStatus } from '../services/sensorEngine.ts';
import { somnaSleepStageEngine } from '../services/sleepStageEngine.ts';
import {
  getHealthConnectStatus,
  readWatchSleep,
  summariseWatchNights,
  readHeartRate,
  healthConnectSupported,
  requestHealthPermissions,
  writeNightToHealthConnect,
} from '../services/healthConnect.ts';
import type { HealthConnectStatus } from '../services/healthConnect.ts';
import { clearAllData, deleteSession, exportAllData, getCalibrationHistory, saveCalibrationHistory, getSessions, getSettings, importAllData, onStorageError, saveSettings, saveSession } from '../services/storageService.ts';
import type { AlarmEntry, PhasePlan, UserSettings, Weekday } from '../services/storageService.ts';
import { rescoreWithHeartRate } from '../services/heartRateStaging.ts';
import { DEFAULT_PHASE_PLAN, MAX_EXTRA_ALARMS } from '../services/storageService.ts';
import {
  applyDuePhaseStep,
  buildPhaseSteps,
  computePhaseAdherence,
  computePhaseProgress,
  suggestTarget,
} from '../services/phaseAdvance.ts';
import type { PhaseAdherence, PhaseProgress, PhaseStep } from '../services/phaseAdvance.ts';
import { somnaAudio } from '../utils/audioEngine.ts';
import type { AlarmProfileId, SoundscapeId, SoundscapeTimerOption } from '../utils/audioEngine.ts';
import type { SleepStageType, RespirationTelemetry } from '../utils/sensorMath.ts';
import { calculateOptimalBedtimes, formatSmartWakeWindow, formatTimestampTo12Hour, parseTime24ToMinutes, setUse24Hour } from '../utils/sleepMath.ts';
import type { BedtimeOption, CalibrationRecord } from '../utils/sleepMath.ts';
import { learnWakeQuality, mergeWatchNights } from '../services/wakeQuality.ts';
import type { WakeQuality, WatchNight } from '../services/wakeQuality.ts';

export type ActiveTabId = 'planner' | 'reader' | 'acoustic' | 'calibration' | 'trends';

export interface ToastMessage {
  id: number;
  text: string;
  tone: 'info' | 'success' | 'warning' | 'error';
}

export interface WakeCheckInPayload {
  alertnessScore: number;
  pvt: PvtResult | null;
}

export interface AlarmView {
  id: string;
  label: string;
  time24: string;
  weekdays: Weekday[];
  enabled: boolean;
  isPrimary: boolean;
}

export type AlarmPatch = Partial<Pick<AlarmView, 'time24' | 'label' | 'weekdays' | 'enabled'>>;

interface SleepEngineContextValue {
  /* settings */
  settings: UserSettings;
  updateSettings: (patch: Partial<UserSettings>) => void;
  resetAllData: () => void;
  exportData: () => string;
  importData: (json: string) => boolean;

  /* shell */
  activeTab: ActiveTabId;
  setActiveTab: (tab: ActiveTabId) => void;

  /* derived */
  bedtimeOptions: BedtimeOption[];
  wakeWindowFormatted: { start12: string; end12: string; rangeLabel: string };
  selectedCyclesCard: 4 | 5 | 6;
  setSelectedCyclesCard: (cycles: 4 | 5 | 6) => void;
  selectedBedtime: BedtimeOption | undefined;

  /* alarm */
  alarmStatus: AlarmStatus;
  /** Seconds until the next ring; poll it from a component that owns its clock. */
  getSecondsUntilRing: () => number | null;
  alarmCapabilities: AlarmCapabilities;
  nextAlarmLabel: string;
  refreshAlarmCapabilities: () => Promise<void>;
  armAlarm: () => Promise<void>;
  disarmAlarm: () => Promise<void>;
  runReliabilityTest: () => Promise<boolean>;
  openSystemSettings: (target: 'exact' | 'battery' | 'notifications' | 'dnd') => Promise<void>;

  /* alarm list */
  alarms: AlarmView[];
  addAlarm: () => void;
  updateAlarm: (id: string, patch: AlarmPatch) => void;
  deleteAlarm: (id: string) => void;

  /* phase advance */
  phasePlan: PhasePlan;
  phaseProgress: PhaseProgress;
  phaseAdherence: PhaseAdherence;
  phasePlanPreview: (targetTime24: string) => PhaseStep[];
  startPhasePlan: (targetTime24: string) => void;
  togglePhasePlanPaused: () => void;
  cancelPhasePlan: () => void;
  suggestPhaseTarget: () => string;

  /* session & sensing */
  isSessionActive: boolean;
  sensorStatus: SensorStatus;
  telemetry: RespirationTelemetry;
  currentStage: SleepStageType;
  startSession: () => Promise<boolean>;
  stopSession: () => void;
  simulateWake: () => void;
  setSensorMode: (mode: UserSettings['sensorMode']) => void;
  startNap: (minutes: number) => Promise<void>;

  /* wake gate */
  isWakeGateOpen: boolean;
  wakeReason: AlarmFireReason | 'none';
  wakeElapsedSeconds: number;
  wakeStageAt: SleepStageType;

  /* sunrise */
  isSunriseOpen: boolean;
  openSunrise: () => void;
  closeSunrise: () => void;
  completeWakeCheckIn: (payload: WakeCheckInPayload) => CalibrationResult | null;
  logMorningCheckIn: (payload: WakeCheckInPayload) => CalibrationResult;
  snoozeWakeAlarm: () => Promise<boolean>;
  snoozesRemaining: number;
  /** The night that just ended, shown once after the morning check-in. */
  morningSummary: SleepSessionSummaryItem | null;
  closeMorningSummary: () => void;

  /* audio */
  activeSoundscape: SoundscapeId | null;
  customTrackName: string | null;
  toggleSoundscape: (id: SoundscapeId) => void;
  loadCustomSoundscapeFile: (file: File) => Promise<{ name: string; durationSec: number }>;
  soundscapeRemainingSec: number | null;
  setSoundscapeTimerOption: (option: SoundscapeTimerOption) => void;
  selectedAlarmProfile: AlarmProfileId;
  setSelectedAlarmProfile: (profile: AlarmProfileId) => void;
  alarmOutputMode: AlarmOutputMode;
  setAlarmOutputMode: (mode: AlarmOutputMode) => void;
  updateAudioVolume: (value: number) => void;
  swapAlarmOutputMode: () => void;

  /* history */
  calibrationHistory: CalibrationRecord[];
  /** Which sleep lengths leave this user feeling good, learned from their own mornings. */
  wakeQuality: WakeQuality;
  /** Nights a watch recorded in the last two weeks (through Health Connect), oldest first. */
  watchNights: WatchNight[];
  sessions: SleepSessionSummaryList;
  latestSession: SleepSessionSummaryItem | null;
  lastCalibration: CalibrationResult | null;
  refreshHistory: () => void;
  deleteNight: (id: string) => void;

  // Health Connect
  healthConnectSupported: boolean;
  healthStatus: HealthConnectStatus | null;
  refreshHealthStatus: () => Promise<HealthConnectStatus>;
  connectHealthConnect: () => Promise<boolean>;
  sendNightToHealthConnect: (sessionId?: string) => Promise<boolean>;

  /* onboarding / notices */
  isHelpTourOpen: boolean;
  openHelpTour: () => void;
  closeHelpTour: () => void;
  acceptDisclaimer: () => void;
  storageError: string | null;
  clearStorageError: () => void;
  toast: ToastMessage | null;
  notify: (text: string, tone?: ToastMessage['tone']) => void;
  dismissToast: () => void;
}

type SleepSessionSummaryList = ReturnType<typeof getSessions>;
type SleepSessionSummaryItem = SleepSessionSummaryList[number];

const SleepEngineContext = createContext<SleepEngineContextValue | undefined>(undefined);

const STAGE_TO_RECORD: Record<SleepStageType, CalibrationRecord['stageAtWake']> = {
  Awake: 'Awake',
  'Sleep Latency': 'Awake',
  'Light Sleep': 'Light Sleep',
  'Deep Slow-Wave': 'Deep Slow-Wave',
  REM: 'REM',
};

/** Next occurrence of a local minute-of-day (used for the wind-down reminder). */
function nextMinutesOfDay(minutes: number): number {
  const now = new Date();
  const candidate = new Date(now);
  candidate.setHours(Math.floor(minutes / 60), minutes % 60, 0, 0);
  if (candidate.getTime() <= Date.now() + 60_000) {
    candidate.setDate(candidate.getDate() + 1);
  }
  return candidate.getTime();
}

export const SleepEngineProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [settings, setSettings] = useState<UserSettings>(() => getSettings());
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  setUse24Hour(settings.use24Hour);

  const [activeTab, setActiveTab] = useState<ActiveTabId>('planner');
  const [morningSummary, setMorningSummary] = useState<SleepSessionSummaryItem | null>(null);
  const closeMorningSummary = useCallback(() => setMorningSummary(null), []);
  const [selectedCyclesCard, setSelectedCyclesCard] = useState<4 | 5 | 6>(5);

  const [alarmStatus, setAlarmStatus] = useState<AlarmStatus>(() => alarmService.getStatus());
  const [alarmCapabilities, setAlarmCapabilities] = useState<AlarmCapabilities>(
    () => alarmService.getStatus().capabilities
  );

  const [isSessionActive, setIsSessionActive] = useState(false);
  const [sensorStatus, setSensorStatus] = useState<SensorStatus>(() => somnaSensor.getStatus());
  const [telemetry, setTelemetry] = useState<RespirationTelemetry>(() => ({
    bpm: 0,
    confidence: 0,
    isMoving: false,
    movementMagnitude: 0,
    snoreDetected: false,
    sensorMode: 'acoustic',
    availability: 'no-signal',
    updatedAt: Date.now(),
  }));
  const [currentStage, setCurrentStage] = useState<SleepStageType>('Sleep Latency');

  const [isWakeGateOpen, setIsWakeGateOpen] = useState(false);
  const [wakeReason, setWakeReason] = useState<AlarmFireReason | 'none'>('none');
  const [wakeElapsedSeconds, setWakeElapsedSeconds] = useState(0);
  const [wakeStageAt, setWakeStageAt] = useState<SleepStageType>('Light Sleep');
  const [isSunriseOpen, setIsSunriseOpen] = useState(false);

  const [activeSoundscape, setActiveSoundscape] = useState<SoundscapeId | null>(null);
  const [customTrackName, setCustomTrackName] = useState<string | null>(somnaAudio.getCustomTrackName());
  const [soundscapeRemainingSec, setSoundscapeRemainingSec] = useState<number | null>(null);

  const [calibrationHistory, setCalibrationHistory] = useState<CalibrationRecord[]>(() => getCalibrationHistory());
  const [sessions, setSessions] = useState<SleepSessionSummaryList>(() => getSessions());
  const [lastCalibration, setLastCalibration] = useState<CalibrationResult | null>(null);
  const [healthStatus, setHealthStatus] = useState<HealthConnectStatus | null>(null);

  const [isHelpTourOpen, setIsHelpTourOpen] = useState<boolean>(!settings.hasCompletedOnboarding);
  const [storageError, setStorageError] = useState<string | null>(null);
  const [toast, setToast] = useState<ToastMessage | null>(null);

  const notify = useCallback((text: string, tone: ToastMessage['tone'] = 'info') => {
    setToast({ id: Date.now(), text, tone });
  }, []);

  const dismissToast = useCallback(() => setToast(null), []);

  /* ------------------------------ effects ----------------------------- */

  useEffect(() => {
    const unsubscribe = onStorageError((message) => setStorageError(message));
    return unsubscribe;
  }, []);

  useEffect(() => {
    // Keep the engine's copy of the settings in sync (alarm window, snooze, etc).
    alarmService.configure(settings);
    somnaHaptics.setStrength(settings.hapticStrength);
    somnaAudio.setVolume(settings.soundscapeVolume);
  }, [settings]);

  useEffect(() => {
    const unsubscribe = alarmService.onStatus((status) => {
      setAlarmStatus(status);
      setAlarmCapabilities(status.capabilities);
    });
    return unsubscribe;
  }, []);

  /* ------------------------- alarm fire handling ---------------------- */

  /** When the current ring started (0 = not ringing); drives the gate clock and haptic escalation. */
  const wakeStartedAtRef = useRef(0);
  /** 'test', 'nap', or the id of the alarm that is ringing. Tests and naps are not nights. */
  const wakeKindRef = useRef('primary');
  const testAlarmUntilRef = useRef(0);

  const handleAlarmFire = useCallback((reason: AlarmFireReason) => {
    const current = settingsRef.current;
    const isTest = reason === 'test' || Date.now() < testAlarmUntilRef.current;
    wakeKindRef.current = isTest ? 'test' : alarmService.getStatus().activeAlarmId || 'primary';

    setWakeStageAt(somnaSleepStageEngine.getCurrentStage());
    setWakeReason(reason);
    setIsWakeGateOpen(true);
    if (!wakeStartedAtRef.current) {
      wakeStartedAtRef.current = Date.now();
      setWakeElapsedSeconds(0);
    }

    // A native fire means the OS alarm service is already playing the ringtone;
    // the in-app alarm must be silent (and is stopped if it was already going).
    somnaAudio.stopAlarm();
    somnaHaptics.stop();
    if (reason !== 'native') {
      if (current.alarmOutputMode !== 'haptic-silent') {
        somnaAudio.startAlarm(current.selectedAlarmProfile as AlarmProfileId, {
          rampSeconds: current.alarmRampSeconds,
        });
      }
      if (current.alarmOutputMode !== 'audio-only') {
        // Escalate on ring time, not audio time: in vibrate-only mode there is
        // no audio clock and the pattern used to stay on its gentlest setting.
        somnaHaptics.startProgressiveVibration(() =>
          Math.min(100, Math.round(((Date.now() - wakeStartedAtRef.current) / 120_000) * 100))
        );
      }
    }
  }, []);

  useEffect(() => {
    const unsubscribe = alarmService.onFire(handleAlarmFire);
    return unsubscribe;
  }, [handleAlarmFire]);

  /**
   * Re-arm whenever the schedule itself changes (wake time, repeat days, on/off,
   * vibration). Without this, editing the wake time left the previous native
   * alarm in place — the UI updated but Android still rang the old time.
   */
  useEffect(() => {
    // Never clobber a ringing or snoozed alarm when settings change: the snooze
    // (or the ring) takes precedence over a schedule edit.
    if (alarmStatus.phase === 'ringing' || alarmStatus.phase === 'snoozed') return;
    const timer = window.setTimeout(() => {
      void alarmService.arm();
    }, 500);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    settings.wakeTime24,
    settings.alarmEnabled,
    settings.alarmVibrate,
    settings.alarmOutputMode,
    settings.alarmRampSeconds,
    settings.selectedAlarmProfile,
    settings.alarmWeekdays.join(','),
    JSON.stringify(settings.extraAlarms),
  ]);

  useEffect(() => {
    const unsubscribe = alarmService.onMissed((reason) => {
      notify(
        reason === 'stale'
          ? 'Your alarm window was missed while the phone was off. It has been re-armed for tomorrow.'
          : 'The alarm could not be scheduled. Open the reliability check in the planner.',
        'warning'
      );
    });
    return unsubscribe;
  }, [notify]);

  useEffect(() => {
    let disposed = false;
    let removeListener: (() => void) | undefined;

    void (async () => {
      await alarmService.syncOnResume();
      const pending = await consumePendingAlarmLaunch();
      if (!disposed && pending.pending) {
        alarmService.fireFromNative(pending.at);
      }
      removeListener = await onAlarmRang((at) => alarmService.fireFromNative(at));
    })();

    const onVisible = () => {
      if (document.visibilityState === 'visible') {
        void (async () => {
          const pending = await consumePendingAlarmLaunch();
          if (pending.pending) alarmService.fireFromNative(pending.at);
          await alarmService.syncOnResume();
        })();
      }
    };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', onVisible);

    /**
     * The native alarm can fire while the WebView is already in the foreground,
     * in which case no visibilitychange happens and the handshake would be
     * missed. Poll the pending-launch flag so the gate always opens.
     */
    const pollPending = window.setInterval(() => {
      void (async () => {
        const pending = await consumePendingAlarmLaunch();
        if (!disposed && pending.pending) alarmService.fireFromNative(pending.at);
        // Snoozed on the native ringing screen: close the in-app wake screen too.
        if (!disposed && (await alarmService.syncNativeSnooze())) {
          somnaAudio.stopAlarm();
          somnaHaptics.stop();
          setIsWakeGateOpen(false);
          setWakeReason('none');
        }
      })();
    }, 5_000);

    return () => {
      disposed = true;
      window.clearInterval(pollPending);
      removeListener?.();
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', onVisible);
    };
  }, []);

  /* --------------------------- stage engine -------------------------- */

  useEffect(() => {
    somnaSleepStageEngine.setEvents({
      onStageChange: (stage) => setCurrentStage(stage),
      onSleepOnset: (_timestamp, _latency) => {
        if (settingsRef.current.fadeOutOnSleep) {
          somnaAudio.fadeOutOnSleepOnset(180, () => setActiveSoundscape(null));
        }
      },
      onSmartWakeCandidate: () => {
        // The alarm service decides whether an early wake is allowed; it owns
        // the window check so smart wake can never fire outside it.
        return alarmService.requestSmartWake(somnaSleepStageEngine.getCurrentStage());
      },
      onSessionFinish: (summary) => {
        const result = saveSession(summary);
        setSessions(getSessions());
        if (!result.ok) notify(result.error, 'error');
      },
    });
  }, [notify]);

  /* ----------------------------- sensing ----------------------------- */

  useEffect(() => {
    const unsubscribe = somnaSensor.subscribe((next) => {
      // Only re-render when something visible changed; the sensor emits 1/s.
      setTelemetry((previous) => {
        if (
          previous.bpm === next.bpm &&
          previous.movementMagnitude === next.movementMagnitude &&
          previous.isMoving === next.isMoving &&
          previous.snoreDetected === next.snoreDetected &&
          previous.availability === next.availability &&
          previous.sensorMode === next.sensorMode
        ) {
          return previous;
        }
        return next;
      });

      setSensorStatus((previous) => {
        const latest = somnaSensor.getStatus();
        if (
          previous.availability === latest.availability &&
          previous.mode === latest.mode &&
          previous.detail === latest.detail &&
          previous.micActive === latest.micActive &&
          previous.accelActive === latest.accelActive
        ) {
          return previous;
        }
        return latest;
      });

      somnaSleepStageEngine.ingestTelemetry(next);
    });
    return unsubscribe;
  }, []);

  useEffect(() => {
    somnaSensor.setSonarEnabled(settings.sonarEnabled);
    somnaSensor.setMotionSensitivity(settings.motionSensitivity);
  }, [settings.sonarEnabled, settings.motionSensitivity]);

  /* ---------------------------- soundscape --------------------------- */

  useEffect(() => {
    somnaAudio.setTimerOption(settings.soundscapeTimerOption);
    const unsubscribe = somnaAudio.subscribeTimer((remaining) => setSoundscapeRemainingSec(remaining));
    return unsubscribe;
  }, [settings.soundscapeTimerOption]);

  /* ------------- wind-down + morning-light reminders ------------------ */

  useEffect(() => {
    if (!settings.alarmEnabled || !settings.windDownReminderEnabled) {
      void cancelNotification(1001);
    }

    if (settings.windDownReminderEnabled && settings.alarmEnabled) {
      const option = calculateOptimalBedtimes(
        settings.wakeTime24,
        settings.personalCycleMinutes,
        settings.sleepLatencyMinutes
      ).find((entry) => entry.cycles === selectedCyclesCard);

      if (option) {
        const bedtimeMinutes = parseTime24ToMinutes(option.bedtime24);
        void scheduleNotification(
          1001,
          'Wind-down in 45 minutes',
          `Aim to be in bed by ${option.bedtime12} for ${option.cycles} complete cycles.`,
          nextMinutesOfDay(bedtimeMinutes - 45)
        );
      }
    }

    // Morning light is the strongest non-pharmacological phase cue: a prompt
    // right after the alarm is more useful than any in-app chart.
    if (!settings.morningLightPromptEnabled) {
      void cancelNotification(1002);
    } else {
      const wakeMinutes = parseTime24ToMinutes(settings.wakeTime24);
      void scheduleNotification(
        1002,
        'Get 10 minutes of daylight',
        'Morning light is the strongest signal for shifting your body clock earlier. Step outside or open a window.',
        nextMinutesOfDay(wakeMinutes + 2),
        // Only on mornings the alarm rings.
        settings.alarmEnabled ? settings.alarmWeekdays : []
      );
    }
  }, [
    settings.alarmEnabled,
    settings.windDownReminderEnabled,
    settings.morningLightPromptEnabled,
    settings.alarmWeekdays.join(','),
    settings.wakeTime24,
    settings.personalCycleMinutes,
    settings.sleepLatencyMinutes,
    selectedCyclesCard,
  ]);

  /* --------------------------- wake-gate tick ------------------------ */

  useEffect(() => {
    if (!isWakeGateOpen) {
      wakeStartedAtRef.current = 0;
      return;
    }
    const interval = window.setInterval(() => {
      setWakeElapsedSeconds(Math.round((Date.now() - wakeStartedAtRef.current) / 1000));
    }, 1000);
    return () => window.clearInterval(interval);
  }, [isWakeGateOpen]);

  /* ---------------------------- user actions ------------------------- */

  const updateSettings = useCallback((patch: Partial<UserSettings>) => {
    setSettings((prev) => {
      const next = { ...prev, ...patch };
      const result = saveSettings(patch);
      if (!result.ok) setStorageError(result.error);
      return next;
    });
  }, []);

  const refreshHistory = useCallback(() => {
    setCalibrationHistory(getCalibrationHistory());
    setSessions(getSessions());
  }, []);

  const deleteNight = useCallback(
    (id: string) => {
      deleteSession(id);
      refreshHistory();
    },
    [refreshHistory]
  );

  /* --------------------------- Health Connect ------------------------- */

  const [watchNights, setWatchNights] = useState<WatchNight[]>([]);

  /** Reads the watch's recent nights and attaches them to the morning check-ins they belong to. */
  const refreshWatchNights = useCallback(async () => {
    if (!healthConnectSupported) return;
    const DAY = 24 * 60 * 60 * 1000;
    // 30 days: as far back as Health Connect lets an app read without the extra history permission.
    const raw = await readWatchSleep(Date.now() - 30 * DAY);
    const learnedFromWatch = learnCycleFromWatchNights(raw);
    if (learnedFromWatch) {
      setSettings(learnedFromWatch.settings);
      if (learnedFromWatch.nights >= 3) {
        notify(
          `Cycle length set to ${Math.round(learnedFromWatch.settings.personalCycleMinutes)} min from ${learnedFromWatch.nights} nights your watch recorded.`,
          'success'
        );
      }
    }
    const nights = summariseWatchNights(raw.filter((night) => night.endTimeMillis > Date.now() - 14 * DAY));
    setWatchNights(nights);
    const merged = mergeWatchNights(getCalibrationHistory(), nights);
    if (merged) {
      saveCalibrationHistory(merged);
      setCalibrationHistory(merged);
    }

    // Recent nights the paired watch did not cover: re-score them with heart rate any watch's app synced to
    // Health Connect. Those apps often sync hours after waking, so this retries until the night is 3 days old.
    let rescored = 0;
    for (const session of getSessions()) {
      if (session.watch || session.endTime < Date.now() - 3 * 24 * 60 * 60 * 1000) continue;
      const hr = await readHeartRate(session.startTime - 10 * 60 * 1000, session.endTime);
      const next = hr.length ? rescoreWithHeartRate(session, hr) : null;
      if (next && saveSession(next).ok) {
        rescored++;
        const learned = learnCycleFromLateNight(next);
        if (learned) setSettings(learned);
      }
    }
    if (rescored) setSessions(getSessions());
  }, [notify]);

  const refreshHealthStatus = useCallback(async () => {
    const status = await getHealthConnectStatus();
    setHealthStatus(status);
    if (status.canReadSleep) void refreshWatchNights();
    return status;
  }, [refreshWatchNights]);

  // The watch's app usually syncs some time after waking, so look again whenever the app comes back.
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === 'visible') void refreshWatchNights();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [refreshWatchNights]);

  const connectHealthConnect = useCallback(async () => {
    if (!healthConnectSupported) {
      notify('Health Connect is only available in the Android app.', 'warning');
      return false;
    }
    const permission = await requestHealthPermissions();
    const status = await refreshHealthStatus();
    if (permission.canWriteSleep || status.canWriteSleep || status.canReadSleep) {
      notify('Health Connect connected.', 'success');
      return true;
    }
    notify('Health Connect permission was not granted.', 'warning');
    return false;
  }, [notify, refreshHealthStatus]);

  const sendNightToHealthConnect = useCallback(
    async (sessionId?: string) => {
      const session = sessionId
        ? sessions.find((entry) => entry.id === sessionId)
        : sessions[0];
      if (!session) {
        notify('There is no recorded night to send yet.', 'warning');
        return false;
      }
      const write = await writeNightToHealthConnect(session);
      if (write.written) {
        notify(`Night written to Health Connect (${write.stageCount ?? 0} stage blocks).`, 'success');
        await refreshHealthStatus();
        return true;
      }
      notify(write.error ?? 'Health Connect write failed.', 'error');
      return false;
    },
    [sessions, notify, refreshHealthStatus]
  );

  useEffect(() => {
    if (healthConnectSupported) void refreshHealthStatus();
  }, [refreshHealthStatus]);

  const startSession = useCallback(async () => {
    // Only acoustic tracking needs the microphone. Mattress mode runs on the
    // accelerometer alone, and combined mode falls back to it if the mic is refused.
    const mode = settingsRef.current.demoMode ? 'demo' : settingsRef.current.sensorMode;
    const permissions = await requestTrackingPermissions(mode === 'acoustic' || mode === 'combined');
    if (!permissions.granted && mode === 'acoustic') {
      setSensorStatus({
        ...somnaSensor.getStatus(),
        availability: 'permission-denied',
        detail:
          'Microphone permission is required to track sleep acoustically. Nothing is being simulated.',
      });
      notify('Microphone access was denied, so tracking cannot start.', 'error');
      return false;
    }

    setCurrentStage('Sleep Latency');

    const started = await somnaSensor.start(mode);
    setSensorStatus(somnaSensor.getStatus());

    if (!started) {
      notify(
        'Sensors could not start. Check microphone permission, or use mattress (accelerometer) mode.',
        'error'
      );
      return false;
    }

    somnaSleepStageEngine.startSession({
      wakeTime24: settingsRef.current.wakeTime24,
      smartWakeWindowMinutes: settingsRef.current.smartWakeWindowMinutes,
      useActigraphy: somnaSensor.getStatus().accelActive,
    });
    setIsSessionActive(true);

    const sensors = somnaSensor.getStatus();
    const foregroundStarted = await startForegroundTracking({
      microphone: sensors.micActive,
      motion: sensors.accelActive,
    });
    if (!foregroundStarted && isNative) {
      notify(
        'Android did not start the background tracking service. The alarm is still scheduled, but the ongoing notification may be missing.',
        'warning'
      );
    }
    await alarmService.arm();
    startWatchNight(); // no-op unless a watch was paired from the Calibrate tab
    // Deliberately NOT holding a screen wake lock all night: the whole point is
    // a dark room. The native alarm is the reliability mechanism.
    await setKeepScreenOn(false);
    return true;
  }, [notify]);

  const stopSession = useCallback(() => {
    somnaAudio.stopAlarm();
    somnaHaptics.stop();
    somnaSensor.stop();
    somnaSleepStageEngine.finishSession('abandoned', currentWatchHeartRate());
    void stopWatchNight();
    setIsSessionActive(false);
    setCurrentStage('Sleep Latency');
    void stopForegroundTracking();
    setIsWakeGateOpen(false);
    setWakeReason('none');
  }, []);

  const simulateWake = useCallback(() => {
    handleAlarmFire('test');
  }, [handleAlarmFire]);

  const openSunrise = useCallback(() => setIsSunriseOpen(true), []);

  const closeSunrise = useCallback(() => {
    setIsSunriseOpen(false);
    setActiveTab('calibration');
  }, []);

  const startNap = useCallback(
    async (minutes: number) => {
      await alarmService.armOneOff(minutes, `Nap · ${minutes} min`);
      setAlarmStatus(alarmService.getStatus());
      notify(`Nap alarm set for ${minutes} minutes from now.`, 'success');
    },
    [notify]
  );

  const setSensorMode = useCallback(
    (mode: UserSettings['sensorMode']) => {
      updateSettings({ sensorMode: mode });
      if (isSessionActive) {
        void somnaSensor.start(mode).then(() => {
          const status = somnaSensor.getStatus();
          setSensorStatus(status);
          // The Android service must match the sensors now in use.
          void startForegroundTracking({ microphone: status.micActive, motion: status.accelActive });
        });
      }
    },
    [isSessionActive, updateSettings]
  );

  const completeWakeCheckIn = useCallback(
    (payload: WakeCheckInPayload): CalibrationResult | null => {
      somnaAudio.stopAlarm();
      somnaHaptics.stop();
      void dismissRingingAlarm();

      // A test alarm or a nap is not a night: silence it, log nothing.
      // (A one-off that rings during a tracked night, e.g. "sleep now", is a night.)
      if (wakeKindRef.current === 'test' || (wakeKindRef.current === 'nap' && !isSessionActive)) {
        const wasTest = wakeKindRef.current === 'test';
        setIsWakeGateOpen(false);
        setWakeReason('none');
        void alarmService.dismiss();
        notify(wasTest ? 'Test alarm dismissed. Nothing was logged.' : 'Nap alarm dismissed.', 'info');
        return null;
      }

      const stageAtWake = STAGE_TO_RECORD[wakeStageAt] ?? 'Light Sleep';
      const session = isSessionActive ? somnaSleepStageEngine.finishSession('dismissed', currentWatchHeartRate()) : null;
      if (isSessionActive) void stopWatchNight();

      const result = applyMorningCalibration({
        settings: settingsRef.current,
        session,
        alertnessScore: payload.alertnessScore,
        pvt: payload.pvt,
        stageAtWake,
      });

      setSettings(result.settings);
      setLastCalibration(result);
      refreshHistory();
      if (session) setMorningSummary(session);
      setIsSessionActive(false);
      setIsWakeGateOpen(false);
      setWakeReason('none');
      void stopForegroundTracking();
      void alarmService.dismiss();

      // The sunrise replaces the abrupt return to the dashboard: the user gets a
      // calm, orientation-aware light before the morning check-in.
      if (settingsRef.current.sunriseAfterWake) {
        setIsSunriseOpen(true);
      } else {
        setActiveTab('calibration');
      }

      notify(result.outcome.summary, 'success');

      // Optional write-back. Only after the night has finished, which is what
      // Health Connect requires, and only if the user opted in.
      if (settingsRef.current.healthConnectEnabled && session) {
        void writeNightToHealthConnect(session).then((write) => {
          if (write.written) {
            notify(`Night written to Health Connect (${write.stageCount ?? 0} stage blocks).`, 'success');
          } else if (write.error) {
            notify(`Health Connect: ${write.error}`, 'warning');
          }
        });
      }

      return result;
    },
    [isSessionActive, wakeStageAt, refreshHistory, notify]
  );

  const logMorningCheckIn = useCallback(
    (payload: WakeCheckInPayload): CalibrationResult => {
      // Use the most recent night if it ended within the last 18 hours.
      const recent = sessions.find((session) => Date.now() - session.endTime < 18 * 60 * 60 * 1000);
      const result = applyMorningCalibration({
        settings: settingsRef.current,
        session: recent ?? null,
        alertnessScore: payload.alertnessScore,
        pvt: payload.pvt,
        stageAtWake: (recent?.wakeStage as CalibrationRecord['stageAtWake']) ?? 'Light Sleep',
      });
      setSettings(result.settings);
      setLastCalibration(result);
      refreshHistory();
      notify(result.outcome.summary, result.persisted ? 'success' : 'warning');
      return result;
    },
    [sessions, refreshHistory, notify]
  );

  const snoozeWakeAlarm = useCallback(async () => {    somnaAudio.stopAlarm();
    somnaHaptics.stop();
    void dismissRingingAlarm();

    const accepted = await alarmService.snooze();
    if (!accepted) {
      notify('No snoozes left — complete the morning check-in to dismiss.', 'warning');
      return false;
    }
    setIsWakeGateOpen(false);
    setWakeReason('none');
    return true;
  }, [notify]);

  /* ------------------------------- audio ----------------------------- */

  const toggleSoundscape = useCallback(
    (id: SoundscapeId) => {
      somnaAudio.setVolume(settingsRef.current.soundscapeVolume);
      const next = somnaAudio.toggleSoundscape(id);
      setActiveSoundscape(next);
      updateSettings({ selectedSoundscape: next });
    },
    [updateSettings]
  );

  const loadCustomSoundscapeFile = useCallback(async (file: File) => {
    const result = await somnaAudio.loadCustomAudioFile(file);
    setCustomTrackName(result.name);
    const active = somnaAudio.toggleSoundscape('custom-audio');
    setActiveSoundscape(active);
    return result;
  }, []);

  const setSoundscapeTimerOption = useCallback(
    (option: SoundscapeTimerOption) => {
      somnaAudio.setTimerOption(option);
      updateSettings({ soundscapeTimerOption: option });
    },
    [updateSettings]
  );

  const setSelectedAlarmProfile = useCallback(
    (profile: AlarmProfileId) => updateSettings({ selectedAlarmProfile: profile }),
    [updateSettings]
  );

  const setAlarmOutputMode = useCallback(
    (mode: AlarmOutputMode) => updateSettings({ alarmOutputMode: mode }),
    [updateSettings]
  );

  const swapAlarmOutputMode = useCallback(() => {
    const modes: AlarmOutputMode[] = ['audio-haptic', 'haptic-silent', 'audio-only'];
    const index = modes.indexOf(settingsRef.current.alarmOutputMode);
    updateSettings({ alarmOutputMode: modes[(index + 1) % modes.length] });
  }, [updateSettings]);

  const updateAudioVolume = useCallback(
    (value: number) => {
      somnaAudio.setVolume(value);
      updateSettings({ soundscapeVolume: value, audioVolume: value });
    },
    [updateSettings]
  );

  /* ------------------------------ alarm UI --------------------------- */

  const refreshAlarmCapabilities = useCallback(async () => {
    const capabilities = await getAlarmCapabilities();
    setAlarmCapabilities(capabilities);
    await alarmService.refreshCapabilities();
  }, []);

  const armAlarm = useCallback(async () => {
    updateSettings({ alarmEnabled: true });
    await alarmService.arm();
    setAlarmStatus(alarmService.getStatus());
  }, [updateSettings]);

  const disarmAlarm = useCallback(async () => {
    updateSettings({ alarmEnabled: false });
    alarmService.disarm();
    setAlarmStatus(alarmService.getStatus());
  }, [updateSettings]);

  const runReliabilityTest = useCallback(async () => {
    if (isNative) {
      const ok = await fireTestAlarm(10, settingsRef.current.selectedAlarmProfile);
      if (ok) {
        // Android puts the real alarm back by itself when the test fires.
        testAlarmUntilRef.current = Date.now() + 40_000;
        notify("Test alarm scheduled for 10 seconds. Tonight's alarm is restored afterwards.", 'info');
      }
      return ok;
    }
    // Web fallback: fire the in-app alarm so the flow can be evaluated.
    handleAlarmFire('test');
    return true;
  }, [handleAlarmFire, notify]);

  const openSystemSettings = useCallback(
    async (target: 'exact' | 'battery' | 'notifications' | 'dnd') => {
      if (target === 'exact') return openExactAlarmSettings();
      if (target === 'battery') return openBatteryOptimizationSettings();
      if (target === 'notifications') return openNotificationSettings();
      return openDndSettings();
    },
    []
  );

  /* ------------------------------ data ------------------------------- */

  const resetAllData = useCallback(() => {
    clearAllData();
    setSettings(getSettings());
    setSessions([]);
    setCalibrationHistory([]);
    notify('All local Honeyrise data was erased.', 'info');
  }, [notify]);

  const exportData = useCallback(() => JSON.stringify(exportAllData(), null, 2), []);

  const importData = useCallback(
    (json: string) => {
      const result = importAllData(json);
      if (result.ok) {
        setSettings(getSettings());
        refreshHistory();
        notify('Backup restored.', 'success');
        return true;
      }
      notify(result.error, 'error');
      return false;
    },
    [refreshHistory, notify]
  );

  const closeHelpTour = useCallback(() => {
    setIsHelpTourOpen(false);
    updateSettings({ hasCompletedOnboarding: true });
  }, [updateSettings]);

  const acceptDisclaimer = useCallback(() => {
    updateSettings({ disclaimerAccepted: true });
  }, [updateSettings]);

  /* ----------------------------- derived ----------------------------- */

  const wakeQuality = useMemo(() => learnWakeQuality(calibrationHistory), [calibrationHistory]);

  const bedtimeOptions = useMemo(
    () =>
      calculateOptimalBedtimes(
        settings.wakeTime24,
        settings.personalCycleMinutes,
        settings.sleepLatencyMinutes
      ),
    [settings.wakeTime24, settings.personalCycleMinutes, settings.sleepLatencyMinutes, settings.use24Hour]
  );

  const wakeWindowFormatted = useMemo(
    () => formatSmartWakeWindow(settings.wakeTime24, settings.smartWakeWindowMinutes),
    [settings.wakeTime24, settings.smartWakeWindowMinutes, settings.use24Hour]
  );

  const selectedBedtime = useMemo(
    () => bedtimeOptions.find((option) => option.cycles === selectedCyclesCard),
    [bedtimeOptions, selectedCyclesCard]
  );

  /* ----------------------------- alarm list ---------------------------- */

  const alarms = useMemo<AlarmView[]>(
    () => [
      {
        id: 'primary',
        label: 'Primary wake',
        time24: settings.wakeTime24,
        weekdays: settings.alarmWeekdays,
        enabled: settings.alarmEnabled,
        isPrimary: true,
      },
      ...settings.extraAlarms.map((alarm) => ({ ...alarm, isPrimary: false })),
    ],
    [settings.wakeTime24, settings.alarmWeekdays, settings.alarmEnabled, settings.extraAlarms]
  );

  const addAlarm = useCallback(() => {
    const current = settingsRef.current;
    if (current.extraAlarms.length >= MAX_EXTRA_ALARMS) {
      notify(`You can add up to ${MAX_EXTRA_ALARMS} extra alarms.`, 'warning');
      return;
    }
    const id = `alarm-${Date.now().toString(36)}`;
    const newAlarm: AlarmEntry = {
      id,
      label: 'Alarm',
      time24: current.wakeTime24,
      weekdays: [],
      enabled: true,
    };
    updateSettings({ extraAlarms: [...current.extraAlarms, newAlarm] });
    notify('Alarm added. Set its time and days.', 'info');
  }, [updateSettings, notify]);

  const updateAlarm = useCallback(
    (id: string, patch: AlarmPatch) => {
      const current = settingsRef.current;

      if (id === 'primary') {
        const primaryPatch: Partial<UserSettings> = {};
        if (patch.time24) primaryPatch.wakeTime24 = patch.time24;
        if (patch.enabled !== undefined) primaryPatch.alarmEnabled = patch.enabled;
        if (patch.weekdays) {
          primaryPatch.alarmWeekdays =
            patch.weekdays.length > 0 ? patch.weekdays : [0, 1, 2, 3, 4, 5, 6];
        }
        updateSettings(primaryPatch);
        return;
      }

      updateSettings({
        extraAlarms: current.extraAlarms.map((alarm) =>
          alarm.id === id ? { ...alarm, ...patch } : alarm
        ),
      });
    },
    [updateSettings]
  );

  const deleteAlarm = useCallback(
    (id: string) => {
      if (id === 'primary') return;
      const current = settingsRef.current;
      updateSettings({ extraAlarms: current.extraAlarms.filter((alarm) => alarm.id !== id) });
      notify('Alarm deleted.', 'info');
    },
    [updateSettings, notify]
  );

  /* --------------------------- phase advance --------------------------- */

  useEffect(() => {
    const run = () => {
      const plan = settingsRef.current.phasePlan;
      if (!plan?.active) return;

      const outcome = applyDuePhaseStep(settingsRef.current.wakeTime24, plan);
      if (outcome.changed) {
        updateSettings({ wakeTime24: outcome.nextSettingsTime24, phasePlan: outcome.plan });
        notify(`${outcome.reason} Wake time is now ${outcome.nextSettingsTime24}.`, 'success');
      } else if (outcome.plan.completed && !plan.completed) {
        updateSettings({ phasePlan: outcome.plan });
        notify('Phase plan complete — your new wake time is now the default.', 'success');
      }
    };

    run();
    // A minute is plenty: a step is due on a day boundary, not a tick.
    const timer = window.setInterval(run, 60_000);
    return () => window.clearInterval(timer);
  }, [updateSettings, notify]);

  const phasePlan = settings.phasePlan ?? DEFAULT_PHASE_PLAN;

  const phaseProgress = useMemo(
    () => computePhaseProgress(phasePlan, settings.wakeTime24),
    [phasePlan, settings.wakeTime24]
  );

  const phaseAdherence = useMemo(
    () => computePhaseAdherence(sessions, phasePlan.targetTime24, phasePlan.startedAtIso),
    [sessions, phasePlan.targetTime24, phasePlan.startedAtIso]
  );

  const phasePlanPreview = useCallback(
    (targetTime24: string) =>
      buildPhaseSteps(
        settingsRef.current.wakeTime24,
        targetTime24,
        settingsRef.current.phasePlan?.stepMinutes ?? 15,
        settingsRef.current.phasePlan?.everyDays ?? 3
      ),
    []
  );

  const startPhasePlan = useCallback(
    (targetTime24: string) => {
      const now = new Date();
      updateSettings({
        phasePlan: {
          active: true,
          completed: false,
          targetTime24,
          stepMinutes: 15,
          everyDays: 3,
          startedAtIso: now.toISOString(),
          lastStepAtIso: now.toISOString(),
          stepsApplied: 0,
        },
      });
      notify('Phase plan started. The first step lands in 3 days.', 'success');
    },
    [updateSettings, notify]
  );

  const togglePhasePlanPaused = useCallback(() => {
    const plan = settingsRef.current.phasePlan;
    if (!plan?.active) return;
    updateSettings({ phasePlan: { ...plan, active: false } });
    notify('Phase plan paused. Your current wake time is unchanged.', 'info');
  }, [updateSettings, notify]);

  const cancelPhasePlan = useCallback(() => {
    updateSettings({ phasePlan: { ...DEFAULT_PHASE_PLAN } });
    notify('Phase plan cancelled. Your wake time stays where it is.', 'info');
  }, [updateSettings, notify]);

  const suggestPhaseTarget = useCallback(() => suggestTarget(settingsRef.current.wakeTime24), []);

  const getSecondsUntilRing = useCallback(() => alarmService.getSecondsUntilRing(), []);

  const nextAlarmLabel = useMemo(() => {
    if (alarmStatus.phase === 'ringing') return 'Ringing now';
    if (alarmStatus.deadlineAt) return formatTimestampTo12Hour(alarmStatus.deadlineAt);
    if (!settings.alarmEnabled) return 'Alarm off';
    return formatTimestampTo12Hour(
      computeNextDeadline(new Date(), settings.wakeTime24, settings.alarmWeekdays)
    );
  }, [settings.alarmEnabled, settings.wakeTime24, settings.alarmWeekdays, alarmStatus]);

  const latestSession = sessions.length > 0 ? sessions[0] : null;
  const snoozesRemaining = Math.max(0, settings.maxSnoozes - alarmStatus.snoozesUsed);

  return (
    <SleepEngineContext.Provider
      value={{
        settings,
        updateSettings,
        resetAllData,
        exportData,
        importData,

        activeTab,
        setActiveTab,

        bedtimeOptions,
        wakeWindowFormatted,
        selectedCyclesCard,
        setSelectedCyclesCard,
        selectedBedtime,

        alarmStatus,
        getSecondsUntilRing,
        alarmCapabilities,
        nextAlarmLabel,
        refreshAlarmCapabilities,
        armAlarm,
        disarmAlarm,
        runReliabilityTest,
        openSystemSettings,

        alarms,
        addAlarm,
        updateAlarm,
        deleteAlarm,

        phasePlan,
        phaseProgress,
        phaseAdherence,
        phasePlanPreview,
        startPhasePlan,
        togglePhasePlanPaused,
        cancelPhasePlan,
        suggestPhaseTarget,

        isSessionActive,
        sensorStatus,
        telemetry,
        currentStage,
        startSession,
        stopSession,
        simulateWake,
        setSensorMode,
        startNap,

        isWakeGateOpen,
        isSunriseOpen,
        openSunrise,
        closeSunrise,
        wakeReason,
        wakeElapsedSeconds,
        wakeStageAt,
        completeWakeCheckIn,
        logMorningCheckIn,
        snoozeWakeAlarm,
        snoozesRemaining,
        morningSummary,
        closeMorningSummary,

        activeSoundscape,
        customTrackName,
        toggleSoundscape,
        loadCustomSoundscapeFile,
        soundscapeRemainingSec,
        setSoundscapeTimerOption,
        selectedAlarmProfile: settings.selectedAlarmProfile as AlarmProfileId,
        setSelectedAlarmProfile,
        alarmOutputMode: settings.alarmOutputMode,
        setAlarmOutputMode,
        swapAlarmOutputMode,
        updateAudioVolume: updateAudioVolume,

        calibrationHistory,
        wakeQuality,
        watchNights,
        sessions,
        latestSession,
        lastCalibration,
        refreshHistory,
        deleteNight,

        healthConnectSupported,
        healthStatus,
        refreshHealthStatus,
        connectHealthConnect,
        sendNightToHealthConnect,

        isHelpTourOpen,
        openHelpTour: () => setIsHelpTourOpen(true),
        closeHelpTour,
        acceptDisclaimer,
        storageError,
        clearStorageError: () => setStorageError(null),
        toast,
        notify,
        dismissToast,
      }}
    >
      {children}
    </SleepEngineContext.Provider>
  );
};

export function useSleepEngine(): SleepEngineContextValue {
  const context = useContext(SleepEngineContext);
  if (!context) throw new Error('useSleepEngine must be used inside a SleepEngineProvider');
  return context;
}
