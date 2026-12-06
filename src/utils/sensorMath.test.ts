import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyEpoch, computeAccelerometerVariance, computeCycleEMA, computeLatencyEMA, computeMovementIndex, summarizeSleepSession } from './sensorMath.ts';
import type { SleepEpoch } from './sensorMath.ts';

test('accelerometer variance removes gravity so a still phone reads ~zero', () => {
  const still = Array.from({ length: 20 }, () => ({ x: 0, y: 0, z: 9.81 }));
  assert.equal(computeAccelerometerVariance(still), 0);

  const moving = [
    { x: 0.2, y: 0.1, z: 9.7 },
    { x: 1.6, y: -0.9, z: 10.8 },
    { x: -0.7, y: 0.4, z: 9.2 },
  ];
  assert.ok(computeAccelerometerVariance(moving) > 0.1);
});

test('movement index responds to jerk and stays low for a still phone', () => {
  const still = Array.from({ length: 20 }, () => ({ x: 0, y: 0, z: 9.81 }));
  assert.ok(computeMovementIndex(still) < 0.02);

  const toss = [
    { x: 0, y: 0, z: 9.8 },
    { x: 2, y: 0, z: 9.8 },
    { x: 0, y: 0, z: 9.8 },
    { x: 2, y: 0, z: 9.8 },
  ];
  assert.ok(computeMovementIndex(toss) > 0.3);
});

test('latency EMA follows the spec and clamps to the settings range', () => {
  assert.equal(computeLatencyEMA(14, 19, 0.2), 15);
  assert.equal(computeLatencyEMA(15, 10, 0.2), 14);
  // A wild measurement is clamped to 90 before blending...
  assert.equal(computeLatencyEMA(80, 500, 0.2), 82);
  assert.equal(computeLatencyEMA(80, 500, 1), 90);
  // ...and the result never leaves 0-90.
  assert.equal(computeLatencyEMA(5, -20, 0.2), 4);
  assert.equal(computeLatencyEMA(0, -20, 1), 0);
});

test('cycle EMA is damped by confidence', () => {
  const lowConfidence = computeCycleEMA(90, 110, 0.2);
  const highConfidence = computeCycleEMA(90, 110, 1);
  assert.ok(highConfidence > lowConfidence);
  assert.ok(highConfidence <= 130);
});

test('onset requires sustained stillness, not just time in bed', () => {
  const early = classifyEpoch({
    previousStage: 'Sleep Latency',
    minutesSinceInBed: 4,
    lowMovementRun: 4,
    highMovementRun: 0,
    movementIndex: 0.03,
    breathBpm: 15,
    breathConfidence: 0.5,
    snoreRatio: 0.05,
  });
  assert.equal(early, 'Sleep Latency');

  const onset = classifyEpoch({
    previousStage: 'Sleep Latency',
    minutesSinceInBed: 12,
    lowMovementRun: 12,
    highMovementRun: 0,
    movementIndex: 0.03,
    breathBpm: 15,
    breathConfidence: 0.5,
    snoreRatio: 0.05,
  });
  assert.equal(onset, 'Light Sleep');
});

test('awakenings are representable (the old classifier could never emit Awake)', () => {
  const awake = classifyEpoch({
    previousStage: 'Deep Slow-Wave',
    minutesSinceInBed: 300,
    lowMovementRun: 0,
    highMovementRun: 2,
    movementIndex: 0.4,
    breathBpm: 18,
    breathConfidence: 0.5,
    snoreRatio: 0.1,
  });
  assert.equal(awake, 'Awake');
});

test('deep sleep requires low movement, calm breathing and trustworthy signal', () => {
  const deep = classifyEpoch({
    previousStage: 'Light Sleep',
    minutesSinceInBed: 60,
    lowMovementRun: 20,
    highMovementRun: 0,
    movementIndex: 0.03,
    breathBpm: 13,
    breathConfidence: 0.6,
    snoreRatio: 0.05,
  });
  assert.equal(deep, 'Deep Slow-Wave');

  const withoutBreathSignal = classifyEpoch({
    previousStage: 'Light Sleep',
    minutesSinceInBed: 60,
    lowMovementRun: 20,
    highMovementRun: 0,
    movementIndex: 0.03,
    breathBpm: 0,
    breathConfidence: 0,
    snoreRatio: 0.05,
  });
  assert.equal(withoutBreathSignal, 'Light Sleep');
});

test('REM is never claimed, however REM-like the breathing looks', () => {
  const rem = classifyEpoch({
    previousStage: 'Light Sleep',
    minutesSinceInBed: 100,
    lowMovementRun: 20,
    highMovementRun: 0,
    movementIndex: 0.02,
    breathBpm: 17,
    breathConfidence: 0.6,
    snoreRatio: 0.05,
  });
  assert.equal(rem, 'Light Sleep');

  const tooEarly = classifyEpoch({
    previousStage: 'Light Sleep',
    minutesSinceInBed: 40,
    lowMovementRun: 20,
    highMovementRun: 0,
    movementIndex: 0.02,
    breathBpm: 17,
    breathConfidence: 0.6,
    snoreRatio: 0.05,
  });
  assert.equal(tooEarly, 'Light Sleep');
});

test('session summary uses wall-clock duration and reports real latency', () => {
  const start = Date.UTC(2026, 10, 9, 22, 0, 0);
  const epochs: SleepEpoch[] = [
    { timestamp: start, relativeMinute: 0, stage: 'Sleep Latency', respirationBpm: 16, movementIntensity: 0.1, snoreActive: false, breathConfidence: 0.4 },
    { timestamp: start + 60_000, relativeMinute: 1, stage: 'Sleep Latency', respirationBpm: 16, movementIntensity: 0.1, snoreActive: false, breathConfidence: 0.4 },
    { timestamp: start + 14 * 60_000, relativeMinute: 14, stage: 'Light Sleep', respirationBpm: 15, movementIntensity: 0.02, snoreActive: false, breathConfidence: 0.5 },
    { timestamp: start + 15 * 60_000, relativeMinute: 15, stage: 'Deep Slow-Wave', respirationBpm: 13, movementIntensity: 0.01, snoreActive: false, breathConfidence: 0.6 },
  ];

  const summary = summarizeSleepSession(
    'session-test',
    start,
    start + 8 * 60 * 60_000,
    '06:30',
    epochs,
    { endReason: 'dismissed', smartWakeFired: true }
  );

  // 4 epochs but 8 hours elapsed: duration must follow the clock.
  assert.equal(summary.totalDurationMinutes, 480);
  assert.equal(summary.latencyMinutes, 14);
  assert.equal(summary.timeInLightMinutes, 1);
  assert.equal(summary.timeInDeepMinutes, 1);
  assert.equal(summary.smartWakeFired, true);
  assert.equal(summary.endReason, 'dismissed');
  assert.ok(summary.averageBreathConfidence > 0);
});
