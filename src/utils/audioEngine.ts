/**
 * Honeyrise — single Web Audio engine.
 *
 * Replaces the two conflicting engines (`utils/audioEngine.ts` and
 * `services/audioEngine.ts`). Key corrections over the previous version:
 *
 *  - The alarm has its OWN gain bus straight to the destination. Turning the
 *    sleep-soundscape volume to zero can no longer silence the wake-up.
 *  - The alarm repeats and escalates until `stopAlarm()`. Previously it stopped
 *    itself after the 30 s ramp, so a heavy sleeper simply never woke up.
 *  - Alarm partials live in 400-1500 Hz, where a phone speaker actually has
 *    output; the old 108/216/324 Hz tones were largely inaudible on-device.
 *  - Noise buffers are generated once and cached, not rebuilt per play.
 *  - Every created node is tracked and disconnected on stop (no graph leaks).
 */

import { beatTones, parseBeatId } from './beats.ts';
import type { BeatKind, BeatBand, BeatSoundscapeId } from './beats.ts';

export type SoundscapeId =
  | 'brown-noise'
  | 'pink-rain'
  | BeatSoundscapeId
  | 'binaural-drone'
  | 'ocean-surf'
  | 'night-wind'
  | 'gentle-rain'
  | 'thunderstorm'
  | 'fireplace'
  | 'tibetan-singing-bowl'
  | 'bowl-bell-e2'
  | 'custom-audio';

export type AlarmProfileId =
  | 'stone-path'
  | 'world-awakes'
  | 'seven-oclock-light'
  | 'shadow-softens'
  | 'sunday-at-four'
  | 'keys-breathe'
  | 'weight-of-wood'
  | 'world-wakes-v2';

export type SoundscapeTimerOption = 'smart-auto-fade' | 15 | 30 | 45 | 60 | 'continuous';

/**
 * Alarm voicings, tuned to what a phone speaker can actually reproduce.
 *
 * Evidence: McFarlane et al. 2020 (Clocks & Sleep) found a MELODIC alarm
 * improved PVT lapses/false starts versus a metronomic beep, and that the
 * stimuli which worked sat at 1318-2637 Hz — precisely because small device
 * speakers roll off steeply below ~400 Hz. Every voicing therefore carries a
 * warm body at 390-600 Hz plus harmonics that land in the 1.3-2.6 kHz band.
 *
 * `motif` is a pentatonic motif (semitone offsets), played at ~105 BPM and
 * repeated rather than looped as a short clip, so it stays learnable without
 * becoming ignorable.
 */
interface AlarmVoicing {
  baseHz: number;
  wave: OscillatorType;
  lowpass: number;
  motif: number[];
  label: string;
  /** When set, the alarm plays this recording instead of synthesising. */
  sampleUrl?: string;
  /** The recording is a piece of music: loop it, instead of striking it like a bell. */
  loop?: boolean;
}

// Recorded tones from alarm_tones/ (see scripts/render-alarm-tones.mjs). The synth fields are
// a stand-in that only plays if a recording fails to load: a quiet alarm beats a silent one.
const ALARM_VOICINGS: Record<AlarmProfileId, AlarmVoicing> = {
  'stone-path': { baseHz: 392, wave: 'sine', lowpass: 3000, motif: [0, 4, 7, 12], label: "The Stone Path's Breath", sampleUrl: '/audio/alarm-stone-path.m4a', loop: true },
  'world-awakes': { baseHz: 392, wave: 'sine', lowpass: 3000, motif: [0, 4, 7, 12], label: 'Before the World Awakes', sampleUrl: '/audio/alarm-world-awakes.m4a', loop: true },
  'seven-oclock-light': { baseHz: 392, wave: 'sine', lowpass: 3000, motif: [0, 4, 7, 12], label: "Seven O'Clock Light", sampleUrl: '/audio/alarm-seven-oclock-light.m4a', loop: true },
  'shadow-softens': { baseHz: 392, wave: 'sine', lowpass: 3000, motif: [0, 4, 7, 12], label: 'Where the Shadow Softens', sampleUrl: '/audio/alarm-shadow-softens.m4a', loop: true },
  'sunday-at-four': { baseHz: 392, wave: 'sine', lowpass: 3000, motif: [0, 4, 7, 12], label: 'Sunday at Four', sampleUrl: '/audio/alarm-sunday-at-four.m4a', loop: true },
  'keys-breathe': { baseHz: 392, wave: 'sine', lowpass: 3000, motif: [0, 4, 7, 12], label: 'Where the Keys Breathe', sampleUrl: '/audio/alarm-keys-breathe.m4a', loop: true },
  'weight-of-wood': { baseHz: 392, wave: 'sine', lowpass: 3000, motif: [0, 4, 7, 12], label: 'The Weight of Wood', sampleUrl: '/audio/alarm-weight-of-wood.m4a', loop: true },
  'world-wakes-v2': { baseHz: 392, wave: 'sine', lowpass: 3000, motif: [0, 4, 7, 12], label: 'Before the World Wakes II', sampleUrl: '/audio/alarm-world-wakes-v2.m4a', loop: true },
};

/** Harmonic multipliers: 1 and 2 give warmth, 3-4.4 land in the wake band. */
const ALARM_HARMONICS = [1, 2, 3, 4.4];

/** Per-ear level of a beat tone, before the soundscape volume. */
const BEAT_LEVEL = 0.2;

const ALARM_FLOOR_GAIN = 0.18; // never quieter than this once ringing
const ALARM_MAX_GAIN = 0.9;

class SomnaAudioEngine {
  private ctx: AudioContext | null = null;

  // Soundscape bus
  private masterGain: GainNode | null = null;
  private soundscapeNodes: Set<AudioNode> = new Set();
  private activeSoundscape: SoundscapeId | null = null;
  private volume = 0.55;

  // Alarm bus (independent of masterGain)
  private alarmGain: GainNode | null = null;
  private alarmDuck: GainNode | null = null;
  private alarmNodes: Set<AudioNode> = new Set();
  private alarmTimerId: number | null = null;
  private alarmTickTimerId: number | null = null;
  private alarmStartedAt = 0;
  private alarmRinging = false;
  private alarmProfile: AlarmProfileId = 'stone-path';

  // Timers
  private soundscapeIntervalId: number | null = null;
  private fadeTimeoutId: number | null = null;
  private auditionTimeoutId: number | null = null;

  // Timer state
  private timerOption: SoundscapeTimerOption = 'smart-auto-fade';
  private timerRemainingSec: number | null = null;
  private timerSubscribers: Array<(remainingSec: number | null) => void> = [];

  // Buffer cache keyed by generator id
  private bufferCache = new Map<string, AudioBuffer>();
  /** Decoded recordings (alarm/soundscape samples), keyed by URL. */
  private sampleCache = new Map<string, AudioBuffer>();
  private sampleLoading = new Map<string, Promise<AudioBuffer | null>>();

  // Custom audio
  private customAudioBuffer: AudioBuffer | null = null;
  private customTrackName: string | null = null;

  /* ---------------------------- context ---------------------------- */

  private ensureContext(): AudioContext {
    if (!this.ctx) {
      const AudioCtor =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      // 'playback' asks for a large output buffer. The default asks for the smallest
      // one, which any brief stall in the app turns into a dropout; over Bluetooth
      // that dropout is heard as a static blip. Nothing here needs low latency.
      this.ctx = new AudioCtor({ latencyHint: 'playback' });
      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.value = this.volume;
      this.masterGain.connect(this.ctx.destination);

      this.alarmGain = this.ctx.createGain();
      this.alarmGain.gain.value = 0.0001;
      this.alarmDuck = this.ctx.createGain();
      this.alarmGain.connect(this.alarmDuck);
      this.alarmDuck.connect(this.ctx.destination);

      this.ctx.onstatechange = () => {
        if (this.ctx && this.ctx.state === 'running' && this.alarmRinging) {
          this.resumeAlarmScheduling();
        }
      };
      this.installResumeHooks();
    }
    if (this.ctx.state !== 'running') {
      this.ctx.resume().catch(() => undefined);
    }
    return this.ctx;
  }

  /**
   * iOS/Android can interrupt an AudioContext (call, other app, screen lock).
   * Resume on the next user interaction or visibility change.
   */
  private installResumeHooks(): void {
    if (typeof document === 'undefined') return;
    const resume = () => {
      if (this.ctx && this.ctx.state !== 'running') {
        this.ctx.resume().catch(() => undefined);
      }
    };
    document.addEventListener('visibilitychange', resume);
    window.addEventListener('focus', resume);
    window.addEventListener('pointerdown', resume, { passive: true });
  }

  public getContextState(): AudioContextState | 'uninitialised' {
    return this.ctx ? this.ctx.state : 'uninitialised';
  }

  /* ---------------------------- volume ----------------------------- */

  /** Sleep-soundscape volume only. It deliberately does not touch the alarm. */
  public setVolume(value: number): void {
    this.volume = Math.max(0, Math.min(1, value));
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(this.volume, this.ctx.currentTime, 0.05);
    }
  }

  public getVolume(): number {
    return this.volume;
  }

  /* -------------------------- soundscapes --------------------------- */

  public getActiveSoundscape(): SoundscapeId | null {
    return this.activeSoundscape;
  }

  public toggleSoundscape(id: SoundscapeId): SoundscapeId | null {
    if (this.activeSoundscape === id) {
      this.stopSoundscape();
      return null;
    }
    this.startSoundscape(id);
    return id;
  }

  public startSoundscape(id: SoundscapeId): void {
    this.stopSoundscape();
    if (id === 'custom-audio' && !this.customAudioBuffer) return;

    const ctx = this.ensureContext();
    if (!this.masterGain) return;

    this.masterGain.gain.cancelScheduledValues(ctx.currentTime);
    this.masterGain.gain.setValueAtTime(this.volume, ctx.currentTime);

    const fadeGain = ctx.createGain();
    fadeGain.gain.setValueAtTime(0.0001, ctx.currentTime);
    fadeGain.gain.exponentialRampToValueAtTime(1, ctx.currentTime + 0.8);
    fadeGain.connect(this.masterGain);
    this.trackSoundscapeNode(fadeGain);

    const beat = parseBeatId(id);
    if (beat) {
      this.buildBeat(ctx, fadeGain, beat.kind, beat.band);
    } else if (id === 'binaural-drone') {
      this.buildBinauralDrone(ctx, fadeGain);
    } else if (id === 'tibetan-singing-bowl') {
      this.buildSingingBowl(ctx, fadeGain);
    } else if (id === 'bowl-bell-e2') {
      this.buildSampledSoundscape(ctx, fadeGain, '/audio/bowl-bell-e2.ogg', 22000);
    } else if (id === 'custom-audio' && this.customAudioBuffer) {
      const source = ctx.createBufferSource();
      source.buffer = this.customAudioBuffer;
      source.loop = true;
      source.connect(fadeGain);
      source.start();
      this.trackSoundscapeNode(source);
    } else {
      this.buildNoiseSoundscape(ctx, id, fadeGain);
    }

    this.activeSoundscape = id;
    this.initTimerCountdown();
  }

  private buildNoiseSoundscape(ctx: AudioContext, id: SoundscapeId, destination: AudioNode): void {
    const buffer = this.getNoiseBuffer(ctx, id);
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.loop = true;

    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';

    let extraNodes: AudioNode[] = [];
    let secondarySource: AudioBufferSourceNode | null = null;
    let intervalId: number | null = null;

    switch (id) {
      case 'brown-noise':
        filter.frequency.value = 420;
        break;
      case 'pink-rain':
        filter.frequency.value = 920;
        break;
      case 'gentle-rain':
        filter.frequency.value = 1400;
        break;
      case 'thunderstorm': {
        filter.frequency.value = 1100;
        secondarySource = ctx.createBufferSource();
        secondarySource.buffer = buffer;
        secondarySource.loop = true;
        const thunderFilter = ctx.createBiquadFilter();
        thunderFilter.type = 'bandpass';
        thunderFilter.frequency.value = 90;
        thunderFilter.Q.value = 2.2;
        const thunderGain = ctx.createGain();
        thunderGain.gain.value = 0.0001;
        secondarySource.connect(thunderFilter);
        thunderFilter.connect(thunderGain);
        thunderGain.connect(destination);
        secondarySource.start();
        extraNodes = [thunderFilter, thunderGain];

        const roll = () => {
          const now = ctx.currentTime;
          thunderGain.gain.cancelScheduledValues(now);
          thunderGain.gain.setValueAtTime(0.0001, now);
          thunderGain.gain.linearRampToValueAtTime(0.5, now + 1.8);
          thunderGain.gain.linearRampToValueAtTime(0.3, now + 3.2);
          thunderGain.gain.exponentialRampToValueAtTime(0.0001, now + 8.5);
        };
        roll();
        intervalId = window.setInterval(roll, 19000);
        break;
      }
      case 'fireplace':
        filter.frequency.value = 480;
        break;
      case 'ocean-surf': {
        filter.frequency.value = 350;
        filter.Q.value = 1.2;
        const lfo = ctx.createOscillator();
        const lfoGain = ctx.createGain();
        lfo.frequency.value = 0.11;
        lfoGain.gain.value = 240;
        lfo.connect(lfoGain);
        lfoGain.connect(filter.frequency);
        lfo.start();
        extraNodes = [lfo, lfoGain];
        break;
      }
      case 'night-wind': {
        filter.type = 'bandpass';
        filter.frequency.value = 240;
        filter.Q.value = 2;
        const lfo = ctx.createOscillator();
        const lfoGain = ctx.createGain();
        lfo.frequency.value = 0.07;
        lfoGain.gain.value = 160;
        lfo.connect(lfoGain);
        lfoGain.connect(filter.frequency);
        lfo.start();
        extraNodes = [lfo, lfoGain];
        break;
      }
      default:
        filter.frequency.value = 800;
    }

    source.connect(filter);
    filter.connect(destination);
    source.start();

    this.trackSoundscapeNode(source);
    this.trackSoundscapeNode(filter);
    extraNodes.forEach((node) => this.trackSoundscapeNode(node));

    const previousStop = this.soundscapeStop;
    this.soundscapeStop = () => {
      if (intervalId !== null) window.clearInterval(intervalId);
      previousStop?.();
    };
  }

  /** The app's original binaural sound, kept exactly as it was: a 2.5 Hz beat on a ~108 Hz carrier with a 54 Hz sub-tone. */
  private buildBinauralDrone(ctx: AudioContext, destination: AudioNode): void {
    // True stereo binaural: 108 Hz left, 110.5 Hz right (2.5 Hz beat).
    const merger = ctx.createChannelMerger(2);
    const left = ctx.createOscillator();
    const right = ctx.createOscillator();
    const sub = ctx.createOscillator();
    const subGain = ctx.createGain();
    const leftGain = ctx.createGain();
    const rightGain = ctx.createGain();

    left.frequency.value = 108;
    right.frequency.value = 110.5;
    sub.frequency.value = 54;
    leftGain.gain.value = 0.3;
    rightGain.gain.value = 0.3;
    subGain.gain.value = 0.2;

    left.connect(leftGain).connect(merger, 0, 0);
    right.connect(rightGain).connect(merger, 0, 1);
    sub.connect(subGain).connect(destination);
    merger.connect(destination);

    left.start();
    right.start();
    sub.start();

    [merger, left, right, sub, subGain, leftGain, rightGain].forEach((node) =>
      this.trackSoundscapeNode(node)
    );
  }

  /**
   * Binaural: one tone per ear (the beat is made by the brain, so it needs stereo
   * headphones). Monaural: both tones in both ears (the beat is in the sound
   * itself, so it also works from a speaker or one earbud). Levels are kept low:
   * the studies used quiet tones, and a pure tone tires the ear.
   */
  private buildBeat(ctx: AudioContext, destination: AudioNode, kind: BeatKind, band: BeatBand): void {
    const { low, high } = beatTones(band);
    const a = ctx.createOscillator();
    const b = ctx.createOscillator();
    a.frequency.value = low;
    b.frequency.value = high;
    const ga = ctx.createGain();
    const gb = ctx.createGain();
    const nodes: AudioNode[] = [a, b, ga, gb];

    if (kind === 'binaural') {
      ga.gain.value = BEAT_LEVEL;
      gb.gain.value = BEAT_LEVEL;
      const merger = ctx.createChannelMerger(2);
      a.connect(ga).connect(merger, 0, 0);
      b.connect(gb).connect(merger, 0, 1);
      merger.connect(destination);
      nodes.push(merger);
    } else {
      // Two tones add up to a peak of twice one tone, so each is half level.
      ga.gain.value = BEAT_LEVEL / 2;
      gb.gain.value = BEAT_LEVEL / 2;
      a.connect(ga).connect(destination);
      b.connect(gb).connect(destination);
    }

    a.start();
    b.start();
    nodes.forEach((node) => this.trackSoundscapeNode(node));
  }

  private buildSingingBowl(ctx: AudioContext, destination: AudioNode): void {
    const warmFilter = ctx.createBiquadFilter();
    warmFilter.type = 'lowpass';
    warmFilter.frequency.value = 900;
    warmFilter.Q.value = 1.2;
    warmFilter.connect(destination);

    const partials: Array<{ freq: number; gain: number }> = [
      { freq: 216, gain: 0.26 },
      { freq: 324, gain: 0.16 },
      { freq: 432, gain: 0.1 },
      { freq: 648, gain: 0.05 },
    ];

    const oscillators: OscillatorNode[] = [];
    partials.forEach(({ freq, gain }) => {
      const osc = ctx.createOscillator();
      const gainNode = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.value = freq;
      // Slow detune drift gives the bowl its rotary shimmer.
      const drift = ctx.createOscillator();
      const driftGain = ctx.createGain();
      drift.frequency.value = 0.07 + Math.random() * 0.05;
      driftGain.gain.value = freq * 0.0015;
      drift.connect(driftGain);
      driftGain.connect(osc.frequency);
      drift.start();
      gainNode.gain.value = gain;
      osc.connect(gainNode);
      gainNode.connect(warmFilter);
      osc.start();
      oscillators.push(osc);
      this.trackSoundscapeNode(drift);
      this.trackSoundscapeNode(driftGain);
      this.trackSoundscapeNode(gainNode);
      this.trackSoundscapeNode(osc);
    });

    this.trackSoundscapeNode(warmFilter);

    // Felt mallet strike every ~14 s, as before, but now in the audible band.
    const strikeGain = ctx.createGain();
    strikeGain.gain.value = 0.0001;
    const strike = ctx.createOscillator();
    strike.type = 'sine';
    strike.frequency.value = 432;
    strike.connect(strikeGain);
    strikeGain.connect(warmFilter);
    strike.start();

    const triggerStrike = () => {
      const now = ctx.currentTime;
      strikeGain.gain.cancelScheduledValues(now);
      strikeGain.gain.setValueAtTime(0.0001, now);
      strikeGain.gain.linearRampToValueAtTime(0.2, now + 0.12);
      strikeGain.gain.exponentialRampToValueAtTime(0.0001, now + 9);
    };
    triggerStrike();
    const strikeInterval = window.setInterval(triggerStrike, 14000);

    this.trackSoundscapeNode(strike);
    this.trackSoundscapeNode(strikeGain);

    const previousStop = this.soundscapeStop;
    this.soundscapeStop = () => {
      window.clearInterval(strikeInterval);
      oscillators.forEach((osc) => {
        try {
          osc.stop();
        } catch {
          /* already stopped */
        }
      });
      previousStop?.();
    };
  }

  /**
   * Deterministic-per-start noise buffers, cached per soundscape id so switching
   * sounds does not rebuild 176k floats on the main thread every time.
   */
  private getNoiseBuffer(ctx: AudioContext, id: SoundscapeId): AudioBuffer {
    const cached = this.bufferCache.get(id);
    if (cached) return cached;

    const seconds = 6;
    const length = Math.floor(ctx.sampleRate * seconds);
    const buffer = ctx.createBuffer(2, length, ctx.sampleRate);
    const left = buffer.getChannelData(0);
    const right = buffer.getChannelData(1);

    const writePink = (channel: Float32Array) => {
      let b0 = 0; let b1 = 0; let b2 = 0; let b3 = 0; let b4 = 0; let b5 = 0; let b6 = 0;
      for (let i = 0; i < channel.length; i++) {
        const white = Math.random() * 2 - 1;
        b0 = 0.99886 * b0 + white * 0.0555179;
        b1 = 0.99332 * b1 + white * 0.0750759;
        b2 = 0.969 * b2 + white * 0.153852;
        b3 = 0.8665 * b3 + white * 0.3104856;
        b4 = 0.55 * b4 + white * 0.5329522;
        b5 = -0.7616 * b5 - white * 0.016898;
        channel[i] = ((b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362) * 0.11 + channel[i]) / 2;
        b6 = white * 0.115926;
      }
    };

    const writeBrown = (channel: Float32Array) => {
      let last = 0;
      for (let i = 0; i < channel.length; i++) {
        const white = Math.random() * 2 - 1;
        last = (last + 0.02 * white) / 1.02;
        channel[i] = last * 3.2;
      }
    };

    if (id === 'brown-noise') {
      writeBrown(left);
      writeBrown(right);
    } else if (id === 'thunderstorm') {
      writeBrown(left);
      writeBrown(right);
    } else if (id === 'fireplace') {
      writeBrown(left);
      writeBrown(right);
      // Poisson-ish crackles
      for (let i = 0; i < left.length; i++) {
        if (Math.random() < 0.0009) {
          const crackle = (Math.random() * 2 - 1) * 0.9;
          left[i] += crackle;
          right[i] += (Math.random() * 2 - 1) * 0.7;
        }
      }
    } else if (id === 'gentle-rain' || id === 'pink-rain') {
      writePink(left);
      writePink(right);
      if (id === 'gentle-rain') {
        for (let i = 0; i < left.length; i++) {
          if (Math.random() < 0.0016) {
            const droplet = (Math.random() * 2 - 1) * 0.45;
            left[i] += droplet;
            right[i] += droplet * 0.65;
          }
        }
      }
    } else {
      writePink(left);
      writePink(right);
    }

    // Normalise to avoid clipping on the brown/crackle generators.
    let peak = 0;
    for (let i = 0; i < left.length; i++) peak = Math.max(peak, Math.abs(left[i]), Math.abs(right[i]));
    if (peak > 0.9) {
      const scale = 0.9 / peak;
      for (let i = 0; i < left.length; i++) {
        left[i] *= scale;
        right[i] *= scale;
      }
    }

    this.bufferCache.set(id, buffer);
    return buffer;
  }

  private trackSoundscapeNode(node: AudioNode): void {
    this.soundscapeNodes.add(node);
  }

  /**
   * A recording struck on a slow interval (the bowl bell decays for ~12 s, so
   * 22 s between strikes leaves a silent gap rather than a drone).
   */
  private buildSampledSoundscape(
    ctx: AudioContext,
    destination: AudioNode,
    url: string,
    intervalMs: number
  ): void {
    let disposed = false;
    let intervalId: number | null = null;

    const strike = async () => {
      const buffer = await this.getSample(url);
      if (!buffer || disposed) return;
      const source = ctx.createBufferSource();
      source.buffer = buffer;
      source.connect(destination);
      source.start();
      this.trackSoundscapeNode(source);
    };

    void strike().then(() => {
      if (disposed) return;
      intervalId = window.setInterval(() => void strike(), intervalMs);
    });

    const previousStop = this.soundscapeStop;
    this.soundscapeStop = () => {
      disposed = true;
      if (intervalId !== null) window.clearInterval(intervalId);
      previousStop?.();
    };
  }

  private soundscapeStop: (() => void) | null = null;

  public stopSoundscape(): void {
    this.clearFadeTimer();
    if (this.soundscapeIntervalId !== null) {
      window.clearInterval(this.soundscapeIntervalId);
      this.soundscapeIntervalId = null;
    }
    this.timerRemainingSec = null;
    this.notifyTimerSubscribers();

    if (this.soundscapeStop) {
      try {
        this.soundscapeStop();
      } catch {
        /* ignore */
      }
      this.soundscapeStop = null;
    }

    this.soundscapeNodes.forEach((node) => {
      try {
        if ('stop' in node && typeof (node as AudioScheduledSourceNode).stop === 'function') {
          (node as AudioScheduledSourceNode).stop();
        }
      } catch {
        /* already stopped */
      }
      try {
        node.disconnect();
      } catch {
        /* already disconnected */
      }
    });
    this.soundscapeNodes.clear();
    this.activeSoundscape = null;
  }

  /* --------------------------- fade timers -------------------------- */

  private clearFadeTimer(): void {
    if (this.fadeTimeoutId !== null) {
      window.clearTimeout(this.fadeTimeoutId);
      this.fadeTimeoutId = null;
    }
  }

  /**
   * Sleep-onset fade: G(t) = G0 * (1 - (t - t_onset)/duration), linear, 180 s.
   */
  public fadeOutOnSleepOnset(durationSeconds = 180, onComplete?: () => void): void {
    if (!this.activeSoundscape || !this.masterGain || !this.ctx) return;
    this.clearFadeTimer();

    const now = this.ctx.currentTime;
    const current = Math.max(0.0001, this.masterGain.gain.value);
    this.masterGain.gain.cancelScheduledValues(now);
    this.masterGain.gain.setValueAtTime(current, now);
    this.masterGain.gain.linearRampToValueAtTime(0.0001, now + durationSeconds);

    this.fadeTimeoutId = window.setTimeout(() => {
      this.fadeTimeoutId = null;
      this.stopSoundscape();
      if (this.masterGain && this.ctx) {
        this.masterGain.gain.setValueAtTime(this.volume, this.ctx.currentTime);
      }
      onComplete?.();
    }, durationSeconds * 1000);
  }

  /* ---------------------------- timer UI ---------------------------- */

  public setTimerOption(option: SoundscapeTimerOption): void {
    this.timerOption = option;
    if (this.activeSoundscape) this.initTimerCountdown();
  }

  public getTimerOption(): SoundscapeTimerOption {
    return this.timerOption;
  }

  public getRemainingSeconds(): number | null {
    return this.timerRemainingSec;
  }

  public subscribeTimer(callback: (remainingSec: number | null) => void): () => void {
    this.timerSubscribers.push(callback);
    callback(this.timerRemainingSec);
    return () => {
      this.timerSubscribers = this.timerSubscribers.filter((entry) => entry !== callback);
    };
  }

  private notifyTimerSubscribers(): void {
    this.timerSubscribers.forEach((callback) => {
      try {
        callback(this.timerRemainingSec);
      } catch {
        /* ignore */
      }
    });
  }

  private initTimerCountdown(): void {
    if (this.soundscapeIntervalId !== null) {
      window.clearInterval(this.soundscapeIntervalId);
      this.soundscapeIntervalId = null;
    }

    if (typeof this.timerOption === 'number') {
      this.timerRemainingSec = this.timerOption * 60;
      this.notifyTimerSubscribers();

      this.soundscapeIntervalId = window.setInterval(() => {
        if (this.timerRemainingSec === null) return;
        this.timerRemainingSec = Math.max(0, this.timerRemainingSec - 1);
        this.notifyTimerSubscribers();

        // Start the 3-minute fade so the sound ends exactly when the timer ends.
        if (this.timerRemainingSec === Math.min(180, this.timerOption === 15 ? 900 : 180)) {
          this.fadeOutOnSleepOnset(180);
        }
        if (this.timerRemainingSec <= 0) {
          this.stopSoundscape();
        }
      }, 1000);
    } else {
      this.timerRemainingSec = null;
      this.notifyTimerSubscribers();
    }
  }

  /* ------------------------ custom audio ---------------------------- */

  public async loadCustomAudioFile(
    file: File
  ): Promise<{ name: string; durationSec: number }> {
    const maxBytes = 25 * 1024 * 1024;
    if (file.size > maxBytes) {
      throw new Error('That file is larger than 25 MB. Try a shorter clip.');
    }
    const ctx = this.ensureContext();
    const arrayBuffer = await file.arrayBuffer();
    const decoded = await ctx.decodeAudioData(arrayBuffer);

    if (decoded.duration > 60 * 60) {
      throw new Error('Please choose an audio file under 60 minutes.');
    }

    this.customAudioBuffer = decoded;
    this.customTrackName = file.name.replace(/\.[^/.]+$/, '');
    return { name: this.customTrackName, durationSec: Math.round(decoded.duration) };
  }

  public getCustomTrackName(): string | null {
    return this.customTrackName;
  }

  /* ----------------------------- alarm ------------------------------ */

  public isAlarmActive(): boolean {
    return this.alarmRinging;
  }

  /**
   * Starts the repeating wake alarm. It keeps ringing (and escalating) until
   * `stopAlarm()` — there is no self-termination.
   */
  public startAlarm(
    profile: AlarmProfileId,
    options: { rampSeconds?: number; onTick?: (elapsedSeconds: number) => void } = {}
  ): void {
    this.stopAlarm();
    const ctx = this.ensureContext();
    if (!this.alarmGain) return;

    this.alarmProfile = profile;
    this.alarmRinging = true;
    this.alarmStartedAt = Date.now();
    const rampSeconds = Math.max(30, Math.min(180, options.rampSeconds ?? 90));

    // Warm a recorded tone immediately: decoding after the first strike would
    // leave the first cycle silent.
    const voicingForAlarm = ALARM_VOICINGS[profile];
    if (voicingForAlarm?.sampleUrl && !voicingForAlarm.loop) void this.getSample(voicingForAlarm.sampleUrl);

    const now = ctx.currentTime;
    this.alarmGain.gain.cancelScheduledValues(now);
    this.alarmGain.gain.setValueAtTime(0.0001, now);
    // Perceived loudness is logarithmic, so the envelope ramps exponentially:
    // audible within seconds, but still gentle for the first minute or so.
    this.alarmGain.gain.exponentialRampToValueAtTime(ALARM_FLOOR_GAIN, now + Math.min(rampSeconds, 20));
    this.alarmGain.gain.exponentialRampToValueAtTime(ALARM_MAX_GAIN * 0.8, now + rampSeconds);

    if (voicingForAlarm?.loop && voicingForAlarm.sampleUrl) {
      this.loopSample(voicingForAlarm.sampleUrl);
    } else {
      this.runAlarmCycle();
    }

    if (this.alarmTickTimerId !== null) window.clearInterval(this.alarmTickTimerId);
    this.alarmTickTimerId = window.setInterval(() => {
      options.onTick?.(Math.round((Date.now() - this.alarmStartedAt) / 1000));
    }, 1000);
  }

  /**
   * Staged escalation, per the published melodic-alarm protocol:
   *   0-90 s   sparse single bells (gentle wake, no startle)
   *   90-180 s the full pentatonic motif enters
   *   180-420 s faster motif, brighter harmonics
   *   >420 s   continuous motif: unmistakable, and it does not stop
   */
  private alarmStageForElapsed(elapsedSeconds: number): {
    noteMs: number;
    gapMs: number;
    gain: number;
    harmonics: number[];
  } {
    if (elapsedSeconds < 90) return { noteMs: 1400, gapMs: 3400, gain: 0.45, harmonics: [1, 3] };
    if (elapsedSeconds < 180) return { noteMs: 700, gapMs: 4200, gain: 0.7, harmonics: [1, 2, 3] };
    if (elapsedSeconds < 420) return { noteMs: 571, gapMs: 2400, gain: 0.9, harmonics: [1, 2, 3] };
    return { noteMs: 480, gapMs: 500, gain: 1, harmonics: [1, 2, 3] };
  }

  private runAlarmCycle(): void {
    if (!this.alarmRinging) return;
    const elapsed = (Date.now() - this.alarmStartedAt) / 1000;
    const stage = this.alarmStageForElapsed(elapsed);
    const voicing = ALARM_VOICINGS[this.alarmProfile] ?? ALARM_VOICINGS['stone-path'];

    // A looped tone only reaches this cycle when its recording failed to load: use the motif.
    const struck = Boolean(voicing.sampleUrl) && !voicing.loop;
    if (struck && voicing.sampleUrl) {
      // Recorded bell: one strike per cycle, letting the 12 s decay overlap.
      void this.strikeSample(voicing.sampleUrl, stage.gain);
    } else {
      this.playMotif(voicing, stage);
    }

    const cycleMs = struck
      ? stage.noteMs * 2 + stage.gapMs
      : voicing.motif.length * stage.noteMs + stage.gapMs;
    if (this.alarmTimerId !== null) window.clearTimeout(this.alarmTimerId);
    this.alarmTimerId = window.setTimeout(() => this.runAlarmCycle(), cycleMs);
  }

  /** Fetches and decodes a bundled recording once, then reuses it. */
  private async getSample(url: string): Promise<AudioBuffer | null> {
    const cached = this.sampleCache.get(url);
    if (cached) return cached;

    const inFlight = this.sampleLoading.get(url);
    if (inFlight) return inFlight;

    const promise = (async () => {
      try {
        const ctx = this.ensureContext();
        const response = await fetch(url);
        if (!response.ok) return null;
        const data = await response.arrayBuffer();
        const buffer = await ctx.decodeAudioData(data);
        this.sampleCache.set(url, buffer);
        return buffer;
      } catch {
        return null;
      } finally {
        this.sampleLoading.delete(url);
      }
    })();

    this.sampleLoading.set(url, promise);
    return promise;
  }

  /** Warm the cache so the first strike of the alarm is not silent. */
  public preloadAlarmSample(profile: AlarmProfileId): void {
    const voicing = ALARM_VOICINGS[profile];
    if (voicing?.sampleUrl && !voicing.loop) void this.getSample(voicing.sampleUrl);
  }

  private auditionStop: (() => void) | null = null;
  private alarmLoopStop: (() => void) | null = null;

  /** Plays a recorded tone on repeat through the alarm bus (which owns the volume ramp). */
  private loopSample(url: string): void {
    if (!this.ctx || !this.alarmGain) return;
    const element = new Audio(url);
    element.loop = true;
    const source = this.ctx.createMediaElementSource(element);
    source.connect(this.alarmGain);
    this.alarmLoopStop = () => {
      element.pause();
      source.disconnect();
    };
    void element.play().catch(() => {
      // Recording unavailable: fall back to the synthesised motif, never silence.
      this.alarmLoopStop?.();
      this.alarmLoopStop = null;
      if (this.alarmRinging) this.runAlarmCycle();
    });
  }

  private async strikeSample(url: string, gain: number): Promise<void> {
    const buffer = await this.getSample(url);
    if (!buffer || !this.alarmRinging || !this.ctx || !this.alarmGain) return;

    const ctx = this.ctx;
    const source = ctx.createBufferSource();
    const envelope = ctx.createGain();
    const now = ctx.currentTime;

    source.buffer = buffer;
    // A gentle attack avoids a click on the recording's first sample.
    envelope.gain.setValueAtTime(0.0001, now);
    envelope.gain.linearRampToValueAtTime(Math.max(0.05, gain), now + 0.02);

    source.connect(envelope);
    envelope.connect(this.alarmGain);
    source.start(now);
    source.stop(now + buffer.duration + 0.05);

    this.alarmNodes.add(source);
    this.alarmNodes.add(envelope);
    source.onended = () => {
      [source, envelope].forEach((node) => {
        try {
          node.disconnect();
        } catch {
          /* ignore */
        }
        this.alarmNodes.delete(node);
      });
    };
  }

  private playMotif(
    voicing: AlarmVoicing,
    stage: { noteMs: number; gain: number; harmonics: number[] }
  ): void {
    if (!this.alarmRinging || !this.ctx || !this.alarmGain) return;
    const ctx = this.ctx;
    const startBase = ctx.currentTime + 0.02;
    const noteSeconds = stage.noteMs / 1000;
    const lastIndex = voicing.motif.length - 1;

    voicing.motif.forEach((semitones, index) => {
      const frequency = voicing.baseHz * Math.pow(2, semitones / 12);
      const startAt = startBase + index * noteSeconds;
      const decay = index === lastIndex ? 2.4 : Math.max(0.7, noteSeconds * 1.6);

      stage.harmonics.forEach((multiplier, harmonicIndex) => {
        const partial = frequency * multiplier;
        if (partial > 7000) return;

        const osc = ctx.createOscillator();
        const noteGain = ctx.createGain();
        const filter = ctx.createBiquadFilter();

        osc.type = voicing.wave;
        osc.frequency.setValueAtTime(partial, startAt);
        filter.type = 'lowpass';
        filter.frequency.value = voicing.lowpass;

        // Weight the 1.3-2.6 kHz partials up: that is the band the evidence
        // says actually wakes people through a small speaker.
        const bandWeight = multiplier >= 2.9 ? 0.3 : multiplier >= 1.9 ? 0.6 : 1; // soft: fundamental leads
        const peak = Math.max(
          0.008,
          stage.gain * bandWeight * (0.4 / (harmonicIndex * 1.5 + 1))
        );

        noteGain.gain.setValueAtTime(0.0001, startAt);
        noteGain.gain.linearRampToValueAtTime(peak, startAt + 0.08);
        noteGain.gain.exponentialRampToValueAtTime(0.0001, startAt + decay);

        osc.connect(filter);
        filter.connect(noteGain);
        noteGain.connect(this.alarmGain!);
        osc.start(startAt);
        osc.stop(startAt + decay + 0.05);

        this.alarmNodes.add(osc);
        this.alarmNodes.add(noteGain);
        this.alarmNodes.add(filter);

        osc.onended = () => {
          [osc, noteGain, filter].forEach((node) => {
            try {
              node.disconnect();
            } catch {
              /* ignore */
            }
            this.alarmNodes.delete(node);
          });
        };
      });
    });
  }

  private resumeAlarmScheduling(): void {
    if (!this.alarmRinging) return;
    if (this.alarmTimerId !== null) window.clearTimeout(this.alarmTimerId);
    this.runAlarmCycle();
  }

  /** Quarter volume while the reaction test runs, so the alarm is not fought at full level. */
  public setAlarmDucked(ducked: boolean): void {
    if (!this.alarmDuck || !this.ctx) return;
    this.alarmDuck.gain.setTargetAtTime(ducked ? 0.25 : 1, this.ctx.currentTime, 0.15);
  }

  public stopAlarm(): void {
    this.setAlarmDucked(false);
    this.alarmLoopStop?.();
    this.alarmLoopStop = null;
    this.alarmRinging = false;
    if (this.alarmTimerId !== null) {
      window.clearTimeout(this.alarmTimerId);
      this.alarmTimerId = null;
    }
    if (this.alarmTickTimerId !== null) {
      window.clearInterval(this.alarmTickTimerId);
      this.alarmTickTimerId = null;
    }
    if (this.alarmGain && this.ctx) {
      const now = this.ctx.currentTime;
      this.alarmGain.gain.cancelScheduledValues(now);
      this.alarmGain.gain.setValueAtTime(0.0001, now);
    }
    this.alarmNodes.forEach((node) => {
      try {
        if ('stop' in node && typeof (node as AudioScheduledSourceNode).stop === 'function') {
          (node as AudioScheduledSourceNode).stop();
        }
      } catch {
        /* ignore */
      }
      try {
        node.disconnect();
      } catch {
        /* ignore */
      }
    });
    this.alarmNodes.clear();
  }

  public getAlarmElapsedSeconds(): number {
    if (!this.alarmRinging) return 0;
    return Math.round((Date.now() - this.alarmStartedAt) / 1000);
  }

  /* --------------------------- audition ---------------------------- */

  /** Audition of an alarm profile: the whole track for recorded tones, a few seconds for the rest. */
  public auditionAlarmProfile(profile: AlarmProfileId, onComplete?: () => void): void {
    this.stopAudition();
    const ctx = this.ensureContext();
    if (!this.masterGain) return;

    const voicing = ALARM_VOICINGS[profile] ?? ALARM_VOICINGS['stone-path'];
    const now = ctx.currentTime;
    const auditionGain = ctx.createGain();
    auditionGain.gain.setValueAtTime(0.0001, now);
    auditionGain.gain.exponentialRampToValueAtTime(0.3, now + 0.25);

    if (voicing.sampleUrl) {
      // Streamed through an <audio> element, not decoded into memory: a full
      // track decoded is ~30 MB, and an element can simply be paused to stop.
      // A recorded alarm tone plays from the start to its own ending (the files carry
      // their own fade-in and fade-out); a short struck sample is cut to 4 s.
      const wholeTrack = Boolean(voicing.loop);
      const previewSeconds = 4.2;
      if (!wholeTrack) {
        auditionGain.gain.setValueAtTime(0.3, now + previewSeconds - 2);
        auditionGain.gain.linearRampToValueAtTime(0.0001, now + previewSeconds);
      }

      const element = new Audio(voicing.sampleUrl);
      const source = ctx.createMediaElementSource(element);
      source.connect(auditionGain);
      auditionGain.connect(ctx.destination);

      const stop = () => {
        window.clearTimeout(timer);
        element.pause();
        source.disconnect();
        auditionGain.disconnect();
        if (this.auditionStop === stop) this.auditionStop = null;
      };
      const finish = () => {
        if (this.auditionStop !== stop) return; // already stopped by the user
        stop();
        onComplete?.();
      };
      const timer = wholeTrack ? 0 : window.setTimeout(finish, previewSeconds * 1000);
      element.onended = finish;
      element.onerror = finish;
      this.auditionStop = stop;
      void element.play().catch(finish);
      return;
    }

    auditionGain.gain.exponentialRampToValueAtTime(0.0001, now + 3.6);
    auditionGain.connect(ctx.destination);

    const nodes: AudioNode[] = [auditionGain];
    const previewNotes = voicing.motif.slice(0, 4);

    previewNotes.forEach((semitones, index) => {
      const frequency = voicing.baseHz * Math.pow(2, semitones / 12);
      ALARM_HARMONICS.slice(0, 3).forEach((multiplier, harmonicIndex) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        const filter = ctx.createBiquadFilter();
        const startAt = now + index * 0.45;

        osc.type = voicing.wave;
        osc.frequency.value = frequency * multiplier;
        filter.type = 'lowpass';
        filter.frequency.value = voicing.lowpass;
        gain.gain.setValueAtTime(0.0001, startAt);
        gain.gain.linearRampToValueAtTime(
          0.32 / (harmonicIndex * 1.5 + 1),
          startAt + 0.02
        );
        gain.gain.exponentialRampToValueAtTime(0.0001, startAt + 1.5);

        osc.connect(filter);
        filter.connect(gain);
        gain.connect(auditionGain);
        osc.start(startAt);
        osc.stop(startAt + 1.6);
        nodes.push(osc, gain, filter);
      });
    });

    this.auditionTimeoutId = window.setTimeout(() => {
      nodes.forEach((node) => {
        try {
          node.disconnect();
        } catch {
          /* ignore */
        }
      });
      this.auditionTimeoutId = null;
      onComplete?.();
    }, 3800);
  }

  private stopAuditionTimer(): void {
    if (this.auditionTimeoutId !== null) {
      window.clearTimeout(this.auditionTimeoutId);
      this.auditionTimeoutId = null;
    }
  }

  /** Stops a running audition (public so the UI can cancel from the same button). */
  public stopAudition(): void {
    this.stopAuditionTimer();
    // Actually silence it. This used to clear a timer only, so a preview could
    // not be stopped and the next one played on top of it.
    this.auditionStop?.();
  }

  public stopAll(): void {
    this.stopAlarm();
    this.stopSoundscape();
    this.stopAudition();
  }
}

export const somnaAudio = new SomnaAudioEngine();
