/**
 * Derived sleep insights: sleep debt, bedtime consistency, stage averages.
 * Everything here is computed from real recorded sessions only.
 */

import type { SleepSessionSummary } from '../utils/sensorMath.ts';

export interface SleepDebtSummary {
  nights: number;
  averageSleepMinutes: number;
  averageEfficiencyPercent: number;
  debtMinutes: number;
  /** Minutes of circular standard deviation of bedtime. Lower = more regular. */
  bedtimeConsistencyMinutes: number;
  averageLatencyMinutes: number;
  trend: 'improving' | 'worsening' | 'steady';
}

export interface NightPoint {
  id: string;
  dateLabel: string;
  startTime: number;
  sleepMinutes: number;
  inBedMinutes: number;
  efficiencyPercent: number;
  latencyMinutes: number;
  deepPercent: number;
  remPercent: number;
  accuracyConfidence: number;
}

function circularMeanMinutes(minutesOfDay: number[]): { mean: number; spread: number } {
  if (minutesOfDay.length === 0) return { mean: 0, spread: 0 };

  let sinSum = 0;
  let cosSum = 0;
  minutesOfDay.forEach((minutes) => {
    const angle = (minutes / 1440) * Math.PI * 2;
    sinSum += Math.sin(angle);
    cosSum += Math.cos(angle);
  });
  const meanAngle = Math.atan2(sinSum / minutesOfDay.length, cosSum / minutesOfDay.length);
  const mean = ((meanAngle / (Math.PI * 2)) * 1440 + 1440) % 1440;

  const resultant = Math.sqrt(
    (sinSum / minutesOfDay.length) ** 2 + (cosSum / minutesOfDay.length) ** 2
  );
  const circularStdDevRadians = Math.sqrt(Math.max(0, -2 * Math.log(Math.max(1e-6, resultant))));
  const spread = (circularStdDevRadians / (Math.PI * 2)) * 1440;
  return { mean, spread };
}

export function toNightPoint(session: SleepSessionSummary): NightPoint {
  const duration = Math.max(1, session.totalDurationMinutes);
  return {
    id: session.id,
    dateLabel: new Date(session.endTime).toLocaleDateString(undefined, {
      month: 'short',
      day: 'numeric',
    }),
    startTime: session.startTime,
    sleepMinutes:
      session.timeInLightMinutes + session.timeInDeepMinutes + session.timeInRemMinutes,
    inBedMinutes: duration,
    efficiencyPercent: session.sleepEfficiencyPercent,
    latencyMinutes: session.latencyMinutes,
    deepPercent: Math.round((session.timeInDeepMinutes / duration) * 100),
    remPercent: Math.round((session.timeInRemMinutes / duration) * 100),
    accuracyConfidence: session.averageBreathConfidence,
  };
}

export function computeSleepDebt(
  sessions: SleepSessionSummary[],
  targetSleepMinutes: number,
  windowNights = 7
): SleepDebtSummary {
  const window = sessions.slice(0, windowNights);
  if (window.length === 0) {
    return {
      nights: 0,
      averageSleepMinutes: 0,
      averageEfficiencyPercent: 0,
      debtMinutes: 0,
      bedtimeConsistencyMinutes: 0,
      averageLatencyMinutes: 0,
      trend: 'steady',
    };
  }

  const sleepMinutes = window.map(
    (session) => session.timeInLightMinutes + session.timeInDeepMinutes + session.timeInRemMinutes
  );
  const averageSleepMinutes = Math.round(
    sleepMinutes.reduce((a, b) => a + b, 0) / window.length
  );
  const averageEfficiencyPercent = Math.round(
    window.reduce((acc, session) => acc + session.sleepEfficiencyPercent, 0) / window.length
  );
  const averageLatencyMinutes = Math.round(
    window.reduce((acc, session) => acc + session.latencyMinutes, 0) / window.length
  );

  const debtMinutes = Math.max(0, Math.round(targetSleepMinutes * window.length - sleepMinutes.reduce((a, b) => a + b, 0)));

  const bedtimes = window.map((session) => {
    const date = new Date(session.startTime);
    return date.getHours() * 60 + date.getMinutes();
  });
  const { spread } = circularMeanMinutes(bedtimes);

  // Trend: compare the newer half with the older half.
  let trend: SleepDebtSummary['trend'] = 'steady';
  if (window.length >= 4) {
    const half = Math.floor(window.length / 2);
    const recent = sleepMinutes.slice(0, half);
    const older = sleepMinutes.slice(half);
    const recentAvg = recent.reduce((a, b) => a + b, 0) / recent.length;
    const olderAvg = older.reduce((a, b) => a + b, 0) / older.length;
    if (recentAvg - olderAvg > 12) trend = 'improving';
    else if (olderAvg - recentAvg > 12) trend = 'worsening';
  }

  return {
    nights: window.length,
    averageSleepMinutes,
    averageEfficiencyPercent,
    debtMinutes,
    bedtimeConsistencyMinutes: Math.round(spread),
    averageLatencyMinutes,
    trend,
  };
}

export interface RhythmConsistency {
  score: number;
  band: 'steady' | 'variable' | 'irregular';
  bedtimeSpreadMinutes: number;
  wakeSpreadMinutes: number;
  nights: number;
  note: string;
}

/**
 * A rhythm score, not a streak.
 *
 * Streaks punish a single late night, which is exactly the wrong incentive for
 * someone with a variable schedule. This measures how tightly bedtime and wake
 * time cluster over a window and deliberately ignores isolated outliers by using
 * the circular spread rather than counting consecutive "successes".
 */
export function computeRhythmConsistency(
  sessions: SleepSessionSummary[],
  windowNights = 14
): RhythmConsistency {
  const window = sessions.slice(0, windowNights);

  if (window.length < 3) {
    return {
      score: 0,
      band: 'variable',
      bedtimeSpreadMinutes: 0,
      wakeSpreadMinutes: 0,
      nights: window.length,
      note:
        window.length === 0
          ? 'No nights recorded yet.'
          : 'A few more nights will make this meaningful.',
    };
  }

  const bedtimes = window.map((session) => {
    const date = new Date(session.startTime);
    return date.getHours() * 60 + date.getMinutes();
  });
  const wakeTimes = window.map((session) => {
    const date = new Date(session.endTime);
    return date.getHours() * 60 + date.getMinutes();
  });

  const bedtimeSpread = Math.round(circularMeanMinutes(bedtimes).spread);
  const wakeSpread = Math.round(circularMeanMinutes(wakeTimes).spread);

  // A 30-minute spread on both ends is a perfect 100; 3 hours is 0.
  const bedtimePenalty = Math.min(100, (bedtimeSpread / 180) * 100);
  const wakePenalty = Math.min(100, (wakeSpread / 180) * 100);
  const score = Math.round(Math.max(0, 100 - (bedtimePenalty * 0.6 + wakePenalty * 0.4)));

  const band: RhythmConsistency['band'] =
    score >= 72 ? 'steady' : score >= 45 ? 'variable' : 'irregular';

  return {
    score,
    band,
    bedtimeSpreadMinutes: bedtimeSpread,
    wakeSpreadMinutes: wakeSpread,
    nights: window.length,
    note:
      band === 'steady'
        ? 'Your timing is holding. One late night will not undo this.'
        : band === 'variable'
        ? 'Some drift. A fixed wake time is the easiest lever to pull first.'
        : 'Timing is scattered — start with the wake time, not the bedtime.',
  };
}

/** Personal cycle estimate across all recorded nights (median of per-night fits). */
export function summariseCycleEstimates(
  estimates: Array<{ minutes: number | null; confidence: number }>
): { medianMinutes: number | null; nightsUsed: number } {
  const usable = estimates
    .filter((entry) => entry.minutes !== null && entry.confidence >= 0.35)
    .map((entry) => entry.minutes as number)
    .sort((a, b) => a - b);

  if (usable.length === 0) return { medianMinutes: null, nightsUsed: 0 };

  const middle = Math.floor(usable.length / 2);
  const medianMinutes =
    usable.length % 2 === 0 ? (usable[middle - 1] + usable[middle]) / 2 : usable[middle];
  return { medianMinutes: Number(medianMinutes.toFixed(1)), nightsUsed: usable.length };
}
