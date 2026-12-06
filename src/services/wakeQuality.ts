/**
 * Which sleep lengths leave THIS person feeling good in the morning.
 *
 * This replaces "personal cycle length". A phone cannot locate sleep cycles
 * (see research/sleep_model), but it does know two things for certain every
 * morning: how long the night was, and how the user says they feel (plus an
 * optional reaction-time score). Over a few weeks that is enough to see which
 * lengths work for them, measured on them, checkable by them.
 */

import { scoreInertia } from '../utils/sleepMath.ts';
import type { CalibrationRecord } from '../utils/sleepMath.ts';

/** Mornings needed before saying anything. Fewer than this is anecdote. */
export const MIN_MORNINGS = 10;
/** The nights must differ by at least this much, or there is nothing to compare. */
const MIN_SPREAD_MINUTES = 60;
/** A morning informs lengths within roughly this many minutes of its own. */
const NEIGHBOUR_MINUTES = 20;
/** Pull towards the overall average, worth this many mornings, so one great night is not a "finding". */
const CAUTION_MORNINGS = 1.5;
/** A length must have about this many mornings near it to be judged at all. */
const MIN_SUPPORT = 2;
/** ...and must beat (or trail) the average by this many points out of 100 to be called out. */
const MIN_EDGE = 3;

export interface SleepLengthFinding {
  /** Minutes asleep. */
  minutes: number;
  /** Expected morning score, 0-100 (100 = fully alert). */
  score: number;
}

export interface WakeQuality {
  /** Mornings that have both a sleep length and a check-in. */
  mornings: number;
  ready: boolean;
  /** One sentence for the user: what was found, or what is still missing. */
  message: string;
  /** Up to two sleep lengths that stand out as good, shortest first. */
  best: SleepLengthFinding[];
  /** The length that stands out as bad, if any. */
  worst: SleepLengthFinding | null;
  /** Average morning score over all usable mornings. */
  average: number;
}

/* ------------------------------------------------------------------ */
/* Nights recorded by a watch (read through Health Connect)            */
/* ------------------------------------------------------------------ */

export interface RawWatchSession {
  startTimeMillis: number;
  endTimeMillis: number;
  source: string;
  stages?: Array<{ startTimeMillis: number; endTimeMillis: number; stage: string }>;
}

export interface WatchNight {
  startTimeMillis: number;
  endTimeMillis: number;
  /** Package name of the app that wrote it (the watch's companion app, or Google Fit). */
  source: string;
  asleepMinutes: number;
  /** Per-stage minutes when the watch reported stages; null when it only gave start and end. */
  stageMinutes: { light: number; deep: number; rem: number; awake: number } | null;
}

export function summariseWatchSession(raw: RawWatchSession): WatchNight | null {
  if (!raw || !(raw.endTimeMillis > raw.startTimeMillis)) return null;
  const stages = raw.stages ?? [];
  const minutes = { light: 0, deep: 0, rem: 0, awake: 0, sleeping: 0 };
  for (const stage of stages) {
    const length = Math.max(0, stage.endTimeMillis - stage.startTimeMillis) / 60_000;
    if (stage.stage === 'LIGHT') minutes.light += length;
    else if (stage.stage === 'DEEP') minutes.deep += length;
    else if (stage.stage === 'REM') minutes.rem += length;
    else if (stage.stage === 'AWAKE') minutes.awake += length;
    else minutes.sleeping += length;
  }
  const staged = minutes.light + minutes.deep + minutes.rem;
  const asleep =
    stages.length > 0 ? staged + minutes.sleeping : (raw.endTimeMillis - raw.startTimeMillis) / 60_000;
  return {
    startTimeMillis: raw.startTimeMillis,
    endTimeMillis: raw.endTimeMillis,
    source: raw.source ?? '',
    asleepMinutes: Math.round(asleep),
    stageMinutes:
      staged > 0
        ? {
            light: Math.round(minutes.light),
            deep: Math.round(minutes.deep),
            rem: Math.round(minutes.rem),
            awake: Math.round(minutes.awake),
          }
        : null,
  };
}

/** A watch night belongs to a check-in when it ended within this long of it. */
const MATCH_WINDOW_MS = 3 * 60 * 60 * 1000;

/**
 * Attaches each watch night to the morning check-in it belongs to. The watch's
 * app often syncs hours after the check-in, so this runs whenever the app opens.
 * Returns the updated history, or null when nothing changed.
 */
export function mergeWatchNights(history: CalibrationRecord[], nights: WatchNight[]): CalibrationRecord[] | null {
  let changed = false;
  const merged = history.map((record) => {
    if (!record.wakeAtMs) return record;
    const match = nights
      .filter((night) => Math.abs(night.endTimeMillis - (record.wakeAtMs as number)) <= MATCH_WINDOW_MS)
      // The watch app and Google Fit can both hold the same night; the fuller one wins.
      .sort((a, b) => b.asleepMinutes - a.asleepMinutes)[0];
    if (!match || match.asleepMinutes < 120 || record.watchSleepMinutes === match.asleepMinutes) return record;
    changed = true;
    return { ...record, watchSleepMinutes: match.asleepMinutes };
  });
  return changed ? merged : null;
}

/** 0-100, higher is better. Reuses the app's existing inertia score (rating plus reaction test). */
export function morningScore(record: CalibrationRecord): number {
  return 100 - scoreInertia(record.alertnessScore, record.pvtMedianMs, record.pvtLapses).inertiaScore;
}

export function learnWakeQuality(history: CalibrationRecord[]): WakeQuality {
  const points = history
    // A watch on the wrist times sleep better than a phone on the nightstand, so it wins when present.
    .map((record) => ({ minutes: record.watchSleepMinutes ?? record.sleepMinutes ?? 0, score: morningScore(record) }))
    .filter((point) => point.minutes >= 120);

  const mornings = points.length;
  const average = mornings > 0 ? points.reduce((sum, point) => sum + point.score, 0) / mornings : 0;
  const empty = { mornings, best: [], worst: null, average: Math.round(average) };

  if (mornings < MIN_MORNINGS) {
    const left = MIN_MORNINGS - mornings;
    return {
      ...empty,
      ready: false,
      message: `Learning which sleep lengths suit you: ${left} more tracked morning${left === 1 ? '' : 's'} to go.`,
    };
  }

  const shortest = Math.min(...points.map((point) => point.minutes));
  const longest = Math.max(...points.map((point) => point.minutes));
  if (longest - shortest < MIN_SPREAD_MINUTES) {
    return {
      ...empty,
      ready: false,
      message: 'Your nights have all been about the same length, so there is nothing to compare yet.',
    };
  }

  // Expected score at each length: nearby mornings count most, pulled towards the average.
  const curve: Array<SleepLengthFinding & { support: number }> = [];
  for (let minutes = Math.ceil(shortest / 5) * 5; minutes <= longest; minutes += 5) {
    let weight = 0;
    let weighted = 0;
    for (const point of points) {
      const w = Math.exp(-0.5 * ((minutes - point.minutes) / NEIGHBOUR_MINUTES) ** 2);
      weight += w;
      weighted += w * point.score;
    }
    curve.push({
      minutes,
      support: weight,
      score: (weighted + CAUTION_MORNINGS * average) / (weight + CAUTION_MORNINGS),
    });
  }

  const judged = curve.filter((entry) => entry.support >= MIN_SUPPORT);
  const isPeak = (entry: SleepLengthFinding) =>
    judged.every((other) => Math.abs(other.minutes - entry.minutes) > 30 || other.score <= entry.score);

  const round = ({ minutes, score }: SleepLengthFinding) => ({ minutes, score: Math.round(score) });
  const best = judged
    .filter((entry) => entry.score >= average + MIN_EDGE && isPeak(entry))
    // A flat-topped peak yields several equal neighbours; keep one per peak.
    .filter((entry, index, list) => index === 0 || entry.minutes - list[index - 1].minutes > 30)
    .sort((a, b) => b.score - a.score)
    .slice(0, 2)
    .sort((a, b) => a.minutes - b.minutes)
    .map(round);

  const lowest = judged.reduce<SleepLengthFinding | null>(
    (low, entry) => (low === null || entry.score < low.score ? entry : low),
    null
  );
  const worst = lowest && lowest.score <= average - MIN_EDGE ? round(lowest) : null;

  return {
    mornings,
    ready: true,
    best,
    worst,
    average: Math.round(average),
    message:
      best.length > 0
        ? `From ${mornings} mornings${mornings < 20 ? ' (an early read)' : ''}.`
        : `No sleep length stands out yet across ${mornings} mornings: you feel about the same whatever the length.`,
  };
}
