import test from 'node:test';
import assert from 'node:assert/strict';
import { coleKripke, refineStagesWithActigraphy, toActivityCounts } from './actigraphy.ts';
import type { SleepEpoch } from '../utils/sensorMath.ts';

function epoch(stage: SleepEpoch['stage'], movementIntensity: number, index: number): SleepEpoch {
  return {
    timestamp: 1_700_000_000_000 + index * 60_000,
    relativeMinute: index,
    stage,
    respirationBpm: 15,
    movementIntensity,
    snoreActive: false,
    breathConfidence: 0.5,
  };
}

test('activity counts map movement onto a Cole–Kripke-compatible scale', () => {
  assert.equal(toActivityCounts(0), 0);
  assert.equal(toActivityCounts(0.05), 100);
  assert.equal(toActivityCounts(0.5), 1000);
  assert.equal(toActivityCounts(2), 2000); // clamped
  assert.equal(toActivityCounts(Number.NaN), 0);
});

test('a motionless night is scored as sleep', () => {
  const counts = new Array(60).fill(0);
  const flags = coleKripke(counts);
  assert.equal(flags.filter(Boolean).length, 60);
});

test('sustained high activity is scored as wake', () => {
  const counts = new Array(30).fill(900);
  const flags = coleKripke(counts);
  assert.equal(flags.filter((flag) => !flag).length, 30);
});

test('a single brief movement does not flip an otherwise still night', () => {
  const counts = new Array(30).fill(10);
  counts[15] = 900; // one toss
  const flags = coleKripke(counts);
  const wakeCount = flags.filter((flag) => !flag).length;
  // The weighted window smooths a one-epoch transient; at most the epoch itself
  // and its immediate neighbours may flip.
  assert.ok(wakeCount <= 3, `expected <= 3 wake epochs, got ${wakeCount}`);
});

test('real awakenings are re-scored to Awake and false ones demoted', () => {
  const epochs: SleepEpoch[] = [];
  // 40 quiet minutes labelled Light by the acoustic classifier.
  for (let index = 0; index < 40; index++) epochs.push(epoch('Light Sleep', 0.01, index));
  // 10 minutes of thrashing that the acoustic classifier missed entirely.
  for (let index = 40; index < 50; index++) epochs.push(epoch('Light Sleep', 0.8, index));
  // 10 quiet minutes the acoustic classifier wrongly called Awake.
  for (let index = 50; index < 60; index++) epochs.push(epoch('Awake', 0.01, index));

  const result = refineStagesWithActigraphy(epochs);

  assert.equal(result.applied, true);
  assert.ok(result.overridden >= 10, `expected overrides, got ${result.overridden}`);

  const wakeStages = result.epochs.filter((entry) => entry.stage === 'Awake');
  assert.ok(wakeStages.length >= 8, `expected waking epochs, got ${wakeStages.length}`);
  // The quiet tail must no longer be Awake.
  assert.equal(result.epochs[55].stage, 'Light Sleep');
  // Original input is untouched.
  assert.equal(epochs[45].stage, 'Light Sleep');
});

test('short nights are left alone', () => {
  const epochs = [epoch('Light Sleep', 0.9, 0), epoch('Awake', 0.9, 1)];
  const result = refineStagesWithActigraphy(epochs);
  assert.equal(result.applied, false);
  assert.deepEqual(result.epochs, epochs);
});

test('sleep latency epochs are never re-scored', () => {
  const epochs: SleepEpoch[] = [];
  for (let index = 0; index < 20; index++) epochs.push(epoch('Sleep Latency', 0.01, index));
  for (let index = 20; index < 60; index++) epochs.push(epoch('Light Sleep', 0.01, index));

  const result = refineStagesWithActigraphy(epochs);
  assert.equal(result.epochs[5].stage, 'Sleep Latency');
});
