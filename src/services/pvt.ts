/**
 * Mini-Psychomotor Vigilance Task scoring.
 *
 * The previous implementation used 3 trials, clamped reaction times to
 * [150, 950] ms (which turns a lapse into a fast response), and fell back to a
 * hardcoded 218 ms. That cannot support a 300 ms decision boundary.
 *
 * Here: >= 5 trials, false starts excluded, lapses (> 500 ms) counted
 * explicitly, median reported (robust to a single lapse).
 */

export interface PvtTrial {
  reactionMs: number | null;
  falseStart: boolean;
}

export interface PvtResult {
  medianMs: number;
  meanMs: number;
  lapses: number;
  validTrials: number;
  falseStarts: number;
}

export const PVT_MIN_RT_MS = 120;
export const PVT_LAPSE_MS = 500;

export function scorePvt(trials: PvtTrial[]): PvtResult {
  const valid = trials.filter(
    (trial) => !trial.falseStart && trial.reactionMs !== null && trial.reactionMs >= PVT_MIN_RT_MS
  );
  const reactions = valid.map((trial) => trial.reactionMs as number).sort((a, b) => a - b);

  if (reactions.length === 0) {
    return { medianMs: 0, meanMs: 0, lapses: 0, validTrials: 0, falseStarts: trials.filter((t) => t.falseStart).length };
  }

  const middle = Math.floor(reactions.length / 2);
  const medianMs =
    reactions.length % 2 === 0
      ? Math.round((reactions[middle - 1] + reactions[middle]) / 2)
      : Math.round(reactions[middle]);
  const meanMs = Math.round(reactions.reduce((a, b) => a + b, 0) / reactions.length);

  return {
    medianMs,
    meanMs,
    lapses: reactions.filter((value) => value > PVT_LAPSE_MS).length,
    validTrials: reactions.length,
    falseStarts: trials.filter((trial) => trial.falseStart).length,
  };
}

export function describePvt(result: PvtResult): string {
  if (result.validTrials === 0) return 'No valid trials — tap the target when it appears.';
  const parts = [`Median ${result.medianMs} ms`];
  if (result.lapses > 0) parts.push(`${result.lapses} lapse${result.lapses > 1 ? 's' : ''}`);
  if (result.falseStarts > 0) parts.push(`${result.falseStarts} false start${result.falseStarts > 1 ? 's' : ''}`);
  parts.push(`${result.validTrials} valid trial${result.validTrials > 1 ? 's' : ''}`);
  return parts.join(' · ');
}
