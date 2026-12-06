/**
 * End-of-night refinement of stage labels with wrist heart rate (Noise / IDO watch, a reading every ~5 s).
 *
 * Physiology it leans on (well established, but the thresholds below are heuristics, not a validated model):
 *  - Wake and arousals: heart rate surges 10–20 bpm above the surrounding sleep level.
 *  - Deep (N3) sleep: the lowest and steadiest heart rate of the night.
 *  - REM sleep: heart rate at or above the sleep level and irregular, while the body is still (muscle atonia).
 *  - REM is rare in the first hour of sleep.
 * "Sleep level" is a rolling 61-minute median, so a slow drift across the night is not read as an arousal.
 *
 * Like the actigraphy pass, this runs once on a finished night. It never decides the live alarm.
 * Minutes without a watch reading are left to the phone classifier and reported as not worn.
 */
import { summarizeSleepSession } from '../utils/sensorMath.ts';
import type { SleepEpoch, SleepSessionSummary, SleepStageType, WatchNightSummary } from '../utils/sensorMath.ts';

// Tuning knobs, deliberately named (hardware and people differ; adjust from real nights, not guesses).
export const HR_STAGING = {
  /** Rolling sleep-level window, minutes each side. */
  levelHalfWindow: 30,
  /** Minute-average above the sleep level for 2+ consecutive minutes = awake (a ~15 s arousal surge averages to less). */
  wakeRise: 8,
  /** Minute-average above the sleep level for a single minute = awake. */
  wakeSpike: 12,
  /**
   * Deep / REM use night-relative cut-offs on 5-minute smoothed features, because one person's
   * "steady" is another's "variable" (2026-11-23 night: 5-min SD median 3.2 bpm, rises rarely past +9).
   * Deep: smoothed rise AND variability both at or below this percentile of the night's sleep minutes.
   */
  deepPercentile: 0.35,
  /** REM: smoothed rise AND variability both at or above this percentile. */
  remPercentile: 0.6,
  /** Floors so a flat night is not forced into stages: REM needs at least this 5-min SD (bpm) ... */
  remMinSd: 2.5,
  /** ... and Deep at most this one. */
  deepMaxSd: 3,
  /** Deep and REM need this many consecutive qualifying minutes (one non-qualifying minute is bridged). */
  minRun: 5,
  /** No REM within this many minutes of falling asleep. */
  remGuardMinutes: 60,
  /** Movement index above which the body is not "still" (phone movement, 0..1). */
  stillMovement: 0.15,
  /** A minute needs this many watch readings to count (real-time mode gives ~10). */
  minReadings: 3,
} as const;

export interface HeartRateRefinement {
  epochs: SleepEpoch[];
  applied: boolean;
  reason: string;
  /** Minutes inside the recording with too few watch readings (watch off the wrist, or not measuring). */
  notWornMinutes: number;
  /** Minutes whose label changed, by new label. */
  changed: { awake: number; deep: number; rem: number; light: number };
  /** Lowest 5-minute average heart rate while asleep: a resting-heart-rate estimate for the night. */
  sleepingLowBpm: number | null;
  avgBpm: number | null;
  /** Average of the first 15 worn minutes: the bedtime level heart rate settles down from. */
  settleBpm?: number | null;
  firstHalfBpm?: number | null;
  secondHalfBpm?: number | null;
  /** Where in the recording the lowest 5 minutes fell, 0 = start, 1 = end. */
  lowAtFraction?: number | null;
  /** Wake episodes the heart rate added (surges the phone did not see). */
  surges?: number;
  sleepMinutesWithHr?: number;
}

const median = (v: number[]) => {
  const s = [...v].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const sd = (v: number[]) => {
  const mean = v.reduce((a, b) => a + b, 0) / v.length;
  return Math.sqrt(v.reduce((a, b) => a + (b - mean) ** 2, 0) / v.length);
};
const asleep = (s: SleepStageType) => s !== 'Awake' && s !== 'Sleep Latency';

/**
 * @param hr [unix seconds, bpm] pairs from the watch, ascending.
 * Epoch `timestamp` is the END of its minute (as written by the stage engine).
 */
export function refineStagesWithHeartRate(
  epochs: SleepEpoch[],
  hr: Array<[number, number]>,
  { minReadings = HR_STAGING.minReadings }: { minReadings?: number } = {}
): HeartRateRefinement {
  const none = (reason: string): HeartRateRefinement => ({
    epochs, applied: false, reason, notWornMinutes: 0,
    changed: { awake: 0, deep: 0, rem: 0, light: 0 }, sleepingLowBpm: null, avgBpm: null,
  });
  if (epochs.length < 30) return none('Night too short for heart-rate scoring.');
  if (hr.length < 60) return none('Too few watch heart-rate readings this night.');

  // Readings per epoch (two-pointer walk; both lists are time-ordered).
  const perEpoch: number[][] = epochs.map(() => []);
  let j = 0;
  for (let i = 0; i < epochs.length; i++) {
    const end = epochs[i].timestamp / 1000;
    const start = end - 60;
    while (j < hr.length && hr[j][0] < start) j++;
    let k = j;
    while (k < hr.length && hr[k][0] < end) perEpoch[i].push(hr[k++][1]);
  }
  const worn = perEpoch.map((v) => v.length >= minReadings);
  const bpm = perEpoch.map((v, i) => (worn[i] ? v.reduce((a, b) => a + b, 0) / v.length : NaN));

  // Not worn only counts inside the recording, not before the watch connected or after it stopped.
  const first = worn.indexOf(true);
  const last = worn.lastIndexOf(true);
  if (first < 0) return none('The watch gave no usable readings during this night.');
  let notWornMinutes = 0;
  for (let i = first; i <= last; i++) if (!worn[i]) notWornMinutes++;

  const level = epochs.map((_, i) => {
    const w: number[] = [];
    for (let x = Math.max(0, i - HR_STAGING.levelHalfWindow); x <= Math.min(epochs.length - 1, i + HR_STAGING.levelHalfWindow); x++) {
      if (worn[x]) w.push(bpm[x]);
    }
    return w.length ? median(w) : NaN;
  });
  const spread = epochs.map((_, i) => {
    const w: number[] = [];
    for (let x = Math.max(0, i - 2); x <= Math.min(epochs.length - 1, i + 2); x++) w.push(...perEpoch[x]);
    return w.length >= minReadings * 3 ? sd(w) : NaN;
  });
  const rise = bpm.map((b, i) => b - level[i]);
  const still = (i: number) => epochs[i].movementIntensity <= HR_STAGING.stillMovement;

  const out = epochs.map((e) => ({ ...e }));
  const changed = { awake: 0, deep: 0, rem: 0, light: 0 };
  const set = (i: number, stage: SleepStageType) => {
    if (out[i].stage === stage) return;
    out[i].stage = stage;
    if (stage === 'Awake') changed.awake++;
    else if (stage === 'Deep Slow-Wave') changed.deep++;
    else if (stage === 'REM') changed.rem++;
    else changed.light++;
  };

  // 1. Awake from heart-rate surges. 'Sleep Latency' is left alone (the pre-sleep period, as in actigraphy).
  for (let i = 0; i < out.length; i++) {
    if (!worn[i] || out[i].stage === 'Sleep Latency') continue;
    const sustained = rise[i] >= HR_STAGING.wakeRise && ((i > 0 && rise[i - 1] >= HR_STAGING.wakeRise) || rise[i + 1] >= HR_STAGING.wakeRise);
    if (rise[i] >= HR_STAGING.wakeSpike || sustained) set(i, 'Awake');
  }

  // 2. Deep and REM from runs of qualifying minutes, only where the phone said some kind of sleep.
  const onset = out.findIndex((e) => asleep(e.stage));
  const sleepingStill = (i: number) => worn[i] && asleep(out[i].stage) && still(i) && !Number.isNaN(spread[i]);
  const smooth = rise.map((_, i) => {
    const w: number[] = [];
    for (let x = Math.max(0, i - 2); x <= Math.min(out.length - 1, i + 2); x++) if (worn[x]) w.push(rise[x]);
    return w.length ? w.reduce((a, b) => a + b, 0) / w.length : NaN;
  });
  const pool = out.flatMap((_, i) => (sleepingStill(i) ? [i] : []));
  const pct = (v: number[], p: number) => [...v].sort((a, b) => a - b)[Math.floor(p * (v.length - 1))];
  const riseOf = pool.map((i) => smooth[i]);
  const sdOf = pool.map((i) => spread[i]);
  const markRuns = (qualifies: (i: number) => boolean, stage: SleepStageType) => {
    let runStart = -1;
    let lastOk = -1;
    const close = () => {
      if (runStart >= 0 && lastOk - runStart + 1 >= HR_STAGING.minRun) for (let x = runStart; x <= lastOk; x++) set(x, stage);
      runStart = -1;
    };
    for (let i = 0; i < out.length; i++) {
      if (qualifies(i)) {
        if (runStart < 0) runStart = i;
        lastOk = i;
      } else if (runStart >= 0 && i - lastOk > 1) {
        close(); // more than one non-qualifying minute ends the run
      }
    }
    close();
  };
  if (pool.length >= 30) {
    const deepRise = pct(riseOf, HR_STAGING.deepPercentile);
    const deepSd = Math.min(pct(sdOf, HR_STAGING.deepPercentile), HR_STAGING.deepMaxSd);
    const remRise = pct(riseOf, HR_STAGING.remPercentile);
    const remSd = Math.max(pct(sdOf, HR_STAGING.remPercentile), HR_STAGING.remMinSd);
    markRuns((i) => sleepingStill(i) && smooth[i] <= deepRise && spread[i] <= deepSd, 'Deep Slow-Wave');
    markRuns(
      (i) =>
        sleepingStill(i) &&
        !out[i].snoreActive &&
        out[i].stage !== 'Deep Slow-Wave' &&
        onset >= 0 &&
        i - onset >= HR_STAGING.remGuardMinutes &&
        smooth[i] >= remRise &&
        spread[i] >= remSd,
      'REM',
    );
  }

  // 3. A phone "deep" or "REM" minute the heart rate clearly contradicts falls back to light sleep.
  for (let i = 0; i < out.length; i++) {
    if (!worn[i] || Number.isNaN(spread[i])) continue;
    if (epochs[i].stage === 'Deep Slow-Wave' && out[i].stage === 'Deep Slow-Wave' && rise[i] >= 3) set(i, 'Light Sleep');
  }

  // Night-shape numbers for the morning commentary (see heartCommentary.ts).
  const sleepIdx = out.flatMap((e, i) => (worn[i] && asleep(e.stage) ? [i] : []));
  let sleepingLowBpm: number | null = null;
  let lowAt = -1;
  for (let x = 0; x + 5 <= sleepIdx.length; x++) {
    const avg = (bpm[sleepIdx[x]] + bpm[sleepIdx[x + 1]] + bpm[sleepIdx[x + 2]] + bpm[sleepIdx[x + 3]] + bpm[sleepIdx[x + 4]]) / 5;
    if (sleepingLowBpm === null || avg < sleepingLowBpm) {
      sleepingLowBpm = avg;
      lowAt = sleepIdx[x + 2];
    }
  }
  const mean = (v: number[]) => (v.length ? Math.round(v.reduce((p, q) => p + q, 0) / v.length) : null);
  const wornIdx = bpm.flatMap((b, i) => (Number.isNaN(b) ? [] : [i]));
  const half = Math.floor(sleepIdx.length / 2);
  let surges = 0;
  for (let i = 0; i < out.length; i++) {
    if (out[i].stage === 'Awake' && epochs[i].stage !== 'Awake' && (i === 0 || out[i - 1].stage !== 'Awake')) surges++;
  }
  const total = changed.awake + changed.deep + changed.rem + changed.light;
  return {
    epochs: out,
    applied: true,
    reason:
      total === 0
        ? 'Watch heart rate agreed with the phone stage estimates.'
        : `Watch heart rate re-scored ${total} minute${total === 1 ? '' : 's'}.`,
    notWornMinutes,
    changed,
    sleepingLowBpm: sleepingLowBpm === null ? null : Math.round(sleepingLowBpm),
    avgBpm: mean(wornIdx.map((i) => bpm[i])),
    settleBpm: mean(wornIdx.slice(0, 15).map((i) => bpm[i])),
    firstHalfBpm: mean(sleepIdx.slice(0, half).map((i) => bpm[i])),
    secondHalfBpm: mean(sleepIdx.slice(half).map((i) => bpm[i])),
    lowAtFraction: lowAt < 0 || last <= first ? null : Number(((lowAt - first) / (last - first)).toFixed(2)),
    surges,
    sleepMinutesWithHr: sleepIdx.length,
  };
}

/** The per-night numbers stored on a session once heart rate re-scored it. */
export function watchSummary(heart: HeartRateRefinement, readings: number): WatchNightSummary {
  const c = heart.changed;
  return {
    readings,
    notWornMinutes: heart.notWornMinutes,
    sleepingLowBpm: heart.sleepingLowBpm,
    avgBpm: heart.avgBpm,
    rescoredMinutes: c.awake + c.deep + c.rem + c.light,
    settleBpm: heart.settleBpm,
    firstHalfBpm: heart.firstHalfBpm,
    secondHalfBpm: heart.secondHalfBpm,
    lowAtFraction: heart.lowAtFraction,
    surges: heart.surges,
    sleepMinutesWithHr: heart.sleepMinutesWithHr,
  };
}

/**
 * Re-scores an already finished night with heart rate that arrived later: any watch whose app syncs to
 * Health Connect, usually some time after waking. Null when the readings do not cover the night well enough.
 * ponytail: one reading per minute counts as worn, since Health Connect sources range from every second to
 * every few minutes; minute-level surges from a single reading are noisier than the 5 s IDO stream.
 */
export function rescoreWithHeartRate(session: SleepSessionSummary, hr: Array<[number, number]>): SleepSessionSummary | null {
  const heart = refineStagesWithHeartRate(session.epochs, hr, { minReadings: 1 });
  if (!heart.applied) return null;
  const next = summarizeSleepSession(session.id, session.startTime, session.endTime, session.targetWakeTime24, heart.epochs, {
    endReason: session.endReason,
    smartWakeFired: session.smartWakeFired,
  });
  next.watch = watchSummary(heart, hr.length);
  return next;
}
