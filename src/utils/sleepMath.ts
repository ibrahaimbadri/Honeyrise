/**
 * Honeyrise — time and calibration maths.
 *
 * This is the single implementation of the reverse-bedtime formula and of the
 * morning calibration model. (The previous codebase had two of each, with
 * different rounding and different inertia thresholds.)
 */

import type { SleepEpoch } from './sensorMath.ts';

export interface BedtimeOption {
  cycles: 4 | 5 | 6;
  label: 'Optimal' | 'Recovery' | 'Minimum';
  description: string;
  bedtime12: string;
  bedtime24: string;
  windDown12: string;
  totalSleepMinutes: number;
  totalInBedMinutes: number;
  durationFormatted: string;
}

export type InertiaClass = 'Minimal Inertia' | 'Moderate Inertia' | 'High Sleep Inertia';

export interface CalibrationRecord {
  night: number;
  dateLabel: string;
  estimatedCycleMinutes: number;
  estimatedLatencyMinutes: number;
  alertnessScore: number;
  pvtMedianMs: number;
  pvtLapses: number;
  stageAtWake: 'Light Sleep' | 'REM' | 'Deep Slow-Wave' | 'Awake';
  inertia: InertiaClass;
  /** Minutes from falling asleep to waking. Absent on check-ins without a tracked night. */
  sleepMinutes?: number;
  /** When this check-in happened; used to pair it with a watch's record of the same night. */
  wakeAtMs?: number;
  /** Minutes asleep according to a watch (read through Health Connect), when one recorded this night. */
  watchSleepMinutes?: number;
}

export interface MorningCalibrationInput {
  wakeTimestampIso: string;
  stageAtWake: CalibrationRecord['stageAtWake'];
  alertnessScore: number;
  /** Median of valid PVT trials. 0 when the test was skipped. */
  pvtMedianMs: number;
  pvtLapses: number;
  measuredLatencyMinutes: number | null;
  cycleEstimateMinutes: number | null;
  cycleEstimateConfidence: number;
}

export interface CalibrationOutcome {
  nextCycleMinutes: number;
  nextLatencyMinutes: number;
  inertia: InertiaClass;
  /** 0..100 subjective-objective blend, for the UI gauge only. */
  inertiaScore: number;
  confidencePercent: number;
  cycleDeltaMinutes: number;
  latencyDeltaMinutes: number;
  summary: string;
}

export const CYCLE_RANGE = { min: 60, max: 130 } as const;
export const LATENCY_RANGE = { min: 0, max: 90 } as const;

/* ------------------------------------------------------------------ */
/* Time formatting                                                     */
/* ------------------------------------------------------------------ */

export function parseTime24ToMinutes(time24: string): number {
  const parts = String(time24).trim().split(':');
  if (parts.length !== 2) return 390;
  const hours = Number(parts[0]);
  const minutes = Number(parts[1]);
  if (!Number.isInteger(hours) || !Number.isInteger(minutes)) return 390;
  if (hours < 0 || hours > 23 || minutes < 0 || minutes > 59) return 390;
  return hours * 60 + minutes;
}

// ponytail: one module-level switch instead of threading a format option through
// every caller; the provider sets it from settings before anything renders.
let use24Hour = false;
export function setUse24Hour(value: boolean): void {
  use24Hour = value;
}

export function formatMinutesTo12Hour(totalMinutes: number, padHour = false): string {
  if (use24Hour) return formatMinutesTo24Hour(totalMinutes);
  const wrapped = ((Math.round(totalMinutes) % 1440) + 1440) % 1440;
  const hours24 = Math.floor(wrapped / 60);
  const mins = wrapped % 60;
  const period = hours24 >= 12 ? 'PM' : 'AM';
  const hours12 = hours24 % 12 === 0 ? 12 : hours24 % 12;
  const hourStr = padHour ? String(hours12).padStart(2, '0') : String(hours12);
  return `${hourStr}:${String(mins).padStart(2, '0')} ${period}`;
}

export function formatMinutesTo24Hour(totalMinutes: number): string {
  const wrapped = ((Math.round(totalMinutes) % 1440) + 1440) % 1440;
  return `${String(Math.floor(wrapped / 60)).padStart(2, '0')}:${String(wrapped % 60).padStart(2, '0')}`;
}

/**
 * Formats an absolute epoch-ms timestamp in the device's LOCAL timezone.
 * The previous code did `formatMinutesTo12Hour(ms / 60000)`, which silently
 * produced UTC clock times (off by the timezone offset).
 */
export function formatTimestampTo12Hour(timestampMs: number): string {
  const date = new Date(timestampMs);
  return formatMinutesTo12Hour(date.getHours() * 60 + date.getMinutes());
}

export function formatDurationMinutes(minutes: number): string {
  const safe = Math.max(0, Math.round(minutes));
  return `${Math.floor(safe / 60)}h ${String(safe % 60).padStart(2, '0')}m`;
}

export function formatClockDuration(totalSeconds: number): string {
  const safe = Math.max(0, Math.round(totalSeconds));
  const hours = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = safe % 60;
  if (hours > 0) {
    return `${hours}h ${String(mins).padStart(2, '0')}m`;
  }
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export function formatSmartWakeWindow(
  wakeTime24: string,
  windowMinutes: 20 | 30
): { start12: string; end12: string; rangeLabel: string } {
  const endMins = parseTime24ToMinutes(wakeTime24);
  const startMins = endMins - windowMinutes;
  const start12 = formatMinutesTo12Hour(startMins, true);
  const end12 = formatMinutesTo12Hour(endMins, true);
  return { start12, end12, rangeLabel: `${start12} – ${end12}` };
}

/* ------------------------------------------------------------------ */
/* Alarm occurrence maths (pure, so it can be tested without a device)  */
/* ------------------------------------------------------------------ */

/**
 * Next occurrence of `wakeTime24` on one of `weekdays`, at least 60 s in the
 * future. An empty weekday list means every day. Handles midnight wrap and DST
 * because it works with local Date components rather than minute arithmetic.
 */
export function computeNextDeadline(
  now: Date,
  wakeTime24: string,
  weekdays: number[]
): number {
  const targetMinutes = parseTime24ToMinutes(wakeTime24);
  const allowed = weekdays.length > 0 ? new Set(weekdays) : new Set([0, 1, 2, 3, 4, 5, 6]);
  const nowMs = now.getTime();

  for (let offset = 0; offset <= 7; offset++) {
    const candidate = new Date(now);
    candidate.setDate(now.getDate() + offset);
    candidate.setHours(Math.floor(targetMinutes / 60), targetMinutes % 60, 0, 0);

    if (!allowed.has(candidate.getDay())) continue;
    if (candidate.getTime() < nowMs + 60_000) continue;
    return candidate.getTime();
  }

  const fallback = new Date(now);
  fallback.setDate(now.getDate() + 1);
  fallback.setHours(Math.floor(targetMinutes / 60), targetMinutes % 60, 0, 0);
  return fallback.getTime();
}

/* ------------------------------------------------------------------ */
/* Reverse bedtime calculator                                          */
/* ------------------------------------------------------------------ */

/**
 * Bedtime(N) = WakeTime - (N * personalCycle) - onsetLatency
 * Returns 5 cycles (optimal), 6 (recovery) and 4 (minimum).
 */
export function calculateOptimalBedtimes(
  wakeTime24: string,
  cycleMinutes: number,
  latencyMinutes: number
): BedtimeOption[] {
  const wakeMins = parseTime24ToMinutes(wakeTime24);
  const safeCycle = Math.min(CYCLE_RANGE.max, Math.max(CYCLE_RANGE.min, cycleMinutes));
  const safeLatency = Math.min(LATENCY_RANGE.max, Math.max(LATENCY_RANGE.min, latencyMinutes));

  const configs: Array<Pick<BedtimeOption, 'cycles' | 'label' | 'description'>> = [
    {
      cycles: 5,
      label: 'Optimal',
      description: 'Balanced slow-wave restoration and full REM consolidation',
    },
    {
      cycles: 6,
      label: 'Recovery',
      description: 'Extended recovery after high cognitive or physical load',
    },
    {
      cycles: 4,
      label: 'Minimum',
      description: 'Core slow-wave preservation on a compressed schedule',
    },
  ];

  return configs.map((config) => {
    const totalSleepMinutes = Math.round(config.cycles * safeCycle);
    const totalInBedMinutes = totalSleepMinutes + Math.round(safeLatency);
    const bedtimeMins = wakeMins - totalInBedMinutes;
    const windDownMins = bedtimeMins - 45;

    return {
      cycles: config.cycles,
      label: config.label,
      description: config.description,
      bedtime12: formatMinutesTo12Hour(bedtimeMins, false),
      bedtime24: formatMinutesTo24Hour(bedtimeMins),
      windDown12: formatMinutesTo12Hour(windDownMins, false),
      totalSleepMinutes,
      totalInBedMinutes,
      durationFormatted: formatDurationMinutes(totalSleepMinutes),
    };
  });
}

/* ------------------------------------------------------------------ */
/* Inertia scoring                                                     */
/* ------------------------------------------------------------------ */

/**
 * Objective + subjective blend. Thresholds come from the PVT literature:
 * median RT > 340 ms or >= 2 lapses (>500 ms) is a meaningful inertia signal;
 * 280-340 ms / 1 lapse is borderline.
 */
export function scoreInertia(
  alertnessScore: number,
  pvtMedianMs: number,
  pvtLapses: number
): { inertia: InertiaClass; inertiaScore: number } {
  const alertness = Math.min(5, Math.max(1, Math.round(alertnessScore)));
  const hasPvt = pvtMedianMs > 0;

  let objective = 0; // 0..100, higher = more inertia
  if (hasPvt) {
    const reactionComponent = Math.min(100, Math.max(0, ((pvtMedianMs - 200) / 220) * 100));
    const lapseComponent = Math.min(100, pvtLapses * 30);
    objective = reactionComponent * 0.75 + lapseComponent * 0.25;
  }
  const subjective = ((5 - alertness) / 4) * 100;

  const blended = hasPvt ? objective * 0.6 + subjective * 0.4 : subjective;
  const inertiaScore = Math.round(Math.min(100, Math.max(0, blended)));

  let inertia: InertiaClass = 'Minimal Inertia';
  if (hasPvt && (pvtMedianMs > 340 || pvtLapses >= 2)) inertia = 'High Sleep Inertia';
  else if (hasPvt && (pvtMedianMs > 280 || pvtLapses >= 1)) inertia = 'Moderate Inertia';
  else if (!hasPvt && alertness <= 2) inertia = 'High Sleep Inertia';
  else if (!hasPvt && alertness === 3) inertia = 'Moderate Inertia';

  return { inertia, inertiaScore };
}

/* ------------------------------------------------------------------ */
/* Cycle length estimation from a night's hypnogram                    */
/* ------------------------------------------------------------------ */

export interface CycleEstimate {
  minutes: number | null;
  confidence: number;
  intervals: number[];
  reason: string;
}

/**
 * Estimates the ultradian period from the intervals between successive REM
 * onsets — the standard visual way to segment a hypnogram without hand scoring.
 *
 * REM-only is deliberate: counting Deep onsets as well produces half-cycle
 * intervals (Deep→REM is roughly 30 min), which previously made any estimate
 * meaningless. Returns `minutes: null` when there is not enough signal; callers
 * must then leave the cycle estimate unchanged rather than invent a nudge.
 */
export function estimateCycleFromEpochs(epochs: SleepEpoch[]): CycleEstimate {
  if (epochs.length < 60) {
    return { minutes: null, confidence: 0, intervals: [], reason: 'Night too short to fit cycles.' };
  }

  // One REM period is often scored as several short bouts (a single light
  // minute splits it). Onsets within 30 min of the period's start belong to the
  // same period; counting each bout made every interval too short to use.
  const remOnsets: number[] = [];
  for (let index = 1; index < epochs.length; index++) {
    if (epochs[index].stage === 'REM' && epochs[index - 1].stage !== 'REM') {
      const last = remOnsets[remOnsets.length - 1];
      if (last === undefined || index - last >= 30) remOnsets.push(index);
    }
  }

  // Two periods give one interval: a weak estimate, which the low confidence
  // (count factor 0.25) turns into a very small EMA step.
  if (remOnsets.length < 2) {
    return {
      minutes: null,
      confidence: 0,
      intervals: [],
      reason: 'Fewer than two REM periods were detected, so no cycle period could be fitted.',
    };
  }

  const intervals: number[] = [];
  for (let index = 1; index < remOnsets.length; index++) {
    const gap = remOnsets[index] - remOnsets[index - 1];
    if (gap >= 45 && gap <= 140) intervals.push(gap);
  }

  if (intervals.length < 1) {
    return {
      minutes: null,
      confidence: 0,
      intervals,
      reason: 'Cycle boundaries were too irregular to fit a period.',
    };
  }

  const sorted = [...intervals].sort((a, b) => a - b);
  const median =
    sorted.length % 2 === 0
      ? (sorted[sorted.length / 2 - 1] + sorted[sorted.length / 2]) / 2
      : sorted[Math.floor(sorted.length / 2)];

  const spread =
    intervals.reduce((acc, value) => acc + Math.abs(value - median), 0) / intervals.length;
  const countFactor = Math.min(1, intervals.length / 4);
  const spreadFactor = Math.max(0, 1 - spread / 30);
  const confidence = Number(Math.max(0, Math.min(1, countFactor * (0.5 + 0.5 * spreadFactor))).toFixed(2));

  return {
    minutes: Number(median.toFixed(1)),
    confidence,
    intervals,
    reason:
      confidence >= 0.35
        ? `Fitted from ${intervals.length} cycle intervals (median ${median.toFixed(1)} min).`
        : 'Cycle intervals were inconsistent — the estimate is weighted down.',
  };
}

/* ------------------------------------------------------------------ */
/* Calibration update (single model, no rounding fixed-point)           */
/* ------------------------------------------------------------------ */

/**
 * Updates latency and cycle length from one night.
 *
 * Deliberate design choices:
 *  - The stored values are floats. Rounding happens only for display, so a
 *    0.3-minute correction is no longer swallowed by `Math.round`.
 *  - Cycle length only moves when the night produced a usable estimate; we do
 *    not "nudge" it from a subjective rating, which previously produced a
 *    one-way ratchet toward the lower bound.
 *  - Latency always moves when a measured onset exists (spec section 2.2).
 */
export function computeCalibration(
  currentCycleMinutes: number,
  currentLatencyMinutes: number,
  input: MorningCalibrationInput
): CalibrationOutcome {
  const { inertia, inertiaScore } = scoreInertia(
    input.alertnessScore,
    input.pvtMedianMs,
    input.pvtLapses
  );

  // --- Latency: EMA alpha = 0.2 per spec.
  let nextLatencyMinutes = currentLatencyMinutes;
  let latencyDeltaMinutes = 0;
  if (
    input.measuredLatencyMinutes !== null &&
    Number.isFinite(input.measuredLatencyMinutes) &&
    input.measuredLatencyMinutes >= 1
  ) {
    const alpha = 0.2;
    const blended = (1 - alpha) * currentLatencyMinutes + alpha * input.measuredLatencyMinutes;
    nextLatencyMinutes = Number(Math.max(LATENCY_RANGE.min, Math.min(LATENCY_RANGE.max, blended)).toFixed(2));
    latencyDeltaMinutes = Number((nextLatencyMinutes - currentLatencyMinutes).toFixed(2));
  }

  // --- Cycle length: only from a fitted estimate, weighted by confidence.
  const nextCycleMinutes = blendCycle(currentCycleMinutes, input.cycleEstimateMinutes, input.cycleEstimateConfidence);
  const cycleDeltaMinutes = Number((nextCycleMinutes - currentCycleMinutes).toFixed(2));

  // --- Confidence in the *model*, shown to the user.
  const estimateConfidence = Math.round(input.cycleEstimateConfidence * 70);
  // The reaction test does not feed the cycle estimate, so it must not raise
  // the confidence shown for it.
  const pvtConfidence = 0;
  const alertnessConfidence = 10;
  const confidencePercent = Math.min(98, estimateConfidence + pvtConfidence + alertnessConfidence);

  const summary = buildSummary(cycleDeltaMinutes, latencyDeltaMinutes, input, inertia);

  return {
    nextCycleMinutes,
    nextLatencyMinutes,
    inertia,
    inertiaScore,
    confidencePercent,
    cycleDeltaMinutes,
    latencyDeltaMinutes,
    summary,
  };
}

/** Moves the cycle length a small, confidence-weighted step toward one night's estimate; unchanged without one. */
export function blendCycle(current: number, estimateMinutes: number | null, confidence: number): number {
  if (estimateMinutes === null || confidence < 0.35) return current;
  const alpha = 0.15 * Math.max(0.3, confidence);
  const blended = (1 - alpha) * current + alpha * estimateMinutes;
  return Number(Math.max(CYCLE_RANGE.min, Math.min(CYCLE_RANGE.max, blended)).toFixed(2));
}

function buildSummary(
  cycleDelta: number,
  latencyDelta: number,
  input: MorningCalibrationInput,
  inertia: InertiaClass
): string {
  const parts: string[] = [];
  if (Math.abs(latencyDelta) >= 0.1) {
    parts.push(`Fall-asleep time adjusted by ${latencyDelta > 0 ? '+' : ''}${latencyDelta.toFixed(1)} min.`);
  }
  if (Math.abs(cycleDelta) >= 0.1) {
    parts.push(`Cycle length adjusted by ${cycleDelta > 0 ? '+' : ''}${cycleDelta.toFixed(1)} min.`);
  }
  if (parts.length === 0) {
    if (input.cycleEstimateMinutes === null) {
      parts.push('Cycle length held steady — this night did not contain enough clean cycles to fit a period.');
    } else {
      parts.push('Parameters held steady — last night matched your current model.');
    }
  }
  if (inertia === 'High Sleep Inertia') {
    parts.push('You woke with high inertia, so the next bedtime is scheduled at a cycle boundary.');
  }
  return parts.join(' ');
}
