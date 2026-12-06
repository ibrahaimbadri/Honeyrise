import test from 'node:test';
import assert from 'node:assert/strict';
import { breathBandLevels, calibrateMicrophone, classifyEpoch, pickSonarTones, readCarrier } from './sensorMath.ts';

test('quiet sleep is judged against each sleeper personal breathing rate, and REM is never claimed', () => {
  const still = {
    previousStage: 'Light Sleep' as const,
    minutesSinceInBed: 120,
    lowMovementRun: 20,
    highMovementRun: 0,
    movementIndex: 0.02,
    breathConfidence: 0.6,
    snoreRatio: 0.05,
  };
  // Slow breather (baseline 12): 13.2 is clearly faster than their norm.
  assert.equal(classifyEpoch({ ...still, breathBpm: 13.2, baselineBpm: 12 }), 'Light Sleep');
  // Fast breather (baseline 17): 17 is just their norm, not REM. The fixed limit called this REM.
  assert.equal(classifyEpoch({ ...still, breathBpm: 17, baselineBpm: 17 }), 'Deep Slow-Wave');
  assert.equal(classifyEpoch({ ...still, breathBpm: 17 }), 'Light Sleep');
  // In between the two limits is light sleep.
  assert.equal(classifyEpoch({ ...still, breathBpm: 17.8, baselineBpm: 17 }), 'Light Sleep');
});

test('sonar carrier is read from its bin and compared with the noise around it', () => {
  const binWidth = 48000 / 2048;
  const db = new Float32Array(1024).fill(-90);
  db[Math.round(19000 / binWidth)] = -40;

  const heard = readCarrier(db, binWidth, 19000);
  assert.ok(Math.abs(heard.snrDb - 50) < 0.01);
  assert.ok(Math.abs(heard.level - 0.01) < 1e-6);

  // No tone: the microphone cannot hear the speaker, so sonar must not be trusted.
  assert.ok(readCarrier(new Float32Array(1024).fill(-90), binWidth, 19000).snrDb < 1);
  // Carrier outside the spectrum (low sample rate) is reported as absent.
  assert.equal(readCarrier(new Float32Array(256), binWidth, 19000).level, 0);
});

test('sonar keeps only the tones the phone reproduces, strongest first', () => {
  const measured = [
    { hz: 18000, snrDb: 30 },
    { hz: 19000, snrDb: 41 },
    { hz: 20000, snrDb: 18 },
    { hz: 21000, snrDb: 4 }, // this speaker cannot play 21 kHz
  ];
  assert.deepEqual(pickSonarTones(measured, 12, 3), [19000, 18000, 20000]);
  assert.deepEqual(pickSonarTones(measured, 12, 2), [19000, 18000]);
  assert.deepEqual(pickSonarTones([{ hz: 19000, snrDb: 3 }], 12, 3), []);
});

test('microphone calibration follows the quiet level, not the loud moments', () => {
  // A hot microphone: quiet room at 0.012 with a few loud tosses mixed in.
  const rms = Array.from({ length: 300 }, (_, i) => (i % 25 === 0 ? 0.3 : 0.012));
  const peaks = rms.map((value) => value * 3);
  const flux = rms.map((value) => (value > 0.1 ? 0.2 : 0.01));
  const cal = calibrateMicrophone(rms, peaks, flux);
  assert.ok(Math.abs(cal.micGain - 0.25) < 1e-9); // four times hotter than the reference: scaled down
  assert.ok(Math.abs(cal.peakFloor - 0.036) < 1e-9);
  assert.equal(cal.fluxFloor, 0.01);

  // Under 30 s of audio there is nothing to calibrate from yet.
  assert.equal(calibrateMicrophone(rms.slice(0, 100), peaks, flux).micGain, 1);
});

test('falling back asleep after a brief awakening takes 3 still minutes, not 8', () => {
  const afterArousal = {
    previousStage: 'Awake' as const,
    minutesSinceInBed: 200,
    lowMovementRun: 3,
    highMovementRun: 0,
    movementIndex: 0.02,
    breathBpm: 14,
    breathConfidence: 0.6,
    snoreRatio: 0,
  };
  assert.equal(classifyEpoch({ ...afterArousal, hasSlept: true }), 'Light Sleep');
  // The first time tonight still needs the full run.
  assert.equal(classifyEpoch({ ...afterArousal, hasSlept: false }), 'Sleep Latency');
});

test('room noise is subtracted pitch by pitch, leaving the breathing', () => {
  const bins = 64;
  const noise = new Float32Array(bins);
  // The room: quiet hiss everywhere, plus a fan hum 30 dB louder in eight bins.
  const room = (i: number) => (i >= 10 && i < 18 ? -40 : -70);
  const frame = (breathing: boolean) =>
    Float32Array.from({ length: bins }, (_, i) => 10 * Math.log10(10 ** (room(i) / 10) + (breathing ? 1e-6 : 0)));

  let quiet = 0;
  let breath = 0;
  for (let t = 0; t < 200; t++) {
    const breathing = t % 20 < 6; // a breath every 4 s, as 5 Hz frames
    const level = breathBandLevels(frame(breathing), noise, 0)[1];
    if (t >= 100) {
      if (breathing) breath = Math.max(breath, level);
      else quiet = Math.max(quiet, level);
    }
  }
  assert.equal(quiet, 0); // the fan and the hiss are gone
  assert.ok(breath > 0.004); // the breath (1e-6 per bin, far below the fan) is still there
});
