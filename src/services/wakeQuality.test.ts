import test from 'node:test';
import assert from 'node:assert/strict';
import { learnWakeQuality, mergeWatchNights, MIN_MORNINGS, summariseWatchSession } from './wakeQuality.ts';
import type { CalibrationRecord } from '../utils/sleepMath.ts';

function morning(sleepMinutes: number, alertnessScore: number, night: number): CalibrationRecord {
  return {
    night,
    dateLabel: 'Nov 12',
    estimatedCycleMinutes: 90,
    estimatedLatencyMinutes: 15,
    alertnessScore,
    pvtMedianMs: 0,
    pvtLapses: 0,
    stageAtWake: 'Light Sleep',
    inertia: 'Minimal Inertia',
    sleepMinutes,
  };
}

test('says nothing until there are enough mornings, and counts down', () => {
  const few = Array.from({ length: 4 }, (_, i) => morning(400 + i * 20, 4, i));
  const result = learnWakeQuality(few);
  assert.equal(result.ready, false);
  assert.match(result.message, new RegExp(`${MIN_MORNINGS - 4} more tracked mornings`));
});

test('finds the sleep lengths that go with good mornings, and the one that does not', () => {
  // Sharp after about 5h50 and 7h20, groggy around 6h35.
  const history: CalibrationRecord[] = [];
  for (let i = 0; i < 8; i++) history.push(morning(350 + (i % 3) * 5 - 5, 5, history.length));
  for (let i = 0; i < 8; i++) history.push(morning(440 + (i % 3) * 5 - 5, 5, history.length));
  for (let i = 0; i < 8; i++) history.push(morning(395 + (i % 3) * 5 - 5, 2, history.length));

  const result = learnWakeQuality(history);
  assert.equal(result.ready, true);
  assert.equal(result.best.length, 2);
  assert.ok(Math.abs(result.best[0].minutes - 350) <= 15, `first good length was ${result.best[0].minutes}`);
  assert.ok(Math.abs(result.best[1].minutes - 440) <= 15, `second good length was ${result.best[1].minutes}`);
  assert.ok(result.worst && Math.abs(result.worst.minutes - 395) <= 15);
  assert.ok(result.best[0].score > result.worst.score + 20);
});

test('does not invent a finding from mornings that all feel the same', () => {
  const flat = Array.from({ length: 15 }, (_, i) => morning(330 + i * 10, 4, i));
  const result = learnWakeQuality(flat);
  assert.equal(result.ready, true);
  assert.deepEqual(result.best, []);
  assert.equal(result.worst, null);
});

test('one great night among ordinary ones is not called a best length', () => {
  const history = Array.from({ length: 12 }, (_, i) => morning(380 + i * 6, 3, i));
  history.push(morning(520, 5, 99)); // a single long, lovely night
  assert.deepEqual(learnWakeQuality(history).best, []);
});

test('mornings without a tracked night are ignored', () => {
  const history = Array.from({ length: 12 }, (_, i) => ({ ...morning(400, 4, i), sleepMinutes: undefined }));
  assert.equal(learnWakeQuality(history).mornings, 0);
});

test('a watch night is summarised and attached to the check-in it belongs to', () => {
  const start = Date.UTC(2026, 10, 12, 23, 0);
  const minute = 60_000;
  const night = summariseWatchSession({
    startTimeMillis: start,
    endTimeMillis: start + 420 * minute,
    source: 'com.noisefit',
    stages: [
      { startTimeMillis: start, endTimeMillis: start + 20 * minute, stage: 'AWAKE' },
      { startTimeMillis: start + 20 * minute, endTimeMillis: start + 260 * minute, stage: 'LIGHT' },
      { startTimeMillis: start + 260 * minute, endTimeMillis: start + 340 * minute, stage: 'DEEP' },
      { startTimeMillis: start + 340 * minute, endTimeMillis: start + 420 * minute, stage: 'REM' },
    ],
  });
  assert.equal(night?.asleepMinutes, 400); // the 20 minutes awake are not sleep
  assert.deepEqual(night?.stageMinutes, { light: 240, deep: 80, rem: 80, awake: 20 });

  // No stages at all: the whole session counts.
  assert.equal(summariseWatchSession({ startTimeMillis: start, endTimeMillis: start + 300 * minute, source: 'x' })?.asleepMinutes, 300);

  const checkIn = { ...morning(350, 4, 1), wakeAtMs: start + 425 * minute };
  const otherDay = { ...morning(350, 4, 2), wakeAtMs: start + 425 * minute + 24 * 60 * minute };
  const merged = mergeWatchNights([checkIn, otherDay], [night!]);
  assert.equal(merged?.[0].watchSleepMinutes, 400);
  assert.equal(merged?.[1].watchSleepMinutes, undefined);
  assert.equal(mergeWatchNights(merged!, [night!]), null); // nothing new: no rewrite

  // The learner then uses the watch's length, not the phone's.
  const history = Array.from({ length: 12 }, (_, i) => ({ ...morning(300, 4, i), watchSleepMinutes: 380 + i * 10 }));
  assert.equal(learnWakeQuality(history).ready, true); // phone lengths were all 300, which alone would not be comparable
});
