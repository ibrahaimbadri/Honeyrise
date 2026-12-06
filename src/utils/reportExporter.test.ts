import test from 'node:test';
import assert from 'node:assert/strict';
import { buildSleepReportPayload, formatReportMarkdown } from './reportExporter.ts';
import type { SleepEpoch, SleepSessionSummary } from './sensorMath.ts';
import type { CalibrationRecord } from './sleepMath.ts';

const calibration: CalibrationRecord[] = [
  {
    night: 1,
    dateLabel: 'Nov 9',
    estimatedCycleMinutes: 90,
    estimatedLatencyMinutes: 16,
    alertnessScore: 3,
    pvtMedianMs: 300,
    pvtLapses: 1,
    stageAtWake: 'Light Sleep',
    inertia: 'Moderate Inertia',
  },
];

function makeSession(): SleepSessionSummary {
  const start = new Date(2026, 10, 9, 22, 30, 0).getTime();
  const epochs: SleepEpoch[] = [
    {
      timestamp: start,
      relativeMinute: 0,
      stage: 'Sleep Latency',
      respirationBpm: 16,
      movementIntensity: 0.1,
      snoreActive: false,
      breathConfidence: 0.4,
    },
    {
      timestamp: start + 15 * 60_000,
      relativeMinute: 15,
      stage: 'Deep Slow-Wave',
      respirationBpm: 13,
      movementIntensity: 0.01,
      snoreActive: false,
      breathConfidence: 0.6,
    },
  ];

  return {
    id: 'session_abc12345',
    startTime: start,
    endTime: start + 7 * 3_600_000,
    targetWakeTime24: '06:30',
    totalDurationMinutes: 420,
    latencyMinutes: 15,
    timeInLightMinutes: 250,
    timeInDeepMinutes: 90,
    timeInRemMinutes: 60,
    timeInAwakeMinutes: 20,
    sleepEfficiencyPercent: 95,
    epochs,
    wakeStage: 'Light Sleep',
    endReason: 'dismissed',
    smartWakeFired: true,
    averageBreathConfidence: 0.55,
  };
}

test('the report identifies itself as a consumer estimate, not a polysomnogram', () => {
  const payload = buildSleepReportPayload(makeSession(), calibration);

  assert.match(payload.disclaimer, /not a medical device/i);
  assert.equal('patientId' in payload, false);
  assert.match(payload.reportId, /^SOMNA-/);
});

test('bedtime and wake time are rendered in local time', () => {
  const payload = buildSleepReportPayload(makeSession(), calibration);
  assert.equal(payload.overnight.bedtimeLocal, '10:30 PM');
  assert.equal(payload.overnight.wakeLocal, '5:30 AM');
});

test('stage totals and percentages come from the session, not constants', () => {
  const payload = buildSleepReportPayload(makeSession(), calibration);
  assert.equal(payload.overnight.stageMinutes.deep, 90);
  assert.equal(payload.overnight.stagePercent.deep, 21);
  assert.equal(payload.overnight.smartWakeFired, true);
});

test('an empty install produces an honest empty report', () => {
  const payload = buildSleepReportPayload(null, []);
  assert.equal(payload.hypnogram.length, 0);
  assert.equal(payload.respiration.meanBpm, null);
  assert.match(payload.overnight.endReason, /no session/i);

  const markdown = formatReportMarkdown(null, []);
  assert.match(markdown, /No night has been recorded/i);
});

test('markdown includes the disclaimer and calibration trajectory length', () => {
  const markdown = formatReportMarkdown(makeSession(), calibration);
  assert.match(markdown, /Honeyrise sleep report/);
  assert.match(markdown, /not a medical device/i);
  assert.match(markdown, /Nights recorded:\*\* 1/);
});
