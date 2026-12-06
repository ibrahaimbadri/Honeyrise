import test from 'node:test';
import assert from 'node:assert/strict';
import { buildHealthStageBlocks, mapStageToHealth } from './healthStages.ts';
import type { SleepEpoch } from './sensorMath.ts';

const BASE = 1_700_000_000_000;

function epoch(stage: SleepEpoch['stage'], index: number): SleepEpoch {
  return {
    timestamp: BASE + (index + 1) * 60_000,
    relativeMinute: index,
    stage,
    respirationBpm: 15,
    movementIntensity: 0.02,
    snoreActive: false,
    breathConfidence: 0.5,
  };
}

test('Sleep Latency maps to AWAKE for Health Connect', () => {
  assert.equal(mapStageToHealth('Sleep Latency'), 'AWAKE');
  assert.equal(mapStageToHealth('Awake'), 'AWAKE');
  assert.equal(mapStageToHealth('Light Sleep'), 'LIGHT');
  // Quiet sleep is not a measured deep stage and REM is not detected: both go out as light sleep.
  assert.equal(mapStageToHealth('Deep Slow-Wave'), 'LIGHT');
  assert.equal(mapStageToHealth('REM'), 'LIGHT');
});

test('consecutive identical stages are merged into one block', () => {
  const epochs = [
    epoch('Sleep Latency', 0),
    epoch('Sleep Latency', 1),
    epoch('Light Sleep', 2),
    epoch('Light Sleep', 3),
    epoch('Deep Slow-Wave', 4),
  ];

  const blocks = buildHealthStageBlocks(epochs);
  assert.equal(blocks.length, 2); // light and quiet sleep merge into one LIGHT block
  assert.deepEqual(blocks[0], {
    startTimeMillis: BASE,
    endTimeMillis: BASE + 2 * 60_000,
    stage: 'AWAKE',
  });
  assert.equal(blocks[1].stage, 'LIGHT');
});

test('blocks never overlap and stay inside the session', () => {
  const epochs = Array.from({ length: 60 }, (_, index) =>
    epoch(index % 5 === 0 ? 'Awake' : index % 3 === 0 ? 'REM' : 'Light Sleep', index)
  );
  const blocks = buildHealthStageBlocks(epochs, BASE, BASE + 60 * 60_000);

  for (let index = 0; index < blocks.length; index++) {
    assert.ok(blocks[index].endTimeMillis > blocks[index].startTimeMillis);
    assert.ok(blocks[index].startTimeMillis >= BASE);
    assert.ok(blocks[index].endTimeMillis <= BASE + 60 * 60_000);
    if (index > 0) {
      assert.ok(blocks[index].startTimeMillis >= blocks[index - 1].endTimeMillis);
    }
  }
});

test('a large gap starts a new block rather than bridging it', () => {
  const first: SleepEpoch = { ...epoch('Light Sleep', 0) };
  const skipped: SleepEpoch = { ...epoch('Light Sleep', 10) }; // 10-minute hole

  const blocks = buildHealthStageBlocks([first, skipped]);
  assert.equal(blocks.length, 2);
});

test('an empty hypnogram produces no stages', () => {
  assert.deepEqual(buildHealthStageBlocks([]), []);
});
