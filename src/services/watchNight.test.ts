import test from 'node:test';
import assert from 'node:assert/strict';
import { appendHeartRate, summariseRecording, toUnixSeconds } from './watchNight.ts';
import type { WatchRecording } from './storageService.ts';

test('watch-local time converts to the same instant as the phone clock', () => {
  assert.equal(toUnixSeconds('2026-11-22', 22 * 3600 + 34 * 60 + 8), new Date(2026, 10, 22, 22, 34, 8).getTime() / 1000);
});

test('only samples from the session onward are kept, across midnight', () => {
  const rec: WatchRecording = { sessionStart: new Date(2026, 10, 22, 23, 0).getTime(), end: null, hr: [], live: [], link: [] };
  const since = rec.sessionStart / 1000;
  appendHeartRate(rec, { date: '2026-11-22', items: 3, endSecond: 0, samples: [{ second: 22 * 3600, bpm: 90 }, { second: 23 * 3600 + 5, bpm: 70 }] }, since);
  appendHeartRate(rec, { date: '2026-11-23', items: 1, endSecond: 0, samples: [{ second: 60, bpm: 58 }] }, since);
  assert.deepEqual(rec.hr.map(([, bpm]) => bpm), [70, 58]);
  assert.equal(rec.hr[1][0], new Date(2026, 10, 23, 0, 1).getTime() / 1000);
});

test('summary counts gaps over 2 min as time without readings', () => {
  const t0 = 1_800_000_000;
  const hr: Array<[number, number]> = [[t0, 60], [t0 + 5, 62], [t0 + 10, 58], [t0 + 610, 70], [t0 + 615, 64]];
  const rec: WatchRecording = { sessionStart: t0 * 1000, end: null, hr, live: [], link: [[t0, 'up'], [t0 + 300, 'down'], [t0 + 600, 'up']] };
  assert.deepEqual(summariseRecording(rec), { readings: 5, minBpm: 58, avgBpm: 63, maxBpm: 70, gapMinutes: 10, drops: 1 });
  assert.equal(summariseRecording({ ...rec, hr: [] }), null);
});
