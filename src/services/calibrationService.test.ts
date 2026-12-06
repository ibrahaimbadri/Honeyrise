import test from 'node:test';
import assert from 'node:assert/strict';
import { summarizeSleepSession } from '../utils/sensorMath.ts';
import type { SleepEpoch, SleepSessionSummary } from '../utils/sensorMath.ts';
import type { RawWatchSession } from './wakeQuality.ts';

const map = new Map<string, string>();
Object.defineProperty(globalThis, 'localStorage', {
  value: {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
    removeItem: (k: string) => void map.delete(k),
    clear: () => map.clear(),
    get length() {
      return map.size;
    },
  },
  configurable: true,
  writable: true,
});

const { cycleEstimateFor, epochsFromWatchNight, learnCycleFromLateNight, learnCycleFromWatchNights } = await import('./calibrationService.ts');
const { getSettings, saveSettings } = await import('./storageService.ts');

/** 400-minute night with REM periods starting every 90 minutes (90, 180, 270, 360). */
function night(watchCoverage: number | null): SleepSessionSummary {
  const T0 = 1_800_000_000_000;
  const epochs: SleepEpoch[] = Array.from({ length: 400 }, (_, m) => ({
    timestamp: T0 + (m + 1) * 60_000,
    relativeMinute: m,
    stage: m < 10 ? 'Sleep Latency' : m >= 90 && m % 90 < 15 ? 'REM' : 'Light Sleep',
    respirationBpm: 0,
    movementIntensity: 0.02,
    snoreActive: false,
    breathConfidence: 0,
  }));
  const s = summarizeSleepSession('n', T0, T0 + 400 * 60_000, '07:00', epochs);
  const asleep = s.timeInLightMinutes + s.timeInDeepMinutes + s.timeInRemMinutes;
  if (watchCoverage !== null) {
    s.watch = {
      readings: 4000, notWornMinutes: 0, sleepingLowBpm: null, avgBpm: null, rescoredMinutes: 0,
      sleepMinutesWithHr: Math.round(asleep * watchCoverage),
    };
  }
  return s;
}

test('cycle length is fitted only from nights a watch mostly covered', () => {
  assert.equal(cycleEstimateFor(night(1)).minutes, 90);
  assert.equal(cycleEstimateFor(night(null)).minutes, null, 'phone-only night');
  assert.equal(cycleEstimateFor(night(0.5)).minutes, null, 'watch covered only half the sleep');
});

test('a night re-scored later moves the saved cycle length toward its estimate', () => {
  saveSettings({ personalCycleMinutes: 100 });
  assert.equal(learnCycleFromLateNight(night(null)), null);
  const learned = learnCycleFromLateNight(night(1));
  assert.ok(learned && learned.personalCycleMinutes < 100 && learned.personalCycleMinutes > 90);
  assert.equal(getSettings().personalCycleMinutes, learned.personalCycleMinutes);
});

/** A 7-hour night as a watch app writes it: 15-minute REM periods every `cycle` minutes, light sleep between. */
function watchNight(day: number, cycle: number, withStages = true): RawWatchSession {
  const start = 1_800_000_000_000 + day * 86_400_000;
  const end = start + 420 * 60_000;
  const stages: NonNullable<RawWatchSession['stages']> = [];
  let t = start + 10 * 60_000;
  for (let rem = start + cycle * 60_000; rem + 15 * 60_000 <= end; rem += cycle * 60_000) {
    stages.push({ startTimeMillis: t, endTimeMillis: rem, stage: 'LIGHT' });
    stages.push({ startTimeMillis: rem, endTimeMillis: rem + 15 * 60_000, stage: 'REM' });
    t = rem + 15 * 60_000;
  }
  return { startTimeMillis: start, endTimeMillis: end, source: 'watch.app', stages: withStages ? stages : [] };
}

test('watch stages become one-minute epochs, unstaged minutes awake', () => {
  const epochs = epochsFromWatchNight(watchNight(0, 90));
  assert.equal(epochs.length, 420);
  assert.equal(epochs[5].stage, 'Awake');
  assert.equal(epochs[95].stage, 'REM');
  assert.equal(epochs[50].stage, 'Light Sleep');
});

test('Health Connect history pulls a shorter-than-90 cycle down, and each night is used once', () => {
  saveSettings({ personalCycleMinutes: 90 });
  const history = Array.from({ length: 30 }, (_, d) => watchNight(d, 75));
  const learned = learnCycleFromWatchNights(history);
  assert.ok(learned, 'staged nights should teach cycle length');
  assert.equal(learned.nights, 30);
  assert.ok(learned.settings.personalCycleMinutes < 80, `expected near 75, got ${learned.settings.personalCycleMinutes}`);
  assert.equal(learnCycleFromWatchNights(history), null, 'the same nights again change nothing');
  assert.equal(learnCycleFromWatchNights([watchNight(31, 75, false)]), null, 'a night without stages teaches nothing');
});
