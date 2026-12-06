/**
 * Honeyrise — sensing types + maths.
 *
 * Honesty rules for this module:
 *  - A stage is an ESTIMATE from movement and breathing acoustics. It is not
 *    polysomnography and must be presented as such in the UI.
 *  - When the microphone is unavailable we report `availability` honestly and
 *    never invent a respiration rate. `bpm: 0` means "unknown", not "13.4".
 */

export type SensorMode = 'acoustic' | 'mattress-actigraphy' | 'combined' | 'demo';

export type SensorAvailability =
  | 'available'
  | 'permission-denied'
  | 'unsupported'
  | 'no-signal'
  | 'demo';

export interface RespirationTelemetry {
  /** Breaths per minute. 0 = not measurable right now. */
  bpm: number;
  /** 0..1 confidence of the breath estimate (autocorrelation peak / SNR). */
  confidence: number;
  isMoving: boolean;
  /** 0..1 normalised motion index for the current sample window. */
  movementMagnitude: number;
  snoreDetected: boolean;
  sensorMode: SensorMode;
  availability: SensorAvailability;
  updatedAt: number;
}

export type SleepStageType = 'Awake' | 'Sleep Latency' | 'Light Sleep' | 'Deep Slow-Wave' | 'REM';

export interface SleepEpoch {
  timestamp: number;
  relativeMinute: number;
  stage: SleepStageType;
  /** 0 when unmeasurable. */
  respirationBpm: number;
  /** 0..1 */
  movementIntensity: number;
  snoreActive: boolean;
  /** 0..1 confidence of the respiration estimate for this epoch. */
  breathConfidence: number;
}

export type SessionEndReason = 'dismissed' | 'snoozed-out' | 'abandoned' | 'error';

export interface SleepSessionSummary {
  id: string;
  startTime: number;
  endTime: number;
  targetWakeTime24: string;
  totalDurationMinutes: number;
  latencyMinutes: number;
  timeInLightMinutes: number;
  timeInDeepMinutes: number;
  timeInRemMinutes: number;
  timeInAwakeMinutes: number;
  sleepEfficiencyPercent: number;
  epochs: SleepEpoch[];
  wakeStage: SleepStageType;
  endReason: SessionEndReason;
  smartWakeFired: boolean;
  averageBreathConfidence: number;
  /** Present when watch heart rate re-scored this night (see heartRateStaging.ts). */
  watch?: WatchNightSummary;
}

export interface WatchNightSummary {
  readings: number;
  notWornMinutes: number;
  /** Lowest 5-minute average while asleep. */
  sleepingLowBpm: number | null;
  avgBpm: number | null;
  rescoredMinutes: number;
  /** Bedtime level: average of the first 15 worn minutes. */
  settleBpm?: number | null;
  firstHalfBpm?: number | null;
  secondHalfBpm?: number | null;
  /** Where the lowest 5 minutes fell, 0 = start of the recording, 1 = end. */
  lowAtFraction?: number | null;
  /** Wake episodes detected from heart-rate surges. */
  surges?: number;
  sleepMinutesWithHr?: number;
}

/* ------------------------------------------------------------------ */
/* Accelerometer maths                                                 */
/* ------------------------------------------------------------------ */

export interface AccelSample {
  x: number;
  y: number;
  z: number;
}

/**
 * Vector-magnitude variance of acceleration WITHOUT gravity, per the spec:
 *   sigma^2 = (1/W) * sum( (|a_i| - mean)^2 )
 *
 * Gravity is removed first by subtracting the window mean per axis, otherwise
 * a phone lying still reads |a| ~= 9.8 and real motion barely registers.
 */
export function computeAccelerometerVariance(accelerations: AccelSample[]): number {
  if (accelerations.length < 2) return 0;

  const count = accelerations.length;
  const mean = accelerations.reduce(
    (acc, sample) => ({ x: acc.x + sample.x / count, y: acc.y + sample.y / count, z: acc.z + sample.z / count }),
    { x: 0, y: 0, z: 0 }
  );

  const magnitudes = accelerations.map((sample) =>
    Math.sqrt(
      (sample.x - mean.x) ** 2 + (sample.y - mean.y) ** 2 + (sample.z - mean.z) ** 2
    )
  );
  const meanMagnitude = magnitudes.reduce((a, b) => a + b, 0) / count;
  const variance =
    magnitudes.reduce((acc, magnitude) => acc + (magnitude - meanMagnitude) ** 2, 0) / count;

  return Number(variance.toFixed(4));
}

/**
 * Jarring (jerk) based motion index: the mean absolute frame-to-frame change in
 * acceleration magnitude, normalised to 0..1. Robust to slow orientation drift
 * and much more sensitive to a real body movement than raw variance.
 */
export function computeMovementIndex(accelerations: AccelSample[], gain = 2.5): number {
  if (accelerations.length < 3) return 0;

  const magnitudes = accelerations.map((sample) =>
    Math.sqrt(sample.x ** 2 + sample.y ** 2 + sample.z ** 2)
  );

  let jerkSum = 0;
  for (let i = 1; i < magnitudes.length; i++) {
    jerkSum += Math.abs(magnitudes[i] - magnitudes[i - 1]);
  }
  const meanJerk = jerkSum / (magnitudes.length - 1);
  return Number(Math.min(1, meanJerk * gain).toFixed(3));
}

/* ------------------------------------------------------------------ */
/* Sleep-onset latency (EMA, spec section 2.2)                         */
/* ------------------------------------------------------------------ */

/**
 * L_onset^(k+1) = (1 - alpha) * L_onset^(k) + alpha * L_measured
 * Alpha defaults to 0.2 as specified. Range matches the settings clamp.
 */
export function computeLatencyEMA(currentLatency: number, measuredLatency: number, alpha = 0.2): number {
  const safeAlpha = Math.max(0.01, Math.min(1, alpha));
  const safeMeasured = Math.max(0, Math.min(90, measuredLatency));
  const updated = (1 - safeAlpha) * currentLatency + safeAlpha * safeMeasured;
  return Number(Math.max(0, Math.min(90, updated)).toFixed(1));
}

/**
 * Cycle-length EMA used when a night yields a usable cycle estimate.
 * Kept separate from the latency EMA so both can converge independently.
 */
export function computeCycleEMA(
  currentCycle: number,
  measuredCycle: number,
  confidence: number,
  alpha = 0.15
): number {
  const effectiveAlpha = Math.max(0.02, Math.min(0.4, alpha * Math.max(0.2, Math.min(1, confidence))));
  const updated = (1 - effectiveAlpha) * currentCycle + effectiveAlpha * Math.max(60, Math.min(130, measuredCycle));
  return Number(Math.max(60, Math.min(130, updated)).toFixed(2));
}

/* ------------------------------------------------------------------ */
/* Stage classification (pure, testable)                               */
/* ------------------------------------------------------------------ */

export interface StageClassifyInput {
  previousStage: SleepStageType;
  minutesSinceInBed: number;
  /** Consecutive epochs with movement below LIGHT_MOVEMENT. */
  lowMovementRun: number;
  /** Consecutive epochs with movement above AWAKE_MOVEMENT. */
  highMovementRun: number;
  movementIndex: number;
  breathBpm: number;
  breathConfidence: number;
  snoreRatio: number;
  /**
   * This sleeper's typical breathing rate tonight (median of confident sleep
   * minutes so far). 0 or absent = not known yet, so the fixed limits apply.
   */
  baselineBpm?: number;
  /** True once the sleeper has fallen asleep tonight; going back to sleep is then quicker. */
  hasSlept?: boolean;
}

export const STAGE_THRESHOLDS = {
  awakeMovement: 0.32,
  lightMovement: 0.14,
  awakeRunEpochs: 2,
  onsetRunEpochs: 8,
  // After a mid-night awakening, 3 still minutes are enough. Demanding the full
  // 8 again turned every cough or turn into nine minutes "awake".
  reOnsetRunEpochs: 3,
  onsetMinMinutes: 6,
  deepRunEpochs: 12,
  deepMinMinutes: 25,
  deepMaxBpm: 15.5,
  deepMinBpm: 10.5,
  minBreathConfidence: 0.3,
  // Relative to the sleeper's own baseline. People breathe at very different
  // resting rates, so a fixed "15.6 = REM" marks fast breathers as REM all night
  // and slow breathers never.
  // ponytail: ratios are physiologically plausible (REM breathing runs faster than
  // NREM) but unvalidated; tune against a real sleep recording when one is available.
  deepBaselineMaxRatio: 1.02,
  deepBaselineMinRatio: 0.7,
  baselineMinEpochs: 20,
} as const;

/**
 * Classifies one 1-minute epoch. Deliberately conservative: when breathing is
 * unmeasurable it falls back to movement-only staging and returns LIGHT rather
 * than inventing deep sleep.
 */
export function classifyEpoch(input: StageClassifyInput): SleepStageType {
  const {
    previousStage,
    minutesSinceInBed,
    lowMovementRun,
    highMovementRun,
    movementIndex,
    breathBpm,
    breathConfidence,
    snoreRatio,
  } = input;

  const baseline = input.baselineBpm ?? 0;
  const deepMinBpm = baseline > 0 ? baseline * STAGE_THRESHOLDS.deepBaselineMinRatio : STAGE_THRESHOLDS.deepMinBpm;
  const deepMaxBpm = baseline > 0 ? baseline * STAGE_THRESHOLDS.deepBaselineMaxRatio : STAGE_THRESHOLDS.deepMaxBpm;

  // 1. Awakening / arousal: sustained gross movement.
  if (highMovementRun >= STAGE_THRESHOLDS.awakeRunEpochs || movementIndex >= 0.5) {
    return 'Awake';
  }

  const breathKnown = breathConfidence >= STAGE_THRESHOLDS.minBreathConfidence && breathBpm > 0;

  // 2. Sleep onset: sustained stillness (and, when available, calm breathing).
  if (previousStage === 'Awake' || previousStage === 'Sleep Latency') {
    const stillEnough =
      lowMovementRun >= (input.hasSlept ? STAGE_THRESHOLDS.reOnsetRunEpochs : STAGE_THRESHOLDS.onsetRunEpochs);
    const calmBreath = !breathKnown || breathBpm <= 17;
    if (stillEnough && calmBreath && minutesSinceInBed >= STAGE_THRESHOLDS.onsetMinMinutes) {
      return 'Light Sleep';
    }
    return 'Sleep Latency';
  }

  // 3. Established sleep.
  if (minutesSinceInBed < STAGE_THRESHOLDS.deepMinMinutes) {
    return 'Light Sleep';
  }

  const deepConditions =
    lowMovementRun >= STAGE_THRESHOLDS.deepRunEpochs &&
    breathKnown &&
    breathBpm >= deepMinBpm &&
    breathBpm <= deepMaxBpm &&
    snoreRatio < 0.45 &&
    movementIndex < STAGE_THRESHOLDS.lightMovement;

  if (deepConditions) return 'Deep Slow-Wave';

  // No REM. A model trained on 100 sleep-lab nights could not tell REM from
  // light sleep using breathing, even from a clean chest belt (see
  // research/sleep_model). Claiming it from a phone microphone would be a guess.
  return 'Light Sleep';
}

/* ------------------------------------------------------------------ */
/* Session summary                                                     */
/* ------------------------------------------------------------------ */

/**
 * Builds a summary from wall-clock time, not epoch count: a throttled or
 * suspended interval must not silently shorten the night.
 */
export function summarizeSleepSession(
  sessionId: string,
  startTime: number,
  endTime: number,
  targetWakeTime24: string,
  epochs: SleepEpoch[],
  options: {
    endReason?: SessionEndReason;
    smartWakeFired?: boolean;
  } = {}
): SleepSessionSummary {
  let light = 0;
  let deep = 0;
  let rem = 0;
  let awake = 0;
  let breathConfidenceSum = 0;
  let breathSamples = 0;

  for (const epoch of epochs) {
    if (epoch.stage === 'Light Sleep') light++;
    else if (epoch.stage === 'Deep Slow-Wave') deep++;
    else if (epoch.stage === 'REM') rem++;
    else awake++;
    breathConfidenceSum += epoch.breathConfidence;
    breathSamples++;
  }

  const elapsedMinutes = Math.max(1, Math.round((endTime - startTime) / 60000));
  const totalDurationMinutes = Math.max(elapsedMinutes, epochs.length);
  const totalSleepMinutes = light + deep + rem;
  const sleepEfficiencyPercent = Math.min(
    100,
    Math.max(0, Math.round((totalSleepMinutes / Math.max(1, totalDurationMinutes)) * 100))
  );

  // Latency = wall-clock minutes from lights-out to the first sleep epoch.
  let latencyMinutes = 0;
  const firstSleep = epochs.find((epoch) => epoch.stage !== 'Awake' && epoch.stage !== 'Sleep Latency');
  if (firstSleep) {
    latencyMinutes = Math.max(0, Math.round((firstSleep.timestamp - startTime) / 60000));
  } else if (epochs.length > 0) {
    latencyMinutes = totalDurationMinutes;
  }

  const wakeStage = epochs.length > 0 ? epochs[epochs.length - 1].stage : 'Light Sleep';

  return {
    id: sessionId,
    startTime,
    endTime,
    targetWakeTime24,
    totalDurationMinutes,
    latencyMinutes,
    timeInLightMinutes: light,
    timeInDeepMinutes: deep,
    timeInRemMinutes: rem,
    timeInAwakeMinutes: Math.max(awake, Math.max(0, totalDurationMinutes - (light + deep + rem))),
    sleepEfficiencyPercent,
    epochs,
    wakeStage,
    endReason: options.endReason ?? 'dismissed',
    smartWakeFired: Boolean(options.smartWakeFired),
    averageBreathConfidence:
      breathSamples > 0 ? Number((breathConfidenceSum / breathSamples).toFixed(2)) : 0,
  };
}

/* ------------------------------------------------------------------ */
/* Sonar                                                               */
/* ------------------------------------------------------------------ */

/**
 * Reads the sonar carrier out of one FFT frame (magnitudes in dB).
 * `level` is the linear carrier amplitude: breathing moves the chest a few
 * millimetres, which changes how the reflected tone adds to the direct one, so
 * this value rises and falls once per breath. `snrDb` compares the carrier with
 * the bins either side and says whether the microphone hears the tone at all.
 */
export function readCarrier(
  db: Float32Array,
  binWidthHz: number,
  carrierHz: number
): { level: number; snrDb: number } {
  const centre = Math.round(carrierHz / binWidthHz);
  if (centre < 12 || centre + 12 >= db.length) return { level: 0, snrDb: 0 };

  let peak = -Infinity;
  for (let i = centre - 2; i <= centre + 2; i++) peak = Math.max(peak, db[i]);

  let noise = 0;
  let count = 0;
  for (let i = centre - 12; i <= centre + 12; i++) {
    if (Math.abs(i - centre) >= 6 && Number.isFinite(db[i])) {
      noise += db[i];
      count++;
    }
  }
  if (!Number.isFinite(peak) || count === 0) return { level: 0, snrDb: 0 };
  return { level: 10 ** (peak / 20), snrDb: peak - noise / count };
}

/** Keeps the tones this phone actually reproduces: strongest first, at most `max`. */
export function pickSonarTones(
  measured: Array<{ hz: number; snrDb: number }>,
  minSnrDb: number,
  max: number
): number[] {
  return measured
    .filter((tone) => tone.snrDb >= minSnrDb)
    .sort((a, b) => b.snrDb - a.snrDb)
    .slice(0, max)
    .map((tone) => tone.hz);
}

/* ------------------------------------------------------------------ */
/* Microphone calibration                                              */
/* ------------------------------------------------------------------ */

export interface MicCalibration {
  /** Multiplier that brings this phone's microphone level to the reference phone's. */
  micGain: number;
  /** Level of the quiet room (0 = not measured yet). */
  floorRms: number;
  /** Loudest sample level the quiet room produces by itself. */
  peakFloor: number;
  /** Spectral flicker the quiet room produces by itself (fan, hiss). */
  fluxFloor: number;
}

export const UNCALIBRATED: MicCalibration = { micGain: 1, floorRms: 0, peakFloor: 0, fluxFloor: 0 };

// ponytail: the quiet-room level the fixed movement thresholds were written for.
// It is an assumed value, not a measured one; adjust it if movement reads too
// high or too low on every phone.
const REFERENCE_FLOOR_RMS = 0.003;

function percentile(values: number[], fraction: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * fraction))];
}

/**
 * Relative microphone calibration from the last few minutes of samples.
 * The 20th percentile is "the room when nothing is happening": a sleeper is
 * still most of the time, so tossing and snoring do not raise it.
 */
export function calibrateMicrophone(rms: number[], peaks: number[], flux: number[]): MicCalibration {
  if (rms.length < 150) return UNCALIBRATED; // under 30 s of audio: keep the defaults
  const floor = percentile(rms, 0.2);
  if (floor <= 0) return UNCALIBRATED;
  return {
    micGain: Math.min(4, Math.max(0.25, REFERENCE_FLOOR_RMS / floor)),
    floorRms: floor,
    peakFloor: percentile(peaks, 0.2),
    fluxFloor: percentile(flux, 0.2),
  };
}

/* ------------------------------------------------------------------ */
/* Room-noise subtraction for the breathing signal                     */
/* ------------------------------------------------------------------ */

// How fast the remembered room level may creep up, per 200 ms. Slow enough
// that a breath (1-2 s) cannot drag it up; fast enough that a fan switching
// on is absorbed within a few minutes.
const NOISE_RISE_PER_STEP = 1.002;
// How much of the remembered room level to subtract. No single value suits
// every room and every sleeper: too little lets noise flicker pass as
// breathing, too much erases faint breathing. So all of these are computed
// side by side and the caller uses whichever yields the cleanest rhythm.
export const BREATH_MARGINS = [1, 1.5, 2.5];

/**
 * Loudness of the breathing band with the room removed (spectral subtraction),
 * one value per entry of BREATH_MARGINS.
 *
 * `db` is one FFT frame in dB, `noise` holds the remembered quiet-room power
 * for each bin of the band starting at `firstBin` and is updated in place: it
 * drops quickly to any quieter level it hears and creeps up slowly otherwise,
 * so it settles on what each pitch sounds like between breaths. A steady fan or
 * hum is removed pitch by pitch; what is left is sound that comes and goes.
 */
export function breathBandLevels(db: Float32Array, noise: Float32Array, firstBin: number, steps = 1): number[] {
  const rise = Math.pow(NOISE_RISE_PER_STEP, steps);
  const cleanPower = BREATH_MARGINS.map(() => 0);
  for (let i = 0; i < noise.length; i++) {
    const power = Math.pow(10, db[firstBin + i] / 10);
    if (!Number.isFinite(power)) continue;
    let remembered = noise[i];
    if (remembered === 0) remembered = power; // first frame
    else if (power < remembered) remembered += (power - remembered) * 0.2;
    else remembered *= rise;
    noise[i] = remembered;
    for (let m = 0; m < BREATH_MARGINS.length; m++) {
      const clean = power - BREATH_MARGINS[m] * remembered;
      if (clean > 0) cleanPower[m] += clean;
    }
  }
  return cleanPower.map(Math.sqrt);
}

/**
 * What the app calls each stage on screen. The phone can tell three things
 * apart with some confidence: awake, asleep, and asleep while very still with
 * steady breathing. "Quiet sleep" is that third state; it is not a claim of
 * deep (N3) sleep. Nights recorded before this change may contain REM minutes,
 * which are shown as light sleep.
 */
export function stageLabel(stage: SleepStageType): string {
  switch (stage) {
    case 'Awake':
      return 'Awake';
    case 'Sleep Latency':
      return 'Falling asleep';
    case 'Deep Slow-Wave':
      return 'Quiet sleep';
    default:
      return 'Light sleep';
  }
}

export function emptyTelemetry(mode: SensorMode = 'acoustic'): RespirationTelemetry {
  return {
    bpm: 0,
    confidence: 0,
    isMoving: false,
    movementMagnitude: 0,
    snoreDetected: false,
    sensorMode: mode,
    availability: 'no-signal',
    updatedAt: Date.now(),
  };
}
