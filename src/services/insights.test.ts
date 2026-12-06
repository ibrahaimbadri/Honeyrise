import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeRhythmConsistency,
  computeSleepDebt,
  summariseCycleEstimates,
  toNightPoint,
} from './insights.ts';
import type { SleepSessionSummary, SleepEpoch } from '../utils/sensorMath.ts';

function makeSession(options: {
  id: string;
  startHour: number;
  startMinute?: number;
  sleepMinutes: number;
  inBedMinutes?: number;
  efficiency?: number;
  latency?: number;
  dayOffset?: number;
}): SleepSessionSummary {
  const inBed = options.inBedMinutes ?? options.sleepMinutes;
  const start = new Date(2026, 10, 10 - (options.dayOffset ?? 0), options.startHour, options.startMinute ?? 0, 0);
  const epochs: SleepEpoch[] = [];
  for (let minute = 0; minute < Math.min(inBed, 120); minute++) {
    epochs.push({
      timestamp: start.getTime() + minute * 60_000,
      relativeMinute: minute,
      stage: 'Light Sleep',
      respirationBpm: 15,
      movementIntensity: 0.02,
      snoreActive: false,
      breathConfidence: 0.5,
    });
  }
  return {
    id: options.id,
    startTime: start.getTime(),
    endTime: start.getTime() + inBed * 60_000,
    targetWakeTime24: '06:30',
    totalDurationMinutes: inBed,
    latencyMinutes: options.latency ?? 15,
    timeInLightMinutes: Math.round(options.sleepMinutes * 0.6),
    timeInDeepMinutes: Math.round(options.sleepMinutes * 0.2),
    timeInRemMinutes: Math.round(options.sleepMinutes * 0.2),
    timeInAwakeMinutes: Math.max(0, inBed - options.sleepMinutes),
    sleepEfficiencyPercent: options.efficiency ?? Math.round((options.sleepMinutes / inBed) * 100),
    epochs,
    wakeStage: 'Light Sleep',
    endReason: 'dismissed',
    smartWakeFired: false,
    averageBreathConfidence: 0.5,
  };
}

test('sleep debt sums the shortfall against the nightly goal', () => {
  const sessions = [
    makeSession({ id: 'a', startHour: 23, sleepMinutes: 420, inBedMinutes: 450 }),
    makeSession({ id: 'b', startHour: 23, sleepMinutes: 360, inBedMinutes: 400, dayOffset: 1 }),
  ];

  const debt = computeSleepDebt(sessions, 450, 7);
  assert.equal(debt.nights, 2);
  assert.equal(debt.averageSleepMinutes, 390);
  assert.equal(debt.debtMinutes, 120); // (450-420) + (450-360)
  assert.ok(debt.averageEfficiencyPercent > 80);
});

test('bedtime consistency is reported as a circular spread', () => {
  const regular = [
    makeSession({ id: 'a', startHour: 23, sleepMinutes: 420, dayOffset: 0 }),
    makeSession({ id: 'b', startHour: 23, startMinute: 5, sleepMinutes: 420, dayOffset: 1 }),
    makeSession({ id: 'c', startHour: 22, startMinute: 55, sleepMinutes: 420, dayOffset: 2 }),
  ];
  const irregular = [
    makeSession({ id: 'd', startHour: 21, sleepMinutes: 420, dayOffset: 0 }),
    makeSession({ id: 'e', startHour: 1, sleepMinutes: 420, dayOffset: 1 }),
    makeSession({ id: 'f', startHour: 23, sleepMinutes: 420, dayOffset: 2 }),
  ];

  const regularSpread = computeSleepDebt(regular, 450, 7).bedtimeConsistencyMinutes;
  const irregularSpread = computeSleepDebt(irregular, 450, 7).bedtimeConsistencyMinutes;

  assert.ok(regularSpread < irregularSpread);
  assert.ok(regularSpread < 30);
});

test('an empty history produces zeros rather than fabricated averages', () => {
  const debt = computeSleepDebt([], 450, 7);
  assert.equal(debt.nights, 0);
  assert.equal(debt.averageSleepMinutes, 0);
  assert.equal(debt.debtMinutes, 0);
  assert.equal(debt.trend, 'steady');
});

test('night points expose percentages that never exceed 100', () => {
  const point = toNightPoint(makeSession({ id: 'a', startHour: 23, sleepMinutes: 400, inBedMinutes: 440 }));
  assert.ok(point.deepPercent >= 0 && point.deepPercent <= 100);
  assert.ok(point.remPercent >= 0 && point.remPercent <= 100);
  assert.equal(point.inBedMinutes, 440);
});

test('cycle estimates only use nights with a usable fit', () => {
  const summary = summariseCycleEstimates([
    { minutes: 88, confidence: 0.8 },
    { minutes: 90, confidence: 0.6 },
    { minutes: 120, confidence: 0.1 },
    { minutes: null, confidence: 0 },
  ]);

  assert.equal(summary.medianMinutes, 89);
  assert.equal(summary.nightsUsed, 2);
});

test('rhythm consistency scores tight timing higher than scattered timing', () => {
  const tight = [
    makeSession({ id: 'a', startHour: 23, sleepMinutes: 430, dayOffset: 0 }),
    makeSession({ id: 'b', startHour: 23, startMinute: 10, sleepMinutes: 430, dayOffset: 1 }),
    makeSession({ id: 'c', startHour: 22, startMinute: 50, sleepMinutes: 430, dayOffset: 2 }),
    makeSession({ id: 'd', startHour: 23, startMinute: 5, sleepMinutes: 430, dayOffset: 3 }),
  ];
  const scattered = [
    makeSession({ id: 'e', startHour: 21, sleepMinutes: 430, dayOffset: 0 }),
    makeSession({ id: 'f', startHour: 2, sleepMinutes: 430, dayOffset: 1 }),
    makeSession({ id: 'g', startHour: 19, sleepMinutes: 430, dayOffset: 2 }),
    makeSession({ id: 'h', startHour: 1, sleepMinutes: 430, dayOffset: 3 }),
  ];

  const tightScore = computeRhythmConsistency(tight).score;
  const scatteredScore = computeRhythmConsistency(scattered).score;

  assert.ok(tightScore > scatteredScore, `${tightScore} should exceed ${scatteredScore}`);
  assert.equal(computeRhythmConsistency(tight).band, 'steady');
  assert.equal(computeRhythmConsistency(scattered).band, 'irregular');
});

test('rhythm consistency is empty-safe before three nights', () => {
  const result = computeRhythmConsistency([
    makeSession({ id: 'only', startHour: 23, sleepMinutes: 400, dayOffset: 0 }),
  ]);
  assert.equal(result.score, 0);
  assert.match(result.note, /more nights/i);
});

