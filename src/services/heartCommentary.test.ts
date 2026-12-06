import test from 'node:test';
import assert from 'node:assert/strict';
import { heartCommentary, SOURCES } from './heartCommentary.ts';
import type { WatchNightSummary } from '../utils/sensorMath.ts';

const night = (o: Partial<WatchNightSummary> = {}): WatchNightSummary => ({
  readings: 3000, notWornMinutes: 0, sleepingLowBpm: 60, avgBpm: 66, rescoredMinutes: 40,
  settleBpm: 70, firstHalfBpm: 64, secondHalfBpm: 66, lowAtFraction: 0.4, surges: 1, sleepMinutesWithHr: 400, ...o,
});
const tones = (c: ReturnType<typeof heartCommentary>) => c.map((x) => x.tone);

test('without enough history it says how many nights are still needed', () => {
  const c = heartCommentary(night(), [night()]);
  assert.match(c[0].text, /after 2 more nights/);
});

test('a lowest heart rate well above your usual is flagged with possible reasons', () => {
  const c = heartCommentary(night({ sleepingLowBpm: 68, settleBpm: 74 }), [night(), night({ sleepingLowBpm: 61 }), night({ sleepingLowBpm: 59 })]);
  assert.equal(c[0].tone, 'watch');
  assert.match(c[0].text, /8 above your usual 60/);
});

test('a good drop from bedtime and an easing night read as good', () => {
  const c = heartCommentary(night({ settleBpm: 72, sleepingLowBpm: 58, firstHalfBpm: 66, secondHalfBpm: 62, surges: 0 }), []);
  assert.deepEqual(tones(c), ['neutral', 'good', 'good', 'good']);
  assert.match(c[1].text, /fell 19%/);
});

test('a flat night with frequent surges and a late rise raises the right notes', () => {
  const c = heartCommentary(night({ settleBpm: 80, sleepingLowBpm: 78, firstHalfBpm: 76, secondHalfBpm: 84, surges: 20, notWornMinutes: 30 }), []);
  const text = c.map((x) => x.text).join(' ');
  assert.match(text, /barely dropped/);
  assert.match(text, /second half/);
  assert.match(text, /20 heart-rate surges \(3\.0 an hour\)/);
  assert.match(text, /off your wrist for 30 min/);
});

test('every cited source exists', () => {
  const c = heartCommentary(night({ settleBpm: 80, sleepingLowBpm: 79, secondHalfBpm: 90, surges: 30 }), [night(), night(), night()]);
  for (const id of c.flatMap((x) => x.sources)) assert.ok(SOURCES[id].url.startsWith('https://'));
});
