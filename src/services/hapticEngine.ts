/**
 * Honeyrise — haptics with real amplitude control on Android.
 *
 * The Web Vibration API cannot modulate strength, and is unavailable in many
 * Android WebViews. This delegates to the native bridge (VibrationEffect with
 * amplitudes) and keeps a web fallback for development.
 */

import { cancelVibration, vibratePattern } from './nativeBackgroundService.ts';

export type AlarmOutputMode = 'audio-only' | 'audio-haptic' | 'haptic-silent';
export type HapticStrength = 'gentle' | 'standard' | 'strong';

export interface HapticPattern {
  name: string;
  description: string;
  /** Alternating on/off durations in ms. */
  pattern: number[];
  /** Optional per-segment amplitudes (0-255) for Android. */
  amplitudes?: number[];
}

export const HAPTIC_PATTERNS: Record<string, HapticPattern> = {
  PREVIEW: {
    name: 'Preview',
    description: 'Short sample of the wake pattern',
    pattern: [120, 140, 120, 260, 200],
    amplitudes: [90, 0, 140, 0, 190],
  },
  GENTLE: {
    name: 'Gentle',
    description: 'Single soft pulse every few seconds',
    pattern: [90, 2400],
    amplitudes: [80, 0],
  },
  RHYTHMIC: {
    name: 'Rhythmic',
    description: 'Double pulse that is easier to notice',
    pattern: [160, 180, 160, 1600],
    amplitudes: [140, 0, 140, 0],
  },
  ASSERTIVE: {
    name: 'Assertive',
    description: 'Strong repeated wave for deep sleepers',
    pattern: [320, 160, 320, 160, 420, 900],
    amplitudes: [230, 0, 230, 0, 255, 0],
  },
};

function scaleAmplitudes(amplitudes: number[] | undefined, strength: HapticStrength): number[] | undefined {
  if (!amplitudes) return undefined;
  const factor = strength === 'gentle' ? 0.55 : strength === 'strong' ? 1 : 0.8;
  return amplitudes.map((value) => Math.max(0, Math.min(255, Math.round(value * factor))));
}

export class HapticEngine {
  private supported = true;
  private loopTimerId: ReturnType<typeof setTimeout> | null = null;
  private ringing = false;
  private strength: HapticStrength = 'standard';

  public setStrength(strength: HapticStrength): void {
    this.strength = strength;
  }

  public checkSupport(): boolean {
    return this.supported;
  }

  public async triggerFeedback(type: 'subtle' | 'medium' | 'assertive' = 'subtle'): Promise<boolean> {
    const pattern = type === 'subtle' ? [30] : type === 'medium' ? [60] : [110];
    return vibratePattern(pattern);
  }

  public async triggerPattern(name: keyof typeof HAPTIC_PATTERNS): Promise<boolean> {
    const definition = HAPTIC_PATTERNS[name];
    if (!definition) return false;
    return vibratePattern(definition.pattern, {
      amplitudes: scaleAmplitudes(definition.amplitudes, this.strength),
    });
  }

  public async preview(onComplete?: () => void): Promise<boolean> {
    const ok = await this.triggerPattern('PREVIEW');
    if (onComplete) {
      const total = HAPTIC_PATTERNS.PREVIEW.pattern.reduce((a, b) => a + b, 0);
      setTimeout(onComplete, total + 100);
    }
    return ok;
  }

  /**
   * Repeating wake vibration that escalates with the audio alarm.
   * `getIntensityPct` returns 0-100 from the caller's ramp state.
   */
  public startProgressiveVibration(getIntensityPct: () => number = () => 40): void {
    this.stop();
    this.ringing = true;

    const cycle = async () => {
      if (!this.ringing) return;
      const intensity = Math.max(0, Math.min(100, getIntensityPct()));
      const name = intensity < 35 ? 'GENTLE' : intensity < 75 ? 'RHYTHMIC' : 'ASSERTIVE';
      await this.triggerPattern(name as keyof typeof HAPTIC_PATTERNS);

      const definition = HAPTIC_PATTERNS[name];
      const duration = definition.pattern.reduce((a, b) => a + b, 0);
      const pause = intensity < 35 ? 2600 : intensity < 75 ? 1800 : 900;
      this.loopTimerId = setTimeout(cycle, duration + pause);
    };

    void cycle();
  }

  public stop(): void {
    this.ringing = false;
    if (this.loopTimerId !== null) {
      clearTimeout(this.loopTimerId);
      this.loopTimerId = null;
    }
    void cancelVibration();
  }

  public getIsVibrating(): boolean {
    return this.ringing;
  }
}

export const somnaHaptics = new HapticEngine();
