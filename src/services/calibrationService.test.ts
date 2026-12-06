import test from 'node:test';
import assert from 'node:assert/strict';
import { summarizeSleepSession } from '../utils/sensorMath.ts';
import type { SleepEpoch, SleepSessionSummary } from '../utils/sensorMath.ts';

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

const { cycleEstimateFor, learnCycleFromLateNight } = await import('./calibrationService.ts');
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
