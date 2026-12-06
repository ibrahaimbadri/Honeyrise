/**
 * Honeyrise — sensing engine.
 *
 * HONESTY CONTRACT
 * ────────────────
 * The previous engine returned `13.5 + sin(phase) * 1.8` as "respiration" in
 * every mode, with a hardcoded 0.95 confidence. This one computes a real breath
 * rate from the acoustic amplitude envelope (autocorrelation over a 90 s window)
 * and reports `bpm: 0, confidence: 0, availability: 'no-signal'` when it cannot.
 *
 * The mobile sensor stack is NOT polysomnography. Everything downstream is an
 * estimate and the UI says so.
 */

import { BREATH_MARGINS, breathBandLevels, calibrateMicrophone, computeMovementIndex, emptyTelemetry, pickSonarTones, readCarrier, UNCALIBRATED } from '../utils/sensorMath.ts';
import type { AccelSample, MicCalibration, RespirationTelemetry, SensorAvailability, SensorMode } from '../utils/sensorMath.ts';
import { isNative, onNativeMotion } from './nativeBackgroundService.ts';

export type TelemetryCallback = (telemetry: RespirationTelemetry) => void;

export interface SensorStatus {
  mode: SensorMode;
  availability: SensorAvailability;
  micActive: boolean;
  accelActive: boolean;
  detail: string;
}

const ENVELOPE_HZ = 5;
const ENVELOPE_WINDOW_SECONDS = 90;
const SAMPLE_INTERVAL_MS = 200; // 5 Hz spectral sampling
const EMIT_INTERVAL_MS = 1000;

// Sonar: a steady tone above most adults' hearing, ONE AT A TIME. Two tones
// playing together beat against each other in a small speaker and leave an
// audible buzz at their difference (tones 1 kHz apart leave a 1 kHz buzz), so the
// app never plays two at once: it tries each candidate for two seconds, keeps the
// one this phone reproduces best, and tries again every 20 minutes in case the
// phone moved. 18 kHz is left out: many people can hear it.
// ponytail: fixed candidates and level; these are the knobs if the probe keeps failing.
const SONAR_CANDIDATES_HZ = [19000, 20000, 21000];
const SONAR_GAIN = 0.3;
const SONAR_PROBE_MS = 2000;
const SONAR_REPROBE_MS = 20 * 60_000;
const SONAR_MIN_SNR_DB = 12;

interface SonarTone {
  hz: number;
  osc: OscillatorNode;
  gain: GainNode;
  envelope: number[];
  snrDb: number;
}

/**
 * Breath rate from the amplitude envelope.
 * Looks for the autocorrelation peak between 3 s and 12 s (5-20 breaths/min).
 */
export function estimateBreathRate(
  envelope: number[],
  sampleHz: number,
  minimumConfidence = 0.26
): { bpm: number; confidence: number; periodSeconds: number } {
  if (envelope.length < sampleHz * 20) return { bpm: 0, confidence: 0, periodSeconds: 0 };

  const mean = envelope.reduce((a, b) => a + b, 0) / envelope.length;
  const centred = envelope.map((value) => value - mean);
  const energy = centred.reduce((acc, value) => acc + value * value, 0);
  if (energy <= 1e-9) return { bpm: 0, confidence: 0, periodSeconds: 0 };

  const minLag = Math.round(3 * sampleHz);
  const maxLag = Math.min(Math.round(12 * sampleHz), Math.floor(centred.length / 2));

  let bestLag = 0;
  let bestScore = -Infinity;

  for (let lag = minLag; lag <= maxLag; lag++) {
    let dot = 0;
    let normA = 0;
    let normB = 0;
    for (let i = 0; i < centred.length - lag; i++) {
      dot += centred[i] * centred[i + lag];
      normA += centred[i] * centred[i];
      normB += centred[i + lag] * centred[i + lag];
    }
    const denominator = Math.sqrt(normA * normB);
    if (denominator <= 1e-9) continue;
    const score = dot / denominator;

    // Prefer the shortest strong period to avoid locking onto a 2x harmonic.
    if (score > bestScore * 1.02 || (bestLag === 0 && score > minimumConfidence)) {
      bestScore = score;
      bestLag = lag;
    }
  }

  if (bestLag === 0 || bestScore < minimumConfidence) {
    return { bpm: 0, confidence: 0, periodSeconds: 0 };
  }

  const periodSeconds = bestLag / sampleHz;
  const bpm = 60 / periodSeconds;
  if (bpm < 4 || bpm > 26) return { bpm: 0, confidence: 0, periodSeconds: 0 };

  return {
    bpm: Number(bpm.toFixed(1)),
    confidence: Number(Math.max(0, Math.min(1, bestScore)).toFixed(2)),
    periodSeconds: Number(periodSeconds.toFixed(2)),
  };
}

class SomnaSensorEngine {
  private mode: SensorMode = 'acoustic';
  private isRunning = false;
  private listeners = new Set<TelemetryCallback>();
  private status: SensorStatus = {
    mode: 'acoustic',
    availability: 'no-signal',
    micActive: false,
    accelActive: false,
    detail: 'Not started.',
  };

  // Audio
  private audioCtx: AudioContext | null = null;
  private mediaStream: MediaStream | null = null;
  private analyser: AnalyserNode | null = null;
  /** Long (~0.7 s) time-domain window, so a throttled 1 Hz timer still hears most of each second. */
  private levelAnalyser: AnalyserNode | null = null;
  private lastSampleAt = 0;

  // Sonar
  private sonarEnabled = false;
  private sonarTones: SonarTone[] = [];
  /** The one tone currently in use (null while probing, or when sonar is off). */
  private sonarActive: SonarTone | null = null;
  private sonarProbeIndex = -1;
  private sonarProbeStartedAt = 0;
  private sonarProbeResults: Array<{ hz: number; snrDb: number }> = [];
  private sonarLastProbeAt = 0;
  private sonarDb: Float32Array = new Float32Array(0);

  // Microphone calibration (rolling ~5 min of quiet-level samples)
  private calibration: MicCalibration = UNCALIBRATED;

  // Breathing band with the room's steady noise removed pitch by pitch
  private bandDb: Float32Array = new Float32Array(0);
  private bandNoise: Float32Array = new Float32Array(0);
  /** One breathing series per subtraction margin; the cleanest one is used each second. */
  private bandEnvelopes: number[][] = BREATH_MARGINS.map(() => []);
  private floorRms: number[] = [];
  private floorPeaks: number[] = [];
  private floorFlux: number[] = [];
  private timeBuffer: Float32Array = new Float32Array(1024);
  private freqBuffer: Uint8Array = new Uint8Array(512);

  // Envelope / movement
  private envelope: number[] = [];
  private previousSpectrum: Float32Array | null = null;
  private movementIndex = 0;
  private snoreRatio = 0;
  private sampleTimerId: number | null = null;
  private emitTimerId: number | null = null;
  private lastBreath = { bpm: 0, confidence: 0 };

  // Actigraphy
  private accelWindow: AccelSample[] = [];
  private motionHandler: ((event: DeviceMotionEvent) => void) | null = null;
  private accelActive = false;
  private stopNativeMotion: (() => void) | null = null;
  /** Strongest native movement since the last emit (0..1). */
  private nativeMotionPeak = 0;

  // Visualiser helpers
  private liveRms = 0;
  private tapImpulse = 0;
  private tapDecayTimer: number | null = null;

  // Demo
  private demoPhase = 0;

  /* ----------------------------- status ----------------------------- */

  public getStatus(): SensorStatus {
    return { ...this.status };
  }

  public getMode(): SensorMode {
    return this.mode;
  }

  public getIsRunning(): boolean {
    return this.isRunning;
  }

  public isMicActive(): boolean {
    return Boolean(this.mediaStream && this.analyser);
  }

  public getMicPermissionGranted(): boolean {
    return this.isMicActive();
  }

  public getLiveAudioRms(): number {
    return this.liveRms;
  }

  public getTapImpulse(): number {
    return this.tapImpulse;
  }

  public getLiveTimeDomainData(): Uint8Array {
    if (!this.analyser) return new Uint8Array(0);
    const data = new Uint8Array(this.analyser.fftSize);
    this.analyser.getByteTimeDomainData(data);
    return data;
  }

  /** Starts microphone analysis without starting a full sleep session (visualisers). */
  public async enableLiveMic(): Promise<boolean> {
    if (this.isMicActive()) return true;
    const started = await this.startAudio();
    if (!started) {
      this.setStatus({
        availability: 'permission-denied',
        detail: 'Microphone access was denied.',
      });
      return false;
    }
    this.isRunning = true;
    this.startEmitting();
    this.setStatus({
      availability: 'available',
      micActive: true,
      detail: 'Microphone active.',
    });
    return true;
  }

  public subscribe(callback: TelemetryCallback): () => void {    this.listeners.add(callback);
    return () => this.listeners.delete(callback);
  }

  private emit(telemetry: RespirationTelemetry): void {
    this.listeners.forEach((listener) => {
      try {
        listener(telemetry);
      } catch {
        /* a bad subscriber must not break sensing */
      }
    });
  }

  private setStatus(patch: Partial<SensorStatus>): void {
    this.status = { ...this.status, ...patch };
  }

  /* ------------------------------ start ----------------------------- */

  public async start(mode: SensorMode = this.mode): Promise<boolean> {
    this.stop();
    this.mode = mode;
    this.isRunning = true;
    this.setStatus({ mode, detail: 'Starting sensors…' });

    if (mode === 'demo') {
      this.startDemo();
      return true;
    }

    let micOk = false;
    if (mode === 'acoustic' || mode === 'combined') {
      micOk = await this.startAudio();
      if (micOk && this.sonarEnabled) this.startSonar();
    }

    let accelOk = false;
    if (mode === 'mattress-actigraphy' || mode === 'combined') {
      accelOk = await this.startActigraphy();
    }

    if (!micOk && !accelOk) {
      this.isRunning = false;
      this.setStatus({
        availability: micOk ? 'no-signal' : 'permission-denied',
        micActive: false,
        accelActive: false,
        detail:
          'No sensor could be started. Allow microphone access, or switch to mattress (movement) mode, which needs no permission. Nothing is being simulated.',
      });
      this.emit({ ...emptyTelemetry(mode), availability: 'permission-denied', updatedAt: Date.now() });
      return false;
    }

    this.startEmitting();
    this.setStatus({
      availability: 'available',
      micActive: micOk,
      accelActive: accelOk,
      detail: micOk
        ? 'Listening through the microphone. Keep the phone within 50 cm of the pillow.'
        : 'Reading bed movement from the accelerometer. Breathing is not measurable in this mode.',
    });
    return true;
  }

  private async startAudio(): Promise<boolean> {
    try {
      if (!navigator.mediaDevices?.getUserMedia) {
        this.setStatus({ availability: 'unsupported', detail: 'This browser has no microphone API.' });
        return false;
      }

      this.mediaStream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
          channelCount: 1,
        },
      });

      const AudioCtor =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      // Without sonar this context only LISTENS, so give it no output device at all
      // (`sinkId: none`). Otherwise the phone powers up its speaker or headphone
      // amplifier for a silent stream, which is audible as a faint hiss the moment
      // a night starts, and can push Bluetooth headphones into their call profile.
      // Browsers that do not know the option ignore it and behave as before.
      const ctx = new AudioCtor(
        this.sonarEnabled ? undefined : ({ sinkId: { type: 'none' } } as unknown as AudioContextOptions)
      );
      this.audioCtx = ctx;

      const source = ctx.createMediaStreamSource(this.mediaStream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 2048;
      analyser.smoothingTimeConstant = 0.2;
      source.connect(analyser);
      this.analyser = analyser;
      const level = ctx.createAnalyser();
      level.fftSize = 32768;
      level.smoothingTimeConstant = 0.3;
      // Breath and movement sounds sit well below 8 kHz; this keeps the sonar
      // tone out of the loudness readings.
      const lowpass = ctx.createBiquadFilter();
      lowpass.type = 'lowpass';
      lowpass.frequency.value = 8000;
      source.connect(lowpass);
      lowpass.connect(level);
      this.levelAnalyser = level;
      this.timeBuffer = new Float32Array(level.fftSize);
      this.freqBuffer = new Uint8Array(analyser.frequencyBinCount);

      this.sampleTimerId = window.setInterval(() => this.sampleAcousticFrame(), SAMPLE_INTERVAL_MS);
      return true;
    } catch {
      this.setStatus({
        availability: 'permission-denied',
        detail: 'Microphone access was denied, so sleep sensing cannot run.',
      });
      return false;
    }
  }

  /** Accelerometer gain: 1.5 low, 2.5 normal, 4 high. Uncalibrated per phone and mattress. */
  private motionGain = 2.5;
  public setMotionSensitivity(level: 'low' | 'normal' | 'high'): void {
    this.motionGain = level === 'low' ? 1.5 : level === 'high' ? 4 : 2.5;
  }

  /** Takes effect the next time sensing starts. */
  public setSonarEnabled(enabled: boolean): void {
    this.sonarEnabled = enabled;
  }

  /**
   * Continuous-wave sonar: play one steady inaudible tone and watch how loudly the
   * microphone hears it. Reuses the analyser and the breath-rate fit the acoustic
   * path already has. Starts by probing the candidates one after another.
   */
  private startSonar(): void {
    const ctx = this.audioCtx;
    if (!ctx || !this.analyser || ctx.sampleRate < 44100) return;
    void ctx.resume().catch(() => undefined);

    this.sonarTones = SONAR_CANDIDATES_HZ.filter((hz) => hz < ctx.sampleRate / 2 - 1000).map((hz) => {
      const osc = ctx.createOscillator();
      osc.frequency.value = hz;
      const gain = ctx.createGain();
      gain.gain.value = 0; // silent until it is that tone's turn
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start();
      return { hz, osc, gain, envelope: [], snrDb: 0 };
    });
    this.sonarDb = new Float32Array(this.analyser.frequencyBinCount);
    this.beginSonarProbe();
  }

  /** Ramps one tone's level; ramps (not jumps) so switching never clicks. */
  private setSonarLevel(tone: SonarTone, level: number): void {
    const ctx = this.audioCtx;
    if (!ctx) return;
    const param = tone.gain.gain;
    param.cancelScheduledValues(ctx.currentTime);
    param.setValueAtTime(param.value, ctx.currentTime);
    param.linearRampToValueAtTime(level, ctx.currentTime + 0.3);
  }

  private beginSonarProbe(): void {
    this.sonarActive = null;
    this.sonarProbeResults = [];
    this.sonarProbeIndex = 0;
    this.sonarProbeStartedAt = Date.now();
    this.sonarTones.forEach((tone) => {
      tone.envelope = [];
    });
    if (this.sonarTones[0]) this.setSonarLevel(this.sonarTones[0], SONAR_GAIN);
  }

  /** Called once a second: steps the probe through the tones, one at a time, and re-probes now and then. */
  private advanceSonar(): void {
    if (this.sonarTones.length === 0) return;
    const now = Date.now();

    if (this.sonarProbeIndex >= 0) {
      if (now - this.sonarProbeStartedAt < SONAR_PROBE_MS) return;
      const tone = this.sonarTones[this.sonarProbeIndex];
      this.sonarProbeResults.push({ hz: tone.hz, snrDb: tone.snrDb });
      this.setSonarLevel(tone, 0);
      this.sonarProbeIndex++;
      this.sonarProbeStartedAt = now;
      const next = this.sonarTones[this.sonarProbeIndex];
      if (next) {
        this.setSonarLevel(next, SONAR_GAIN);
        return;
      }
      this.sonarProbeIndex = -1;
      this.finishSonarProbe();
      return;
    }

    if (this.sonarActive && now - this.sonarLastProbeAt > SONAR_REPROBE_MS) this.beginSonarProbe();
  }

  private finishSonarProbe(): void {
    this.sonarLastProbeAt = Date.now();
    const [bestHz] = pickSonarTones(this.sonarProbeResults, SONAR_MIN_SNR_DB, 1);
    const best = this.sonarTones.find((tone) => tone.hz === bestHz) ?? null;

    if (!best) {
      // No tone reaches the microphone: switch the sonar off for good rather than leave a silent speaker stream open.
      for (const tone of this.sonarTones) {
        try {
          tone.osc.stop();
        } catch {
          /* already stopped */
        }
      }
      this.sonarTones = [];
      this.sonarActive = null;
      this.setStatus({
        detail:
          'The sonar tone is not reaching the microphone. Raise the media volume to about half; if that does not help, this phone cannot play it. Listening for breathing sounds instead.',
      });
      return;
    }

    best.envelope = [];
    this.sonarActive = best;
    this.setSonarLevel(best, SONAR_GAIN);
    this.setStatus({
      detail: `Sonar is on (${best.hz / 1000} kHz): one inaudible tone is reading your breathing. Keep the phone within 50 cm, speaker towards you.`,
    });
  }

  private async startActigraphy(): Promise<boolean> {
    if (isNative) {
      // The Android tracking service samples the accelerometer; WebView
      // `devicemotion` events stop as soon as the screen turns off.
      this.stopNativeMotion = await onNativeMotion((jerk) => {
        this.nativeMotionPeak = Math.max(this.nativeMotionPeak, Math.min(1, jerk * this.motionGain));
      });
      this.accelActive = true;
      return true;
    }

    if (typeof window === 'undefined' || !('DeviceMotionEvent' in window)) {
      return false;
    }

    // iOS requires an explicit, gesture-driven permission request.
    const MotionCtor = window.DeviceMotionEvent as unknown as {
      requestPermission?: () => Promise<'granted' | 'denied'>;
    };
    if (typeof MotionCtor.requestPermission === 'function') {
      try {
        const permission = await MotionCtor.requestPermission();
        if (permission !== 'granted') return false;
      } catch {
        return false;
      }
    }

    this.motionHandler = (event: DeviceMotionEvent) => {
      const acc = event.accelerationIncludingGravity ?? event.acceleration;
      if (!acc || acc.x === null || acc.y === null || acc.z === null) return;
      this.accelWindow.push({ x: acc.x, y: acc.y, z: acc.z });
      if (this.accelWindow.length > 50) this.accelWindow.shift();
    };

    window.addEventListener('devicemotion', this.motionHandler);
    this.accelActive = true;
    return true;
  }

  /* --------------------------- sampling ----------------------------- */

  private sampleAcousticFrame(): void {
    if (!this.analyser || !this.levelAnalyser || !this.audioCtx) return;

    // Background timers are throttled (200 ms becomes 1 s or worse). Count how
    // many 200 ms slots really passed so the envelope keeps a true 5 Hz time base.
    const now = Date.now();
    const steps = this.lastSampleAt
      ? Math.min(25, Math.max(1, Math.round((now - this.lastSampleAt) / SAMPLE_INTERVAL_MS)))
      : 1;
    this.lastSampleAt = now;

    this.levelAnalyser.getFloatTimeDomainData(this.timeBuffer as unknown as Float32Array<ArrayBuffer>);

    let sumSquares = 0;
    let peak = 0;
    for (let i = 0; i < this.timeBuffer.length; i++) {
      const sample = this.timeBuffer[i];
      sumSquares += sample * sample;
      peak = Math.max(peak, Math.abs(sample));
    }
    const rms = Math.sqrt(sumSquares / this.timeBuffer.length);
    this.liveRms = rms;

    // Envelope for breath estimation (mean-removed downstream).
    // Breathing is a soft hiss between about 150 Hz and 2 kHz. Listen only
    // there, and subtract what the empty room sounds like at each pitch, so a
    // fan or mains hum no longer rides along in the breathing signal.
    const levelBin = this.audioCtx.sampleRate / this.levelAnalyser.fftSize;
    const firstBin = Math.round(150 / levelBin);
    const bandBins = Math.round(2000 / levelBin) - firstBin;
    if (this.bandNoise.length !== bandBins) {
      this.bandNoise = new Float32Array(bandBins);
      this.bandDb = new Float32Array(this.levelAnalyser.frequencyBinCount);
    }
    this.levelAnalyser.getFloatFrequencyData(this.bandDb as unknown as Float32Array<ArrayBuffer>);
    const levels = breathBandLevels(this.bandDb, this.bandNoise, firstBin, steps);
    for (let i = 0; i < steps; i++) {
      this.envelope.push(rms); // the unfiltered signal stays a candidate, so this can never do worse than before
      levels.forEach((level, m) => this.bandEnvelopes[m].push(level));
    }
    for (const series of this.bandEnvelopes) {
      while (series.length > ENVELOPE_HZ * ENVELOPE_WINDOW_SECONDS) series.shift();
    }
    const maxEnvelopeSamples = ENVELOPE_HZ * ENVELOPE_WINDOW_SECONDS;
    while (this.envelope.length > maxEnvelopeSamples) this.envelope.shift();

    this.analyser.getByteFrequencyData(this.freqBuffer as unknown as Uint8Array<ArrayBuffer>);
    const binWidth = this.audioCtx.sampleRate / this.analyser.fftSize;
    // With sonar on, ignore everything above 12 kHz for snore and movement.
    const totalBins =
      this.sonarTones.length > 0
        ? Math.min(this.freqBuffer.length, Math.floor(12000 / binWidth))
        : this.freqBuffer.length;

    if (this.sonarTones.length > 0) {
      this.analyser.getFloatFrequencyData(this.sonarDb as unknown as Float32Array<ArrayBuffer>);
      for (const tone of this.sonarTones) {
        const carrier = readCarrier(this.sonarDb, binWidth, tone.hz);
        tone.snrDb = carrier.snrDb;
        if (tone !== this.sonarActive) continue; // only the tone in use feeds the breath fit
        for (let i = 0; i < steps; i++) tone.envelope.push(carrier.level);
        while (tone.envelope.length > ENVELOPE_HZ * ENVELOPE_WINDOW_SECONDS) tone.envelope.shift();
      }
    }

    // Snore band: 50-300 Hz low-frequency periodic energy.
    const lowStart = Math.max(1, Math.floor(50 / binWidth));
    const lowEnd = Math.min(totalBins - 1, Math.ceil(300 / binWidth));
    let lowEnergy = 0;
    let totalEnergy = 0;
    for (let i = 1; i < totalBins; i++) {
      const value = this.freqBuffer[i];
      totalEnergy += value;
      if (i >= lowStart && i <= lowEnd) lowEnergy += value;
    }
    this.snoreRatio = totalEnergy > 0 ? lowEnergy / totalEnergy : 0;

    // Movement: spectral flux between consecutive frames, normalised.
    const spectrum = new Float32Array(totalBins);
    for (let i = 0; i < totalBins; i++) spectrum[i] = this.freqBuffer[i] / 255;
    if (this.previousSpectrum) {
      let flux = 0;
      for (let i = 0; i < totalBins; i++) {
        const delta = spectrum[i] - this.previousSpectrum[i];
        if (delta > 0) flux += delta;
      }
      // Calibrated to this phone and room: subtract what the quiet room produces
      // by itself, and scale the microphone level to the reference phone's.
      const fluxPerBin = flux / totalBins;
      const cal = this.calibration;
      const normalisedFlux = Math.min(1, Math.max(0, fluxPerBin - cal.fluxFloor) / 0.08);
      const transient = Math.min(1, (Math.max(0, peak - cal.peakFloor) * cal.micGain) / 0.35);

      this.floorRms.push(rms);
      this.floorPeaks.push(peak);
      this.floorFlux.push(fluxPerBin);
      if (this.floorRms.length > 1500) {
        this.floorRms.shift();
        this.floorPeaks.shift();
        this.floorFlux.shift();
      }
      // Re-measure every ~10 s, so a fan switching on mid-night is absorbed too.
      if (this.floorRms.length % 50 === 0) {
        this.calibration = calibrateMicrophone(this.floorRms, this.floorPeaks, this.floorFlux);
      }
      const instantaneous = Math.max(normalisedFlux * 0.7, transient * 0.5);
      // Fast attack, slow release so a single toss is not averaged away.
      this.movementIndex = Math.max(instantaneous, this.movementIndex * Math.pow(0.72, steps));
      if (instantaneous > 0.55) this.registerTransientTap(instantaneous);
    }
    this.previousSpectrum = spectrum;
  }

  private startEmitting(): void {
    if (this.emitTimerId !== null) return;

    this.emitTimerId = window.setInterval(() => {
      // Breath estimate from the last 90 s of envelope, at most twice a minute.
      if (this.analyser && this.envelope.length > ENVELOPE_HZ * 30) {
        let estimate = estimateBreathRate(this.envelope, ENVELOPE_HZ);
        // Self-tuning: no margin is chosen by hand. Every version of the
        // breathing signal is fitted and the cleanest rhythm wins.
        for (const series of this.bandEnvelopes) {
          const cleaned = estimateBreathRate(series, ENVELOPE_HZ);
          if (cleaned.confidence > estimate.confidence) estimate = cleaned;
        }
        // Whichever source has the cleanest fit right now wins: breathing sounds
        // or any one of the sonar tones.
        for (const tone of this.sonarTones) {
          if (tone.snrDb < SONAR_MIN_SNR_DB || tone.envelope.length <= ENVELOPE_HZ * 30) continue;
          const sonar = estimateBreathRate(tone.envelope, ENVELOPE_HZ);
          if (sonar.confidence > estimate.confidence) estimate = sonar;
        }
        if (estimate.bpm > 0) {
          // Smooth successive estimates to avoid a jittery number in the UI.
          this.lastBreath = {
            bpm: this.lastBreath.bpm > 0
              ? Number((this.lastBreath.bpm * 0.7 + estimate.bpm * 0.3).toFixed(1))
              : estimate.bpm,
            confidence: estimate.confidence,
          };
        } else {
          this.lastBreath = { bpm: 0, confidence: 0 };
        }
      }

      this.advanceSonar();

      const accelMovement = !this.accelActive
        ? 0
        : isNative
        ? this.nativeMotionPeak
        : computeMovementIndex(this.accelWindow.slice(-20), this.motionGain);
      this.nativeMotionPeak = 0;
      const movementMagnitude = Math.max(this.movementIndex, accelMovement);
      const breathAvailable = this.lastBreath.bpm > 0 && this.lastBreath.confidence >= 0.26;

      const availability: SensorAvailability = breathAvailable
        ? 'available'
        : this.analyser
        ? 'no-signal'
        : this.accelActive
        ? 'available'
        : this.status.availability;

      this.emit({
        bpm: breathAvailable ? this.lastBreath.bpm : 0,
        confidence: breathAvailable ? this.lastBreath.confidence : 0,
        isMoving: movementMagnitude > 0.3,
        movementMagnitude: Number(movementMagnitude.toFixed(2)),
        // Snoring is LOUD low-frequency sound. Without the loudness test, the
        // faint hum of a quiet room (most of what a quiet microphone hears is
        // low-frequency) was flagged as snoring almost every minute.
        snoreDetected:
          this.analyser !== null &&
          this.snoreRatio > 0.55 &&
          this.lastBreath.confidence > 0.3 &&
          this.calibration.floorRms > 0 &&
          this.liveRms > this.calibration.floorRms * 3,
        sensorMode: this.accelActive && this.analyser ? 'combined' : this.analyser ? 'acoustic' : 'mattress-actigraphy',
        availability,
        updatedAt: Date.now(),
      });
    }, EMIT_INTERVAL_MS);
  }

  private startDemo(): void {
    this.setStatus({
      availability: 'demo',
      detail: 'DEMO DATA — obvious synthetic values for exploring the UI. Not a measurement.',
    });
    this.emitTimerId = window.setInterval(() => {
      this.demoPhase += 0.06;
      const bpm = 14 + Math.sin(this.demoPhase) * 1.4;
      this.emit({
        bpm: Number(bpm.toFixed(1)),
        confidence: 0.5,
        isMoving: false,
        movementMagnitude: 0.02,
        snoreDetected: false,
        sensorMode: 'demo',
        availability: 'demo',
        updatedAt: Date.now(),
      });
    }, 1000);
  }

  /* ---------------------------- visual ------------------------------ */

  public registerTransientTap(magnitude = 0.85): void {
    this.tapImpulse = Math.min(1, Math.max(this.tapImpulse, magnitude));
    if (this.tapDecayTimer !== null) return;
    this.tapDecayTimer = window.setInterval(() => {
      this.tapImpulse *= 0.82;
      if (this.tapImpulse < 0.02) {
        this.tapImpulse = 0;
        if (this.tapDecayTimer !== null) {
          window.clearInterval(this.tapDecayTimer);
          this.tapDecayTimer = null;
        }
      }
    }, 50);
  }

  /* ------------------------------ stop ------------------------------ */

  public stop(): void {
    this.isRunning = false;

    if (this.sampleTimerId !== null) {
      window.clearInterval(this.sampleTimerId);
      this.sampleTimerId = null;
    }
    if (this.emitTimerId !== null) {
      window.clearInterval(this.emitTimerId);
      this.emitTimerId = null;
    }
    if (this.tapDecayTimer !== null) {
      window.clearInterval(this.tapDecayTimer);
      this.tapDecayTimer = null;
    }

    this.mediaStream?.getTracks().forEach((track) => {
      try {
        track.stop();
      } catch {
        /* ignore */
      }
    });
    this.mediaStream = null;
    this.analyser = null;
    this.levelAnalyser = null;
    this.lastSampleAt = 0;
    for (const tone of this.sonarTones) {
      try {
        tone.osc.stop();
      } catch {
        /* already stopped */
      }
    }
    this.sonarTones = [];
    this.sonarActive = null;
    this.sonarProbeIndex = -1;
    this.sonarProbeResults = [];
    this.calibration = UNCALIBRATED;
    this.bandNoise = new Float32Array(0);
    this.bandEnvelopes = BREATH_MARGINS.map(() => []);
    this.floorRms = [];
    this.floorPeaks = [];
    this.floorFlux = [];
    this.stopNativeMotion?.();
    this.stopNativeMotion = null;
    this.nativeMotionPeak = 0;

    if (this.audioCtx) {
      const ctx = this.audioCtx;
      this.audioCtx = null;
      ctx.close().catch(() => undefined);
    }

    if (this.motionHandler) {
      window.removeEventListener('devicemotion', this.motionHandler);
      this.motionHandler = null;
    }

    this.accelActive = false;
    this.accelWindow = [];
    this.envelope = [];
    this.previousSpectrum = null;
    this.movementIndex = 0;
    this.snoreRatio = 0;
    this.lastBreath = { bpm: 0, confidence: 0 };
    this.liveRms = 0;
    this.tapImpulse = 0;
  }

  public async setMode(mode: SensorMode): Promise<boolean> {
    const wasRunning = this.isRunning;
    this.stop();
    this.mode = mode;
    if (wasRunning) return this.start(mode);
    return true;
  }
}

export const somnaSensor = new SomnaSensorEngine();
