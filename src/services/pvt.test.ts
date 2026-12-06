import test from 'node:test';
import assert from 'node:assert/strict';
import { PVT_LAPSE_MS, describePvt, scorePvt } from './pvt.ts';

test('false starts are excluded from the reaction median', () => {
  const result = scorePvt([
    { reactionMs: null, falseStart: true },
    { reactionMs: 200, falseStart: false },
    { reactionMs: 220, falseStart: false },
    { reactionMs: 240, falseStart: false },
  ]);

  assert.equal(result.validTrials, 3);
  assert.equal(result.falseStarts, 1);
  assert.equal(result.medianMs, 220);
});

test('sub-120 ms responses are treated as anticipations, not fast reactions', () => {
  const result = scorePvt([
    { reactionMs: 80, falseStart: false },
    { reactionMs: 300, falseStart: false },
  ]);

  assert.equal(result.validTrials, 1);
  assert.equal(result.medianMs, 300);
});

test('lapses are counted explicitly and do not hide the median', () => {
  const result = scorePvt([
    { reactionMs: 210, falseStart: false },
    { reactionMs: 230, falseStart: false },
    { reactionMs: 260, falseStart: false },
    { reactionMs: 900, falseStart: false },
  ]);

  assert.equal(result.lapses, 1);
  assert.ok(result.medianMs < PVT_LAPSE_MS);
  assert.equal(result.meanMs, 400);
});

test('an empty test reports zero rather than a plausible default', () => {
  const result = scorePvt([]);
  assert.equal(result.medianMs, 0);
  assert.equal(result.validTrials, 0);
  assert.match(describePvt(result), /No valid trials/);
});
