import test from 'node:test';
import assert from 'node:assert/strict';
import { somnaSleepStageEngine } from './sleepStageEngine.ts';
import { computeNextDeadline } from '../utils/sleepMath.ts';

/** Drives one epoch with the engine sitting in `from`, with a big movement (=> Awake). */
function arousalFrom(from: string): void {
  const engine = somnaSleepStageEngine as unknown as {
    currentStage: string;
    buffer: { movement: number[] };
    onsetRecorded: boolean;
    closeEpoch: (end: number) => void;
  };
  engine.onsetRecorded = true; // the sleeper has been asleep tonight
  engine.currentStage = from;
  engine.buffer.movement.push(0.9);
  engine.closeEpoch(Date.now());
}

test('smart wake is offered on every stir once asleep, and keeps being offered until accepted', () => {
  const offers: string[] = [];
  let accept = false;
  somnaSleepStageEngine.setEvents({
    onSmartWakeCandidate: (stage) => {
      offers.push(stage);
      return accept;
    },
  });

  arousalFrom('Light Sleep'); // outside the window: the alarm service declines, the chance is not burned
  arousalFrom('Deep Slow-Wave');
  assert.equal(offers.length, 2);

  accept = true;
  arousalFrom('Light Sleep'); // inside the window: accepted
  arousalFrom('Light Sleep'); // already fired, no further offers
  assert.equal(offers.length, 3);
});

test('a minute with no telemetry holds the stage instead of counting as stillness', () => {
  const engine = somnaSleepStageEngine as unknown as {
    currentStage: string;
    lowMovementRun: number;
    epochs: Array<{ stage: string }>;
    buffer: { movement: number[] };
    closeEpoch: (end: number) => void;
  };
  engine.currentStage = 'Sleep Latency';
  engine.lowMovementRun = 0;
  engine.buffer.movement = [];
  for (let i = 0; i < 30; i++) engine.closeEpoch(Date.now());
  assert.equal(engine.currentStage, 'Sleep Latency');
  assert.equal(engine.lowMovementRun, 0);
  assert.equal(engine.epochs.at(-1)?.stage, 'Sleep Latency');
});

test('re-arming from the original wake time after an early wake lands on the next day', () => {
  const wake = new Date(2026, 10, 12, 6, 30, 0, 0);
  const next = computeNextDeadline(wake, '06:30', []);
  assert.equal(next - wake.getTime(), 24 * 60 * 60 * 1000);
});

test('one snoring second or one loud instant does not spoil the minute', () => {
  const engine = somnaSleepStageEngine as unknown as {
    currentStage: string;
    epochs: Array<{ stage: string; snoreActive: boolean }>;
    buffer: { movement: number[]; snore: number };
    highMovementRun: number;
    closeEpoch: (end: number) => void;
  };
  engine.currentStage = 'Light Sleep';
  engine.buffer.movement = [...Array(59).fill(0.01), 0.6]; // a single cough
  engine.buffer.snore = 1;
  engine.highMovementRun = 0; // earlier tests left the shared engine mid-arousal
  engine.closeEpoch(Date.now());
  const last = engine.epochs.at(-1);
  assert.equal(last?.stage, 'Light Sleep');
  assert.equal(last?.snoreActive, false);
});
