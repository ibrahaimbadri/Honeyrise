import test from 'node:test';
import assert from 'node:assert/strict';
import { BEAT_BAND_LIST, BEAT_BANDS, BEAT_CARRIER_HZ, beatSoundscapeId, beatTones, parseBeatId } from './beats.ts';

test('every mode is two tones whose difference is the beat, centred on the carrier', () => {
  for (const band of BEAT_BAND_LIST) {
    const { low, high, beat } = beatTones(band);
    assert.equal(beat, BEAT_BANDS[band]);
    assert.ok(Math.abs(high - low - beat) < 1e-9);
    assert.ok(Math.abs((low + high) / 2 - BEAT_CARRIER_HZ) < 1e-9);
    // The studies used carriers between 100 and 900 Hz; stay well inside that.
    assert.ok(low >= 200 && high <= 400);
  }
});

test('the beat rates sit inside their EEG bands', () => {
  assert.ok(BEAT_BANDS.delta >= 0.5 && BEAT_BANDS.delta <= 4);
  assert.ok(BEAT_BANDS.theta >= 4 && BEAT_BANDS.theta <= 8);
  assert.ok(BEAT_BANDS.alpha >= 8 && BEAT_BANDS.alpha <= 13);
});

test('sound ids round-trip, and unknown ones are rejected', () => {
  assert.deepEqual(parseBeatId(beatSoundscapeId('monaural', 'theta')), { kind: 'monaural', band: 'theta' });
  assert.deepEqual(parseBeatId('binaural-delta'), { kind: 'binaural', band: 'delta' });
  assert.equal(parseBeatId('brown-noise'), null);
  assert.equal(parseBeatId('binaural-gamma'), null);
});
