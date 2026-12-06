/**
 * Converts a Honeyrise hypnogram into Health Connect sleep-stage blocks.
 *
 * Health Connect wants contiguous stages with explicit start/end instants inside
 * the session bounds, non-overlapping. Our epochs are one minute each and their
 * timestamp marks the END of the minute, so a block spans
 * [firstEpoch.timestamp - 60s, lastEpoch.timestamp].
 */

import type { SleepEpoch, SleepStageType } from './sensorMath.ts';

export type HealthStageName = 'AWAKE' | 'LIGHT' | 'DEEP' | 'REM';

export interface HealthStageBlock {
  startTimeMillis: number;
  endTimeMillis: number;
  stage: HealthStageName;
}

const EPOCH_MS = 60_000;
/** A gap larger than this starts a new block instead of silently bridging it. */
const MAX_BRIDGE_MS = EPOCH_MS * 2;

export function mapStageToHealth(stage: SleepStageType): HealthStageName {
  switch (stage) {
    // "Quiet sleep" is not a measured deep stage, and REM is not detected at all:
    // a health record must not be told otherwise.
    case 'Deep Slow-Wave':
    case 'REM':
      return 'LIGHT';
    case 'Awake':
    case 'Sleep Latency':
      return 'AWAKE';
    case 'Light Sleep':
    default:
      return 'LIGHT';
  }
}

export function buildHealthStageBlocks(
  epochs: SleepEpoch[],
  sessionStart?: number,
  sessionEnd?: number
): HealthStageBlock[] {
  if (epochs.length === 0) return [];

  const lowerBound = sessionStart ?? epochs[0].timestamp - EPOCH_MS;
  const upperBound = sessionEnd ?? epochs[epochs.length - 1].timestamp;

  const blocks: HealthStageBlock[] = [];
  let current: HealthStageBlock | null = null;

  for (const epoch of epochs) {
    const start = Math.max(lowerBound, epoch.timestamp - EPOCH_MS);
    const end = Math.min(upperBound, epoch.timestamp);
    if (end <= start) continue;

    const stage = mapStageToHealth(epoch.stage);

    if (current && current.stage === stage && start - current.endTimeMillis <= MAX_BRIDGE_MS) {
      current.endTimeMillis = Math.max(current.endTimeMillis, end);
      continue;
    }

    if (current) blocks.push(current);
    current = { startTimeMillis: start, endTimeMillis: end, stage };
  }

  if (current) blocks.push(current);

  return blocks.filter((block) => block.endTimeMillis > block.startTimeMillis);
}
