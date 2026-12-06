import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyDuePhaseStep,
  buildPhaseSteps,
  computePhaseAdherence,
  computePhaseProgress,
  minutesEarlier,
  suggestTarget,
} from './phaseAdvance.ts';
import type { PhasePlan } from './storageService.ts';
import type { SleepSessionSummary } from '../utils/sensorMath.ts';

function plan(overrides: Partial<PhasePlan> = {}): PhasePlan {
  return {
    active: true,
    targetTime24: '06:00',
    stepMinutes: 15,
    everyDays: 3,
    startedAtIso: '2026-11-01T06:30:00.000Z',
    lastStepAtIso: '2026-11-01T06:30:00.000Z',
    stepsApplied: 0,
    completed: false,
    ...overrides,
  };
}

function night(endIso: string): SleepSessionSummary {
  const end = new Date(endIso).getTime();
  return {
    id: endIso,
    startTime: end - 8 * 3600_000,
    endTime: end,
    targetWakeTime24: '06:30',
    totalDurationMinutes: 480,
    latencyMinutes: 15,
    timeInLightMinutes: 300,
    timeInDeepMinutes: 90,
    timeInRemMinutes: 60,
    timeInAwakeMinutes: 30,
    sleepEfficiencyPercent: 94,
    epochs: [],
    wakeStage: 'Light Sleep',
    endReason: 'dismissed',
    smartWakeFired: false,
    averageBreathConfidence: 0.5,
  };
}

test('only earlier shifts are supported', () => {
  assert.equal(minutesEarlier('07:00', '06:30'), 30);
  assert.equal(minutesEarlier('06:00', '06:30'), 0);
  assert.equal(minutesEarlier('06:00', '06:00'), 0);
});

test('a 90-minute shift becomes six 15-minute steps', () => {
  const steps = buildPhaseSteps('07:00', '05:30', 15, 3, new Date('2026-11-01T08:00:00'));
  assert.equal(steps.length, 6);
  assert.equal(steps[0].time24, '06:45');
  assert.equal(steps[5].time24, '05:30');
  assert.equal(steps[5].isTarget, true);
  assert.ok(steps[1].effectiveAt > steps[0].effectiveAt);
});

test('step sizes that do not divide evenly still land exactly on target', () => {
  const steps = buildPhaseSteps('07:00', '06:20', 15, 2, new Date('2026-11-01T08:00:00'));
  assert.equal(steps.at(-1)?.time24, '06:20');
  assert.equal(steps.at(-1)?.isTarget, true);
});

test('a due step moves the wake time earlier and records the date', () => {
  const outcome = applyDuePhaseStep('06:30', plan(), new Date('2026-11-04T07:00:00'));
  assert.equal(outcome.changed, true);
  assert.equal(outcome.nextSettingsTime24, '06:15');
  assert.equal(outcome.plan.stepsApplied, 1);
  assert.equal(outcome.plan.lastStepAtIso.slice(0, 10), '2026-11-04');
});

test('a step is not applied before its interval elapses', () => {
  const outcome = applyDuePhaseStep('06:30', plan(), new Date('2026-11-03T07:00:00'));
  assert.equal(outcome.changed, false);
  assert.equal(outcome.nextSettingsTime24, '06:30');
  assert.match(outcome.reason, /day/);
});

test('the final step lands exactly on target and completes the plan', () => {
  const outcome = applyDuePhaseStep(
    '06:10',
    plan({ targetTime24: '06:00', lastStepAtIso: '2026-11-01T06:30:00.000Z' }),
    new Date('2026-11-04T07:00:00')
  );
  assert.equal(outcome.changed, true);
  assert.equal(outcome.nextSettingsTime24, '06:00');
  assert.equal(outcome.plan.completed, true);
  assert.equal(outcome.plan.active, false);
});

test('progress reports steps, percentage and remaining minutes', () => {
  const progress = computePhaseProgress(
    plan({ stepsApplied: 2 }),
    '06:15',
    new Date('2026-11-05T07:00:00')
  );
  // 06:15 -> 06:00 is 15 minutes: one step remaining, two applied.
  assert.equal(progress.totalSteps, 1);
  assert.equal(progress.percent, 100);
  assert.equal(progress.remainingMinutes, 15);
});

test('adherence counts nights near target and stays forgiving in its wording', () => {
  const since = '2026-11-01T00:00:00';
  const adherence = computePhaseAdherence(
    [
      night('2026-11-02T06:20:00'),
      night('2026-11-03T06:35:00'),
      night('2026-11-04T08:10:00'),
    ],
    '06:30',
    since
  );

  assert.equal(adherence.nights, 3);
  assert.equal(adherence.onTargetNights, 2);
  assert.equal(adherence.percent, 67);
  assert.match(adherence.note, /target|drift/i);
});

test('adherence handles midnight wrap without a huge offset', () => {
  const adherence = computePhaseAdherence([night('2026-11-02T00:05:00')], '23:55', '2026-11-01T00:00:00');
  assert.equal(adherence.onTargetNights, 1);
  assert.ok(adherence.averageOffsetMinutes <= 10);
});

test('the suggested target is an hour earlier and never before 04:30', () => {
  assert.equal(suggestTarget('07:30'), '06:30');
  assert.equal(suggestTarget('05:00'), '04:30');
});
