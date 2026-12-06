import test from 'node:test';
import assert from 'node:assert/strict';
import { refineStagesWithHeartRate, rescoreWithHeartRate } from './heartRateStaging.ts';
import { summarizeSleepSession } from '../utils/sensorMath.ts';
import type { SleepEpoch } from '../utils/sensorMath.ts';

const T0 = 1_800_000_000; // unix seconds
const NOISE = {
  base: [0, 2, -2, 1, -1, 3, -3, 0, 2, -2, 1, -1], // ~1.8 bpm SD
  deep: [0, 0, 1, 0, 0, -1, 0, 1, 0, 0, -1, 0], // ~0.6
  rem: [0, 5, -5, 3, -3, 6, -6, 2, -2, 4, -4, 0], // ~4
};

/** 180-minute night: deep 30-44, REM 90-104, a surge at 120-121, watch off 150-159. */
function night() {
  const epochs: SleepEpoch[] = Array.from({ length: 180 }, (_, m) => ({
    timestamp: (T0 + (m + 1) * 60) * 1000,
    relativeMinute: m,
    stage: m < 5 ? 'Sleep Latency' : 'Light Sleep',
    respirationBpm: 0,
    movementIntensity: 0.02,
    snoreActive: false,
    breathConfidence: 0,
  }));
  const hr: Array<[number, number]> = [];
  for (let m = 0; m < 180; m++) {
    if (m >= 150 && m < 160) continue;
    for (let k = 0; k < 12; k++) {
      const [mean, noise] =
        m >= 30 && m < 45 ? [63, NOISE.deep] : m >= 90 && m < 105 ? [76, NOISE.rem] : m === 120 || m === 121 ? [86, NOISE.base] : [70, NOISE.base];
      hr.push([T0 + m * 60 + k * 5, mean + noise[k]]);
    }
  }
  return { epochs, hr };
}

const stagesIn = (r: ReturnType<typeof refineStagesWithHeartRate>, from: number, to: number) =>
  new Set(r.epochs.slice(from, to).map((e) => e.stage));

test('a low, steady stretch becomes deep and a raised, irregular one becomes REM', () => {
  const { epochs, hr } = night();
  const r = refineStagesWithHeartRate(epochs, hr);
  assert.equal(r.applied, true);
  assert.deepEqual(stagesIn(r, 33, 42), new Set(['Deep Slow-Wave']));
  assert.deepEqual(stagesIn(r, 93, 102), new Set(['REM']));
});

test('a heart-rate surge marks the minutes awake', () => {
  const r = refineStagesWithHeartRate(night().epochs, night().hr);
  assert.equal(r.epochs[120].stage, 'Awake');
  assert.equal(r.epochs[121].stage, 'Awake');
});

test('minutes without readings count as not worn and keep the phone label', () => {
  const { epochs, hr } = night();
  const r = refineStagesWithHeartRate(epochs, hr);
  assert.equal(r.notWornMinutes, 10);
  assert.deepEqual(stagesIn(r, 150, 160), new Set(['Light Sleep']));
});

test('no REM in the first hour of sleep, and the pre-sleep period is untouched', () => {
  const r = refineStagesWithHeartRate(night().epochs, night().hr);
  assert.equal(r.epochs.slice(0, 65).some((e) => e.stage === 'REM'), false);
  assert.deepEqual(stagesIn(r, 0, 5), new Set(['Sleep Latency']));
});

test('a short night or too few readings leaves the phone stages alone', () => {
  const { epochs, hr } = night();
  assert.equal(refineStagesWithHeartRate(epochs.slice(0, 20), hr).applied, false);
  assert.equal(refineStagesWithHeartRate(epochs, hr.slice(0, 30)).applied, false);
  assert.equal(refineStagesWithHeartRate(epochs, []).epochs, epochs);
});

test('Health Connect heart rate at one reading a minute re-scores a finished night; sparse data does not', () => {
  const { epochs, hr } = night();
  const session = summarizeSleepSession('n1', T0 * 1000, (T0 + 180 * 60) * 1000, '07:00', epochs);
  const perMinute = hr.filter(([t]) => (t - T0) % 60 === ((Math.floor((t - T0) / 60) % 12) * 5));
  const next = rescoreWithHeartRate(session, perMinute);
  assert.ok(next?.watch, 'per-minute readings should re-score the night');
  assert.equal(next.watch.readings, perMinute.length);
  assert.ok(stagesIn({ epochs: next.epochs } as ReturnType<typeof refineStagesWithHeartRate>, 32, 43).has('Deep Slow-Wave'));
  assert.ok(next.timeInDeepMinutes > session.timeInDeepMinutes);

  const everyTenMinutes = hr.filter(([t]) => (t - T0) % 600 === 0);
  assert.equal(rescoreWithHeartRate(session, everyTenMinutes), null);
});
