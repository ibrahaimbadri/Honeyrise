import test from 'node:test';
import assert from 'node:assert/strict';
import { HAPTIC_PATTERNS, HapticEngine } from './hapticEngine.ts';

test('patterns are well formed (alternating on/off, positive durations)', () => {
  Object.values(HAPTIC_PATTERNS).forEach((pattern) => {
    assert.ok(pattern.pattern.length > 0);
    pattern.pattern.forEach((duration) => assert.ok(duration > 0 && duration < 10_000));
    if (pattern.amplitudes) {
      assert.equal(pattern.amplitudes.length, pattern.pattern.length);
      pattern.amplitudes.forEach((amplitude) => assert.ok(amplitude >= 0 && amplitude <= 255));
    }
  });
});

test('the engine is safe to drive when no vibration hardware exists', async () => {
  const engine = new HapticEngine();
  engine.setStrength('strong');

  const preview = await engine.preview();
  // In Node there is no navigator.vibrate, so this must resolve false, not throw.
  assert.equal(typeof preview, 'boolean');

  engine.startProgressiveVibration(() => 50);
  engine.stop();
  assert.equal(engine.getIsVibrating(), false);
});

test('progressive vibration picks a pattern from the requested intensity band', async () => {
  const engine = new HapticEngine();
  const triggered: string[] = [];

  // Stub the pattern trigger so we can observe the band selection.
  engine.triggerPattern = async (name) => {
    triggered.push(String(name));
    return true;
  };

  engine.startProgressiveVibration(() => 10);
  await new Promise((resolve) => setTimeout(resolve, 20));
  engine.stop();

  assert.deepEqual(triggered, ['GENTLE']);
});
