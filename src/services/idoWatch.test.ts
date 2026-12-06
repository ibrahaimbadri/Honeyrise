import test from 'node:test';
import assert from 'node:assert/strict';
import {
  FrameAssembler, LIVE_REQUEST, healthRequest, hrModeRequest, nextHeartRate, parseHealthReply, parseHeartRate, parseHrModeReply, parseLive, parseStepDay, toHex,
} from './idoWatch.ts';
import { HR_OFFSET_EMPTY, HR_OFFSET_TWO, HR_ONE_READING, HR_THREE_READINGS, STEPS_PACKETS, STEPS_STOP } from './idoWatch.fixture.ts';

const hex = (s: string) => Uint8Array.from(s.match(/../g)!.map((b) => parseInt(b, 16)));

test('requests match the bytes NoiseFit sent', () => {
  assert.equal(toHex(healthRequest(0x0b, 'activity', { stop: true })), '33 da ad da ad 01 10 00 04 00 0b 00 01 04 00 00 00 53 d2');
  assert.equal(toHex(healthRequest(0x12, 'steps', { today: true, offset: 0x58 })), '33 da ad da ad 01 10 00 04 00 12 00 00 08 01 58 00 a1 9b');
});

test('a multi-packet steps reply decodes to the totals NoiseFit showed', () => {
  const asm = new FrameAssembler();
  const frames = STEPS_PACKETS.map((p) => asm.push(hex(p)));
  assert.deepEqual(frames.slice(0, -1), new Array(STEPS_PACKETS.length - 1).fill(null));
  const reply = parseHealthReply(frames.at(-1)!)!;
  assert.equal(reply.itemCount, 90);
  const day = parseStepDay(reply)!;
  assert.equal(day.date, '2026-11-22');
  assert.equal(day.minutesPerItem, 15);
  assert.equal(day.totalSteps, 326);
  assert.equal(day.buckets.length, 90);
  assert.equal(day.buckets.reduce((s, b) => s + b.steps, 0), 326);
  assert.equal(day.buckets.reduce((s, b) => s + b.distanceM, 0), 228);
  assert.deepEqual(day.buckets.slice(54, 62).map((b) => b.steps), [128, 47, 73, 32, 18, 0, 0, 28]);
});

test('the stop reply is a single packet and is not mistaken for data', () => {
  const reply = parseHealthReply(new FrameAssembler().push(hex(STEPS_STOP))!)!;
  assert.equal(reply.stop, true);
  assert.equal(parseStepDay(reply), null);
});

test('stored heart rate decodes to the reading NoiseFit showed', () => {
  const reply = parseHealthReply(new FrameAssembler().push(hex(HR_ONE_READING))!)!;
  assert.deepEqual(parseHeartRate(reply)?.samples, [{ second: 22 * 3600 + 34 * 60 + 8, bpm: 79 }]);
});

test('heart-rate gaps are seconds, with ff/00 filler items for long gaps', () => {
  const at = (h: number, m: number, s: number) => h * 3600 + m * 60 + s;
  assert.deepEqual(parseHeartRate(parseHealthReply(hex(HR_THREE_READINGS))!)?.samples, [
    { second: at(22, 34, 8), bpm: 79 },
    { second: at(22, 52, 43), bpm: 72 },
    { second: at(22, 53, 21), bpm: 79 },
  ]);
});

test('an offset request continues the gap chain from the previous table', () => {
  const at = (h: number, m: number, s: number) => h * 3600 + m * 60 + s;
  const first = parseHeartRate(parseHealthReply(new FrameAssembler().push(hex(HR_ONE_READING))!)!)!;
  assert.deepEqual(first, { date: '2026-11-22', samples: [{ second: at(22, 34, 8), bpm: 79 }], items: 1, endSecond: at(22, 34, 8) });
  const full = parseHealthReply(hex(HR_THREE_READINGS))!;
  const rest = { ...full, itemCount: 6, items: full.items.slice(2) }; // what offset = 1 returns
  const next = parseHeartRate(rest, first)!;
  assert.deepEqual(next.samples, [{ second: at(22, 52, 43), bpm: 72 }, { second: at(22, 53, 21), bpm: 79 }]);
  assert.equal(next.items, 7);
  // a new day starts a new chain from that table's own head
  assert.equal(parseHeartRate(full, { ...first, date: '2026-11-21' })!.samples.length, 3);
});

test('an empty offset reply means nothing new, not a new day (real frames from the 60 s test)', () => {
  const at = (h: number, m: number, s: number) => h * 3600 + m * 60 + s;
  const prev = { date: '2026-11-22', samples: [], items: 101, endSecond: at(23, 44, 31) };
  const empty = nextHeartRate(parseHealthReply(hex(HR_OFFSET_EMPTY))!, prev);
  assert.deepEqual(empty, { table: { ...prev, samples: [] }, restart: false });
  const two = nextHeartRate(parseHealthReply(hex(HR_OFFSET_TWO))!, prev);
  assert.equal(two.restart, false);
  assert.deepEqual(two.table?.samples, [{ second: at(23, 49, 19), bpm: 70 }]);
  assert.equal(two.table?.items, 103);
});

test('live data matches the stored step and distance totals', () => {
  const live = parseLive(hex('02a046010000390600 00e400000000000000000000'.replace(/ /g, '')));
  assert.deepEqual(live, { steps: 326, kcal: 1593, distanceM: 228, activeMin: 0, bpm: 0 });
});

test('heart-rate mode commands match what NoiseFit sent for its two options', () => {
  assert.equal(toHex(hrModeRequest(0x07, 'auto', 0x6b035923)), '33 da ad da ad 01 17 00 09 00 07 00 23 59 03 6b bb 01 00 00 17 3b 00 00 af f5');
  assert.equal(toHex(hrModeRequest(0x1b, 'realtime', 0x6b035a28)), '33 da ad da ad 01 17 00 09 00 1b 00 28 5a 03 6b cc 01 00 00 17 3b 05 00 ba cb');
  // same frame with a 60 s interval: only the interval bytes and the CRC change
  assert.equal(toHex(hrModeRequest(0x1b, 'realtime', 0x6b035a28, 60)).slice(0, 71), '33 da ad da ad 01 17 00 09 00 1b 00 28 5a 03 6b cc 01 00 00 17 3b 3c 00');
  const reply = new FrameAssembler().push(hex('33daaddaad011f0009001b0000000000cc01000017 3b0500010000000400 00001e36'.replace(/ /g, '')))!;
  assert.deepEqual(parseHrModeReply(reply), { mode: 0xcc, intervalSec: 5 });
});

test('legacy commands are padded to 20 bytes', () => {
  assert.equal(toHex(LIVE_REQUEST), '02 a0' + ' 00'.repeat(18));
});

test('stray continuation packets are ignored', () => {
  assert.equal(new FrameAssembler().push(hex(STEPS_PACKETS[1])), null);
});
