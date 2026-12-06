/**
 * Cole–Kripke sleep/wake scoring from activity counts.
 *
 * Cole RJ, Kripke DF, Gruen W, Mullaney DJ, Gillin JC (1992). "Automatic sleep/wake
 * identification from wrist activity." Sleep 15(5):461–469.
 *
 *   D = 0.00001 * (106 + 54*A(-4) + 58*A(-3) + 76*A(-2) + 230*A(-1)
 *                        + 250*A(0) + 104*A(+1) + 54*A(+2))
 *   sleep when D < 1
 *
 * The algorithm is a one-minute-epoch, weighted-activity rule. It is the most
 * widely validated sleep/wake discriminator for actigraphy, which makes it a far
 * better basis for "was this an awakening?" than a hand-tuned movement threshold.
 *
 * IMPORTANT LIMITATION: the weights are calibrated for ActiGraph-style activity
 * counts, which this app does not produce. We derive a comparable count from the
 * phone's normalised movement index with ACTIVITY_COUNT_SCALE. That mapping is an
 * approximation, not a validated device equivalence — the output is therefore
 * used only to REFINE stage labels at the end of a night, never to make a live
 * safety decision.
 */

import type { SleepEpoch, SleepStageType } from '../utils/sensorMath';

/** Offset from the scored epoch to each weight below (-4 … +2 minutes). */
const OFFSETS = [-4, -3, -2, -1, 0, 1, 2] as const;
const WEIGHTS = [54, 58, 76, 230, 250, 104, 54] as const;
const INTERCEPT = 106;
const SCALE = 0.00001;
const SLEEP_THRESHOLD = 1;

/**
 * Converts the 0..1 movement index into activity counts on a scale where a still
 * epoch sits well below the threshold and a real body movement sits above it.
 */
export function toActivityCounts(movementIndex: number, gain = 2000): number {
  const safe = Math.max(0, Math.min(1, Number.isFinite(movementIndex) ? movementIndex : 0));
  return Math.round(safe * gain);
}

/**
 * Scores every epoch. `true` means "classified as sleep".
 *
 * Out-of-range neighbours are clamped to the nearest available epoch, matching
 * the usual offline implementation (there is no data before lights-out or after
 * the final epoch, and padding with zeros would bias the first/last minutes
 * toward sleep).
 */
export function coleKripke(counts: number[]): boolean[] {
  if (counts.length === 0) return [];

  return counts.map((_, index) => {
    let weighted = 0;
    for (let neighbour = 0; neighbour < OFFSETS.length; neighbour++) {
      const target = index + OFFSETS[neighbour];
      const clamped = Math.max(0, Math.min(counts.length - 1, target));
      weighted += WEIGHTS[neighbour] * counts[clamped];
    }
    const score = SCALE * (INTERCEPT + weighted);
    return score < SLEEP_THRESHOLD;
  });
}

export interface ActigraphyRefinement {
  epochs: SleepEpoch[];
  /** Epochs where actigraphy disagreed with the acoustic classifier. */
  overridden: number;
  /** Minutes actigraphy scored as wake. */
  wakeMinutes: number;
  /** Minutes actigraphy scored as sleep. */
  sleepMinutes: number;
  applied: boolean;
  reason: string;
}

/**
 * Refines stage labels for a finished night using the sleep/wake decision:
 *  - actigraphy says wake  -> the epoch becomes 'Awake'
 *  - actigraphy says sleep -> an 'Awake' epoch is demoted to 'Light Sleep'
 *  - Light/Deep/REM are otherwise left to the acoustic classifier
 *
 * 'Sleep Latency' is never touched: it describes the pre-sleep period, and
 * actigraphy cannot distinguish lying quietly awake from light sleep there.
 */
export function refineStagesWithActigraphy(
  epochs: SleepEpoch[],
  options: { minimumEpochs?: number; gain?: number } = {}
): ActigraphyRefinement {
  const minimumEpochs = options.minimumEpochs ?? 30;

  if (epochs.length < minimumEpochs) {
    return {
      epochs,
      overridden: 0,
      wakeMinutes: 0,
      sleepMinutes: 0,
      applied: false,
      reason: 'Night was too short to apply actigraphy scoring.',
    };
  }

  const counts = epochs.map((epoch) => toActivityCounts(epoch.movementIntensity, options.gain));
  const sleepFlags = coleKripke(counts);

  let overridden = 0;
  let wakeMinutes = 0;

  const refined = epochs.map((epoch, index) => {
    const scoredSleep = sleepFlags[index];
    if (scoredSleep) wakeMinutes += 0;

    if (!scoredSleep) {
      wakeMinutes++;
      if (epoch.stage !== 'Awake') {
        overridden++;
        return { ...epoch, stage: 'Awake' as SleepStageType };
      }
      return epoch;
    }

    // Actigraphy says sleep but the acoustic classifier said awake.
    if (epoch.stage === 'Awake') {
      overridden++;
      return { ...epoch, stage: 'Light Sleep' as SleepStageType };
    }
    return epoch;
  });

  return {
    epochs: refined,
    overridden,
    wakeMinutes,
    sleepMinutes: refined.length - wakeMinutes,
    applied: true,
    reason:
      overridden === 0
        ? 'Actigraphy agreed with the acoustic stage estimates.'
        : `Actigraphy re-scored ${overridden} minute${overridden === 1 ? '' : 's'} (${wakeMinutes} awake).`,
  };
}
