import test from 'node:test';
import assert from 'node:assert/strict';
import {
  calculateOptimalBedtimes,
  computeCalibration,
  computeNextDeadline,
  estimateCycleFromEpochs,
  formatMinutesTo12Hour,
  formatSmartWakeWindow,
  formatTimestampTo12Hour,
  parseTime24ToMinutes,
  scoreInertia,
} from './sleepMath.ts';
import type { SleepEpoch } from './sensorMath.ts';

function buildCycles(cycleCount: number, cycleMinutes = 90): SleepEpoch[] {
  const epochs: SleepEpoch[] = [];
  const pattern: Array<[SleepEpoch['stage'], number]> = [
    ['Light Sleep', 40],
    ['Deep Slow-Wave', 25],
    ['Light Sleep', 10],
    ['REM', cycleMinutes - 75],
  ];

  const base = Date.now();
  for (let cycle = 0; cycle < cycleCount; cycle++) {
    for (const [stage, minutes] of pattern) {
      for (let index = 0; index < minutes; index++) {
        epochs.push({
          timestamp: base + epochs.length * 60_000,
          relativeMinute: epochs.length,
          stage,
          respirationBpm: stage === 'Deep Slow-Wave' ? 13 : 16,
          movementIntensity: 0.02,
          snoreActive: false,
          breathConfidence: 0.6,
        });
      }
    }
  }
  return epochs;
}

test('parseTime24ToMinutes rejects nonsense and parses real times', () => {
  assert.equal(parseTime24ToMinutes('06:30'), 390);
  assert.equal(parseTime24ToMinutes('00:00'), 0);
  assert.equal(parseTime24ToMinutes('23:59'), 1439);
  assert.equal(parseTime24ToMinutes('99:99'), 390);
  assert.equal(parseTime24ToMinutes('nonsense'), 390);
});

test('formatMinutesTo12Hour wraps across midnight in both directions', () => {
  assert.equal(formatMinutesTo12Hour(0), '12:00 AM');
  assert.equal(formatMinutesTo12Hour(720), '12:00 PM');
  assert.equal(formatMinutesTo12Hour(-15), '11:45 PM');
  assert.equal(formatMinutesTo12Hour(1440 + 90), '1:30 AM');
});

test('formatTimestampTo12Hour uses local time, not UTC minutes', () => {
  const local = new Date(2026, 10, 10, 22, 46, 0);
  assert.equal(formatTimestampTo12Hour(local.getTime()), '10:46 PM');
});

test('reverse bedtime formula matches the specification example', () => {
  const cards = calculateOptimalBedtimes('06:30', 88, 14);
  const five = cards.find((card) => card.cycles === 5)!;
  assert.equal(five.bedtime12, '10:56 PM');
  assert.equal(five.windDown12, '10:11 PM');
  assert.equal(five.durationFormatted, '7h 20m');

  const four = cards.find((card) => card.cycles === 4)!;
  assert.equal(four.bedtime12, '12:24 AM');
  assert.equal(four.durationFormatted, '5h 52m');
});

test('smart wake window strings are zero padded', () => {
  assert.equal(formatSmartWakeWindow('06:30', 30).rangeLabel, '06:00 AM – 06:30 AM');
  assert.equal(formatSmartWakeWindow('06:30', 20).rangeLabel, '06:10 AM – 06:30 AM');
});

test('next deadline honours the weekday mask and skips past times', () => {
  // Monday 2026-11-09 at 23:00 local.
  const mondayLate = new Date(2026, 10, 9, 23, 0, 0);

  const weekdayOnly = computeNextDeadline(mondayLate, '06:30', [1, 2, 3, 4, 5]);
  const weekdayDate = new Date(weekdayOnly);
  assert.equal(weekdayDate.getDay(), 2); // Tuesday
  assert.equal(weekdayDate.getHours(), 6);
  assert.equal(weekdayDate.getMinutes(), 30);

  const weekendOnly = computeNextDeadline(mondayLate, '08:00', [0, 6]);
  assert.equal(new Date(weekendOnly).getDay(), 6); // Saturday

  // 02:00 with a 06:30 alarm, same day, should fire today.
  const earlyMorning = new Date(2026, 10, 10, 2, 0, 0);
  const sameDay = computeNextDeadline(earlyMorning, '06:30', []);
  assert.equal(new Date(sameDay).getDate(), 10);

  // 06:31 is one minute late: must roll to the next day.
  const justMissed = new Date(2026, 10, 10, 6, 31, 0);
  const nextDay = computeNextDeadline(justMissed, '06:30', []);
  assert.equal(new Date(nextDay).getDate(), 11);
});

test('cycle estimate is fitted from REM onset intervals', () => {
  const epochs = buildCycles(5, 90);
  const estimate = estimateCycleFromEpochs(epochs);
  assert.equal(estimate.minutes, 90);
  assert.ok(estimate.confidence > 0.3, `expected usable confidence, got ${estimate.confidence}`);
  assert.deepEqual(estimate.intervals, [90, 90, 90, 90]);
});

test('a REM period broken into short bouts still counts as one period', () => {
  const epochs = buildCycles(4, 90).map((epoch) => ({ ...epoch }));
  const firstRem = epochs.findIndex((epoch) => epoch.stage === 'REM');
  epochs[firstRem + 2].stage = 'Light Sleep'; // one light minute splits the bout
  const estimate = estimateCycleFromEpochs(epochs);
  assert.equal(estimate.minutes, 90);
  assert.deepEqual(estimate.intervals, [90, 90, 90]);
});

test('cycle estimate refuses to invent a number from a short or REM-free night', () => {
  const shortNight = buildCycles(3, 90).slice(0, 50);
  assert.equal(estimateCycleFromEpochs(shortNight).minutes, null);

  const noRem = buildCycles(4, 90).map((epoch) => ({ ...epoch, stage: 'Light Sleep' as const }));
  const estimate = estimateCycleFromEpochs(noRem);
  assert.equal(estimate.minutes, null);
  assert.match(estimate.reason, /REM/);
});

test('inertia scoring uses both reaction time and lapses', () => {
  assert.equal(scoreInertia(5, 220, 0).inertia, 'Minimal Inertia');
  assert.equal(scoreInertia(3, 300, 0).inertia, 'Moderate Inertia');
  assert.equal(scoreInertia(4, 360, 0).inertia, 'High Sleep Inertia');
  assert.equal(scoreInertia(4, 240, 2).inertia, 'High Sleep Inertia');
  assert.equal(scoreInertia(1, 0, 0).inertia, 'High Sleep Inertia');
});

test('latency always moves with a measured onset (EMA alpha 0.2)', () => {
  const outcome = computeCalibration(88, 15, {
    wakeTimestampIso: new Date().toISOString(),
    stageAtWake: 'Light Sleep',
    alertnessScore: 4,
    pvtMedianMs: 250,
    pvtLapses: 0,
    measuredLatencyMinutes: 30,
    cycleEstimateMinutes: null,
    cycleEstimateConfidence: 0,
  });

  assert.equal(outcome.nextLatencyMinutes, 18); // 0.8*15 + 0.2*30
  assert.equal(outcome.cycleDeltaMinutes, 0); // no estimate -> unchanged
  assert.equal(outcome.nextCycleMinutes, 88);
});

test('a weak cycle estimate does not move the cycle length (no rounding fixed point)', () => {
  const outcome = computeCalibration(88, 15, {
    wakeTimestampIso: new Date().toISOString(),
    stageAtWake: 'Deep Slow-Wave',
    alertnessScore: 1,
    pvtMedianMs: 420,
    pvtLapses: 3,
    measuredLatencyMinutes: null,
    cycleEstimateMinutes: 92,
    cycleEstimateConfidence: 0.2,
  });

  assert.equal(outcome.nextCycleMinutes, 88);
  assert.equal(outcome.cycleDeltaMinutes, 0);
  assert.match(outcome.summary, /held steady/);
});

test('a confident cycle estimate does move the cycle length', () => {
  const outcome = computeCalibration(88, 15, {
    wakeTimestampIso: new Date().toISOString(),
    stageAtWake: 'Light Sleep',
    alertnessScore: 4,
    pvtMedianMs: 240,
    pvtLapses: 0,
    measuredLatencyMinutes: null,
    cycleEstimateMinutes: 96,
    cycleEstimateConfidence: 0.9,
  });

  assert.ok(outcome.nextCycleMinutes > 88, `expected > 88, got ${outcome.nextCycleMinutes}`);
  assert.ok(outcome.cycleDeltaMinutes > 0);
});

test('the 24-hour switch changes every clock label', async () => {
  const { formatMinutesTo12Hour, setUse24Hour } = await import('./sleepMath.ts');
  assert.match(formatMinutesTo12Hour(22 * 60 + 45), /10:45/);
  setUse24Hour(true);
  assert.equal(formatMinutesTo12Hour(22 * 60 + 45), '22:45');
  setUse24Hour(false);
});
