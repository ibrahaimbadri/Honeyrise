/**
 * Health Connect bridge (Android only).
 *
 * The native plugin writes exactly one finished session, once, with a stable
 * client record id so a retry replaces instead of duplicating. On the web every
 * call degrades to "not available" — there is no browser equivalent.
 */

import { Capacitor, registerPlugin } from '@capacitor/core';
import type { SleepSessionSummary } from '../utils/sensorMath.ts';
import { buildHealthStageBlocks } from '../utils/healthStages.ts';
import type { HealthStageBlock } from '../utils/healthStages.ts';
import { summariseWatchSession } from './wakeQuality.ts';
import type { RawWatchSession, WatchNight } from './wakeQuality.ts';

export interface HealthConnectStatus {
  available: boolean;
  canWriteSleep: boolean;
  /** May read sleep that a watch (through its app) or another app wrote. */
  canReadSleep: boolean;
  /** May read heart rate any watch's app synced, to re-score a finished night. */
  canReadHeartRate: boolean;
  statusText: string;
  granted: string[];
  sdkStatus: number;
}

export interface HealthPermissionResult {
  granted: string[];
  canWriteSleep: boolean;
}

export interface HealthWriteResult {
  written: boolean;
  clientRecordId?: string;
  stageCount?: number;
  error?: string;
}

interface SomnaHealthConnectPlugin {
  getHealthStatus(): Promise<HealthConnectStatus>;
  requestHealthPermissions(): Promise<HealthPermissionResult>;
  writeSleepSession(options: {
    startTimeMillis: number;
    endTimeMillis: number;
    title: string;
    clientRecordId: string;
    stages: HealthStageBlock[];
  }): Promise<HealthWriteResult>;
  readSleepSessions(options: { sinceMillis: number }): Promise<{ sessions?: RawWatchSession[]; error?: string }>;
  readHeartRate(options: { startMillis: number; endMillis: number }): Promise<{ samples?: Array<[number, number]>; error?: string }>;
  openHealthConnectSettings(): Promise<void>;
}

const SomnaHealthConnect: SomnaHealthConnectPlugin = (() => {
  if (typeof window === 'undefined') return null as unknown as SomnaHealthConnectPlugin;
  try {
    return registerPlugin<SomnaHealthConnectPlugin>('SomnaHealthConnect');
  } catch {
    return null as unknown as SomnaHealthConnectPlugin;
  }
})();

export const healthConnectSupported =
  typeof window !== 'undefined' &&
  (() => {
    try {
      return Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android';
    } catch {
      return false;
    }
  })();

const UNAVAILABLE: HealthConnectStatus = {
  available: false,
  canWriteSleep: false,
  canReadSleep: false,
  canReadHeartRate: false,
  statusText: 'Health Connect is only available in the Android app.',
  granted: [],
  sdkStatus: 0,
};

export async function getHealthConnectStatus(): Promise<HealthConnectStatus> {
  if (!healthConnectSupported) return { ...UNAVAILABLE };
  try {
    const status = await SomnaHealthConnect.getHealthStatus();
    return {
      available: Boolean(status?.available),
      canWriteSleep: Boolean(status?.canWriteSleep),
      canReadSleep: Boolean(status?.canReadSleep),
      canReadHeartRate: Boolean(status?.canReadHeartRate),
      statusText: status?.statusText ?? 'Health Connect status unknown',
      granted: Array.isArray(status?.granted) ? status.granted : [],
      sdkStatus: Number(status?.sdkStatus ?? 0),
    };
  } catch (error) {
    return {
      ...UNAVAILABLE,
      statusText: error instanceof Error ? error.message : 'Could not reach Health Connect.',
    };
  }
}

export async function requestHealthPermissions(): Promise<HealthPermissionResult> {
  if (!healthConnectSupported) {
    return { granted: [], canWriteSleep: false };
  }
  try {
    const result = await SomnaHealthConnect.requestHealthPermissions();
    return {
      granted: Array.isArray(result?.granted) ? result.granted : [],
      canWriteSleep: Boolean(result?.canWriteSleep),
    };
  } catch {
    return { granted: [], canWriteSleep: false };
  }
}

/**
 * Writes one finished night. Refuses sessions shorter than 20 minutes because a
 * partial session is not a meaningful sleep record.
 */
export async function writeNightToHealthConnect(
  session: SleepSessionSummary
): Promise<HealthWriteResult> {
  if (!healthConnectSupported) {
    return { written: false, error: 'Health Connect is only available in the Android app.' };
  }
  if (session.totalDurationMinutes < 20 || session.epochs.length === 0) {
    return { written: false, error: 'That session was too short to write to Health Connect.' };
  }

  const stages = buildHealthStageBlocks(session.epochs, session.startTime, session.endTime);

  try {
    return await SomnaHealthConnect.writeSleepSession({
      startTimeMillis: session.startTime,
      endTimeMillis: session.endTime,
      title: `Honeyrise · ${session.totalDurationMinutes} min`,
      clientRecordId: `somna-${session.id}`,
      stages,
    });
  } catch (error) {
    return {
      written: false,
      error: error instanceof Error ? error.message : 'Health Connect rejected the session.',
    };
  }
}

/** Sleep a watch or another app wrote since `sinceMillis`, with its stages, as Health Connect gave it. */
export async function readWatchSleep(sinceMillis: number): Promise<RawWatchSession[]> {
  if (!healthConnectSupported) return [];
  try {
    const result = await SomnaHealthConnect.readSleepSessions({ sinceMillis });
    return result?.sessions ?? [];
  } catch {
    return [];
  }
}

/** Nights summarised for display and check-ins, oldest first. */
export function summariseWatchNights(raw: RawWatchSession[]): WatchNight[] {
  return raw
    .map(summariseWatchSession)
    .filter((night): night is WatchNight => night !== null)
    .sort((a, b) => a.endTimeMillis - b.endTimeMillis);
}

/** [unix seconds, bpm] from Health Connect between the two times, ascending. Empty when not permitted. */
export async function readHeartRate(startMillis: number, endMillis: number): Promise<Array<[number, number]>> {
  if (!healthConnectSupported) return [];
  try {
    const result = await SomnaHealthConnect.readHeartRate({ startMillis, endMillis });
    return (result?.samples ?? [])
      .filter((p) => Array.isArray(p) && Number.isFinite(p[0]) && p[1] >= 25 && p[1] <= 250)
      .sort((a, b) => a[0] - b[0]);
  } catch {
    return [];
  }
}

export async function openHealthConnectSettings(): Promise<void> {
  if (!healthConnectSupported) return;
  try {
    await SomnaHealthConnect.openHealthConnectSettings();
  } catch {
    /* the settings screen is a convenience, not a requirement */
  }
}
