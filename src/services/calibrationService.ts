/**
 * Morning calibration: turns one night + the morning check-in into updated
 * personal parameters. This is the ONLY place that writes calibration state.
 */

import { blendCycle, computeCalibration, estimateCycleFromEpochs } from '../utils/sleepMath.ts';
import type { CalibrationOutcome, CalibrationRecord, CycleEstimate } from '../utils/sleepMath.ts';
import type { SleepSessionSummary } from '../utils/sensorMath.ts';
import { getCalibrationHistory, getSettings, saveCalibrationHistory, saveSettings } from './storageService.ts';
import type { UserSettings } from './storageService.ts';
import type { PvtResult } from './pvt.ts';

export interface CalibrationRequest {
  settings: UserSettings;
  session: SleepSessionSummary | null;
  alertnessScore: number;
  pvt: PvtResult | null;
  stageAtWake: CalibrationRecord['stageAtWake'];
}

export interface CalibrationResult {
  outcome: CalibrationOutcome;
  record: CalibrationRecord;
  settings: UserSettings;
  cycleEstimate: CycleEstimate;
  persisted: boolean;
  persistError?: string;
}

/** Share of the night's sleep the watch must cover before its REM periods are trusted for cycle length. */
const MIN_HR_COVERAGE = 0.8;

/**
 * Cycle length from the gaps between REM periods, but only on nights watch heart rate re-scored:
 * a phone alone cannot detect REM reliably (see research/sleep_model), so phone-only nights hold it steady.
 */
export function cycleEstimateFor(session: SleepSessionSummary | null): CycleEstimate {
  const asleep = session ? session.timeInLightMinutes + session.timeInDeepMinutes + session.timeInRemMinutes : 0;
  const covered = session?.watch?.sleepMinutesWithHr ?? 0;
  if (!session || asleep === 0 || covered < MIN_HR_COVERAGE * asleep) {
    return {
      minutes: null,
      confidence: 0,
      intervals: [],
      reason: 'Cycle length only learns from nights with watch heart rate for most of your sleep.',
    };
  }
  return estimateCycleFromEpochs(session.epochs);
}

/**
 * A night re-scored after the morning (Health Connect heart rate synced late) still teaches cycle length.
 * Returns the saved settings when the cycle moved, otherwise null.
 * ponytail: only the setting moves; that morning's history entry keeps the value it showed then.
 */
export function learnCycleFromLateNight(session: SleepSessionSummary): UserSettings | null {
  const estimate = cycleEstimateFor(session);
  const settings = getSettings();
  const next = blendCycle(settings.personalCycleMinutes, estimate.minutes, estimate.confidence);
  if (next === settings.personalCycleMinutes || !saveSettings({ personalCycleMinutes: next }).ok) return null;
  return getSettings();
}

export function applyMorningCalibration(request: CalibrationRequest): CalibrationResult {
  const { settings, session, alertnessScore, pvt, stageAtWake } = request;

  // A latency measurement is only trustworthy if the night actually slept.
  const measurableLatency =
    session && session.epochs.length >= 20 && session.latencyMinutes > 0
      ? session.latencyMinutes
      : null;

  const cycleEstimate = cycleEstimateFor(session);

  const outcome = computeCalibration(settings.personalCycleMinutes, settings.sleepLatencyMinutes, {
    wakeTimestampIso: new Date().toISOString(),
    stageAtWake,
    alertnessScore,
    pvtMedianMs: pvt?.medianMs ?? 0,
    pvtLapses: pvt?.lapses ?? 0,
    measuredLatencyMinutes: measurableLatency,
    cycleEstimateMinutes: cycleEstimate.minutes,
    cycleEstimateConfidence: cycleEstimate.confidence,
  });

  const history = getCalibrationHistory();
  const nightNumber = history.length > 0 ? history[history.length - 1].night + 1 : 1;

  const record: CalibrationRecord = {
    night: nightNumber,
    dateLabel: new Date().toLocaleDateString(undefined, { month: 'short', day: 'numeric' }),
    estimatedCycleMinutes: Number(outcome.nextCycleMinutes.toFixed(2)),
    estimatedLatencyMinutes: Number(outcome.nextLatencyMinutes.toFixed(2)),
    alertnessScore,
    pvtMedianMs: pvt?.medianMs ?? 0,
    pvtLapses: pvt?.lapses ?? 0,
    stageAtWake,
    inertia: outcome.inertia,
    wakeAtMs: Date.now(),
    // What the app learns from: how long this night was, next to how the morning felt.
    ...(session && session.epochs.length >= 20
      ? { sleepMinutes: Math.max(0, session.totalDurationMinutes - session.latencyMinutes) }
      : {}),
  };

  const nextSettings: UserSettings = {
    ...settings,
    personalCycleMinutes: Number(outcome.nextCycleMinutes.toFixed(2)),
    sleepLatencyMinutes: Number(outcome.nextLatencyMinutes.toFixed(2)),
  };

  const settingsWrite = saveSettings(nextSettings);
  const historyWrite = saveCalibrationHistory([...history, record]);

  return {
    outcome,
    record,
    settings: nextSettings,
    cycleEstimate,
    persisted: settingsWrite.ok && historyWrite.ok,
    persistError: settingsWrite.ok ? undefined : settingsWrite.error,
  };
}
