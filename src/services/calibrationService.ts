/**
 * Morning calibration: turns one night + the morning check-in into updated
 * personal parameters. This is the ONLY place that writes calibration state.
 */

import { computeCalibration } from '../utils/sleepMath.ts';
import type { CalibrationOutcome, CalibrationRecord, CycleEstimate } from '../utils/sleepMath.ts';
import type { SleepSessionSummary } from '../utils/sensorMath.ts';
import { getCalibrationHistory, saveCalibrationHistory, saveSettings } from './storageService.ts';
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

export function applyMorningCalibration(request: CalibrationRequest): CalibrationResult {
  const { settings, session, alertnessScore, pvt, stageAtWake } = request;

  // A latency measurement is only trustworthy if the night actually slept.
  const measurableLatency =
    session && session.epochs.length >= 20 && session.latencyMinutes > 0
      ? session.latencyMinutes
      : null;

  // Cycle length used to be fitted from the gaps between detected REM periods.
  // A phone cannot detect REM reliably (see research/sleep_model), so that fit
  // was noise. The value now only changes when the user moves the slider.
  const cycleEstimate: CycleEstimate = {
    minutes: null,
    confidence: 0,
    intervals: [],
    reason: 'Cycle length is set by you (90 minutes by default). It is not estimated from the night.',
  };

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
