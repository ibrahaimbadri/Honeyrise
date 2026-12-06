/**
 * Overnight watch recording, tied to a Honeyrise sleep session.
 *
 * Start: connect to the paired watch (never shows a picker at night), switch it to real-time heart rate (every 5 s).
 * Every 5 min: fetch only the heart-rate items stored since the last poll, plus the live step/kcal counters.
 * The watch keeps measuring while the link is down, so a drop loses nothing as long as a later poll reconnects.
 * Stop: one last fetch, switch the watch back to automatic, save.
 */
import { Capacitor } from '@capacitor/core';
import { openLink } from './watchSync.ts';
import type { WatchLink } from './watchSync.ts';
import type { HeartRateTable } from './idoWatch.ts';
import { saveWatchRecording } from './storageService.ts';
import type { WatchRecording } from './storageService.ts';

const POLL_MS = 5 * 60_000;
const log = (...a: unknown[]) => console.log('[watch-night]', ...a);
const nowS = () => Math.floor(Date.now() / 1000);
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Watch-local date + seconds since midnight -> unix seconds (the watch runs on the phone's local time). */
export function toUnixSeconds(date: string, second: number): number {
  const [y, m, d] = date.split('-').map(Number);
  return Math.round(new Date(y, m - 1, d).getTime() / 1000) + second;
}

/** Appends the samples of `table` taken at or after `sinceS` to `rec`. */
export function appendHeartRate(rec: WatchRecording, table: HeartRateTable, sinceS: number): void {
  for (const s of table.samples) {
    const t = toUnixSeconds(table.date, s.second);
    if (t >= sinceS) rec.hr.push([t, s.bpm]);
  }
}

export interface RecordingSummary {
  readings: number;
  minBpm: number;
  avgBpm: number;
  maxBpm: number;
  /** Minutes inside the recording with no reading for over 2 min: watch off the wrist, or not measuring. */
  gapMinutes: number;
  drops: number;
}

const GAP_S = 120; // real-time mode stores a reading every ~5 s, so 2 min of silence is not a blip

export function summariseRecording(rec: WatchRecording): RecordingSummary | null {
  if (!rec.hr.length) return null;
  const bpm = rec.hr.map(([, b]) => b);
  let gap = 0;
  for (let i = 1; i < rec.hr.length; i++) {
    const d = rec.hr[i][0] - rec.hr[i - 1][0];
    if (d > GAP_S) gap += d;
  }
  return {
    readings: bpm.length,
    minBpm: Math.min(...bpm),
    avgBpm: Math.round(bpm.reduce((a, b) => a + b, 0) / bpm.length),
    maxBpm: Math.max(...bpm),
    gapMinutes: Math.round(gap / 60),
    drops: rec.link.filter(([, e]) => e === 'down').length,
  };
}

interface NightState {
  rec: WatchRecording;
  link: WatchLink | null;
  cursor?: HeartRateTable;
  timer?: ReturnType<typeof setTimeout>;
  busy: Promise<void>;
  stopped: boolean;
}

let active: NightState | null = null;

async function connect(state: NightState): Promise<WatchLink> {
  if (state.link) return state.link;
  const link = await openLink(() => {}, () => {
    log('link down');
    state.link = null;
    state.rec.link.push([nowS(), 'down']);
  }, false);
  state.link = link;
  state.rec.link.push([nowS(), 'up']);
  await link.setHeartRateMode('realtime'); // on every reconnect: covers a watch that rebooted or was reset by NoiseFit
  return link;
}

async function collect(state: NightState): Promise<void> {
  const link = await connect(state);
  const live = await link.readLive().catch(() => null);
  if (live) state.rec.live.push([nowS(), live.steps, live.kcal]);
  const table = await link.readHeartRate(state.cursor);
  if (table) {
    appendHeartRate(state.rec, table, Math.floor(state.rec.sessionStart / 1000) - 600);
    state.cursor = table;
  }
  log('poll', state.rec.hr.length, 'hr samples', live ? `live ${live.bpm} bpm` : 'no live');
}

async function tick(state: NightState): Promise<void> {
  try {
    await collect(state);
  } catch (e) {
    const reason = errText(e);
    log('poll failed', reason);
    if (reason === 'no watch paired yet') {
      state.stopped = true; // nothing to record; stay out of the way
      active = null;
      return;
    }
    state.rec.link.push([nowS(), `fail: ${reason}`]);
    void state.link?.close();
    state.link = null; // reconnect on the next poll
  }
  saveWatchRecording(state.rec); // save every poll, so a crash keeps the night so far
}

/**
 * Heart rate collected so far tonight (empty when no watch is recording). Used when the session finishes;
 * it lacks at most the last ≤5 minutes, which the final fetch in stopWatchNight() adds to the stored recording.
 */
export function currentWatchHeartRate(): Array<[number, number]> {
  return active ? [...active.rec.hr] : [];
}

export function isWatchNightActive(): boolean {
  return active !== null;
}

export function startWatchNight(sessionStart = Date.now()): void {
  if (active || !Capacitor.isNativePlatform()) return;
  const state: NightState = {
    rec: { sessionStart, end: null, hr: [], live: [], link: [] },
    link: null,
    busy: Promise.resolve(),
    stopped: false,
  };
  active = state;
  const loop = () => {
    if (state.stopped) return;
    state.busy = tick(state).finally(() => {
      if (!state.stopped) state.timer = setTimeout(loop, POLL_MS);
    });
  };
  log('start');
  loop();
}

export async function stopWatchNight(): Promise<WatchRecording | null> {
  const state = active;
  if (!state) return null;
  active = null;
  state.stopped = true;
  clearTimeout(state.timer);
  await state.busy;
  try {
    await collect(state);
    await state.link?.setHeartRateMode('auto');
  } catch (e) {
    // ponytail: if the watch is out of reach now it stays in real-time mode until the next night or NoiseFit resets it
    state.rec.link.push([nowS(), `fail: ${errText(e)}`]);
  } finally {
    void state.link?.close();
  }
  state.rec.end = Date.now();
  saveWatchRecording(state.rec);
  log('stop', state.rec.hr.length, 'hr samples');
  return state.rec;
}
