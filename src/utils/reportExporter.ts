/**
 * Sleep report export.
 *
 * Deliberately NOT called "clinical" or "polysomnography": these values come from
 * a phone microphone and accelerometer, not from EEG. The report states its own
 * limitations and never invents a patient identifier.
 */

import type { SleepSessionSummary } from './sensorMath.ts';
import { formatMinutesTo12Hour, formatTimestampTo12Hour } from './sleepMath.ts';
import type { CalibrationRecord } from './sleepMath.ts';

export interface SleepReportPayload {
  reportVersion: string;
  generatedAtIso: string;
  reportId: string;
  disclaimer: string;
  deviceInfo: {
    platform: string;
    sensingModes: string[];
    estimation: string;
  };
  overnight: {
    bedtimeLocal: string;
    wakeLocal: string;
    targetWakeTime: string;
    inBedMinutes: number;
    sleepMinutes: number;
    efficiencyPercent: number;
    onsetLatencyMinutes: number;
    stageMinutes: { light: number; deep: number; rem: number; awake: number };
    stagePercent: { light: number; deep: number; rem: number; awake: number };
    wakeStage: string;
    smartWakeFired: boolean;
    endReason: string;
    breathSignalConfidencePercent: number;
  };
  respiration: {
    meanBpm: number | null;
    minBpm: number | null;
    maxBpm: number | null;
    snoreEpochs: number;
    note: string;
  };
  morning: {
    alertnessScore: number | null;
    pvtMedianMs: number | null;
    pvtLapses: number | null;
    inertia: string | null;
  };
  calibrationTrajectory: Array<{
    night: number;
    date: string;
    cycleMinutes: number;
    latencyMinutes: number;
    alertnessScore: number;
    pvtMedianMs: number;
    stageAtWake: string;
    inertia: string;
  }>;
  hypnogram: Array<{
    minute: number;
    stage: string;
    respirationBpm: number;
    movement: number;
    snore: boolean;
    breathConfidence: number;
  }>;
}

const DISCLAIMER =
  'Estimated sleep stages derived from phone microphone acoustics and accelerometer motion heuristics. ' +
  'This is a consumer wellness report, not a medical device, and it cannot diagnose or rule out any sleep ' +
  'disorder. Do not use it as a substitute for polysomnography or clinical advice.';

export function buildSleepReportPayload(
  session: SleepSessionSummary | null,
  calibrationHistory: CalibrationRecord[]
): SleepReportPayload {
  const latestCalibration = calibrationHistory[calibrationHistory.length - 1];

  if (!session) {
    return {
      reportVersion: 'Honeyrise-Report-v2.0',
      generatedAtIso: new Date().toISOString(),
      reportId: `SOMNA-${Date.now().toString(36).toUpperCase()}`,
      disclaimer: DISCLAIMER,
      deviceInfo: {
        platform: 'Honeyrise on-device',
        sensingModes: ['phone microphone (acoustic envelope)', 'accelerometer (bed motion)'],
        estimation: 'heuristic DSP, no polysomnography ground truth',
      },
      overnight: {
        bedtimeLocal: '—',
        wakeLocal: '—',
        targetWakeTime: '—',
        inBedMinutes: 0,
        sleepMinutes: 0,
        efficiencyPercent: 0,
        onsetLatencyMinutes: 0,
        stageMinutes: { light: 0, deep: 0, rem: 0, awake: 0 },
        stagePercent: { light: 0, deep: 0, rem: 0, awake: 0 },
        wakeStage: '—',
        smartWakeFired: false,
        endReason: 'no session recorded',
        breathSignalConfidencePercent: 0,
      },
      respiration: {
        meanBpm: null,
        minBpm: null,
        maxBpm: null,
        snoreEpochs: 0,
        note: 'No session recorded on this device yet.',
      },
      morning: {
        alertnessScore: latestCalibration?.alertnessScore ?? null,
        pvtMedianMs: latestCalibration?.pvtMedianMs ?? null,
        pvtLapses: latestCalibration?.pvtLapses ?? null,
        inertia: latestCalibration?.inertia ?? null,
      },
      calibrationTrajectory: calibrationHistory.map(toTrajectoryRow),
      hypnogram: [],
    };
  }

  const inBed = Math.max(1, session.totalDurationMinutes);
  const sleepMinutes =
    session.timeInLightMinutes + session.timeInDeepMinutes + session.timeInRemMinutes;
  const measuredBpm = session.epochs
    .map((epoch) => epoch.respirationBpm)
    .filter((bpm) => bpm > 0);

  return {
    reportVersion: 'Honeyrise-Report-v2.0',
    generatedAtIso: new Date().toISOString(),
    reportId: `SOMNA-${session.id.replace(/[^a-z0-9]/gi, '').slice(-8).toUpperCase()}`,
    disclaimer: DISCLAIMER,
    deviceInfo: {
      platform: 'Honeyrise on-device',
      sensingModes: ['phone microphone (acoustic envelope)', 'accelerometer (bed motion)'],
      estimation: 'heuristic DSP, no polysomnography ground truth',
    },
    overnight: {
      bedtimeLocal: formatTimestampTo12Hour(session.startTime),
      wakeLocal: formatTimestampTo12Hour(session.endTime),
      targetWakeTime: session.targetWakeTime24,
      inBedMinutes: session.totalDurationMinutes,
      sleepMinutes,
      efficiencyPercent: session.sleepEfficiencyPercent,
      onsetLatencyMinutes: session.latencyMinutes,
      stageMinutes: {
        light: session.timeInLightMinutes,
        deep: session.timeInDeepMinutes,
        rem: session.timeInRemMinutes,
        awake: session.timeInAwakeMinutes,
      },
      stagePercent: {
        light: Math.round((session.timeInLightMinutes / inBed) * 100),
        deep: Math.round((session.timeInDeepMinutes / inBed) * 100),
        rem: Math.round((session.timeInRemMinutes / inBed) * 100),
        awake: Math.round((session.timeInAwakeMinutes / inBed) * 100),
      },
      wakeStage: session.wakeStage,
      smartWakeFired: session.smartWakeFired,
      endReason: session.endReason,
      breathSignalConfidencePercent: Math.round(session.averageBreathConfidence * 100),
    },
    respiration: {
      meanBpm: measuredBpm.length > 0 ? Number((measuredBpm.reduce((a, b) => a + b, 0) / measuredBpm.length).toFixed(1)) : null,
      minBpm: measuredBpm.length > 0 ? Math.min(...measuredBpm) : null,
      maxBpm: measuredBpm.length > 0 ? Math.max(...measuredBpm) : null,
      snoreEpochs: session.epochs.filter((epoch) => epoch.snoreActive).length,
      note:
        measuredBpm.length === 0
          ? 'Breathing was not measurable during this session.'
          : `Derived from ${measuredBpm.length} epochs with a usable acoustic envelope.`,
    },
    morning: {
      alertnessScore: latestCalibration?.alertnessScore ?? null,
      pvtMedianMs: latestCalibration?.pvtMedianMs ?? null,
      pvtLapses: latestCalibration?.pvtLapses ?? null,
      inertia: latestCalibration?.inertia ?? null,
    },
    calibrationTrajectory: calibrationHistory.map(toTrajectoryRow),
    hypnogram: session.epochs.map((epoch) => ({
      minute: epoch.relativeMinute,
      stage: epoch.stage,
      respirationBpm: epoch.respirationBpm,
      movement: epoch.movementIntensity,
      snore: epoch.snoreActive,
      breathConfidence: epoch.breathConfidence,
    })),
  };
}

function toTrajectoryRow(record: CalibrationRecord) {
  return {
    night: record.night,
    date: record.dateLabel,
    cycleMinutes: record.estimatedCycleMinutes,
    latencyMinutes: record.estimatedLatencyMinutes,
    alertnessScore: record.alertnessScore,
    pvtMedianMs: record.pvtMedianMs,
    stageAtWake: record.stageAtWake,
    inertia: record.inertia,
  };
}

export function formatReportMarkdown(
  session: SleepSessionSummary | null,
  calibrationHistory: CalibrationRecord[]
): string {
  const payload = buildSleepReportPayload(session, calibrationHistory);
  const { overnight, respiration, morning } = payload;

  if (!session) {
    return `# Honeyrise sleep report\n\n_No night has been recorded on this device yet._\n\n> ${payload.disclaimer}\n`;
  }

  const hours = Math.floor(overnight.inBedMinutes / 60);
  const minutes = overnight.inBedMinutes % 60;

  return `# Honeyrise sleep report

**Report ID:** ${payload.reportId}
**Generated:** ${new Date().toLocaleString()}
**Wake target:** ${overnight.targetWakeTime} (woke ${overnight.wakeLocal})

## Night summary
- **Time in bed:** ${hours}h ${String(minutes).padStart(2, '0')}m
- **Estimated sleep:** ${Math.floor(overnight.sleepMinutes / 60)}h ${String(overnight.sleepMinutes % 60).padStart(2, '0')}m
- **Sleep efficiency:** ${overnight.efficiencyPercent}%
- **Sleep onset latency:** ${overnight.onsetLatencyMinutes} min
- **Woke from:** ${overnight.wakeStage}${overnight.smartWakeFired ? ' (smart-wake window)' : ''}
- **Breath signal confidence:** ${overnight.breathSignalConfidencePercent}%

| Stage | Minutes | % of night |
| :-- | --: | --: |
| Light sleep | ${overnight.stageMinutes.light + overnight.stageMinutes.rem} | ${overnight.stagePercent.light + overnight.stagePercent.rem}% |
| Quiet sleep (still, steady breathing) | ${overnight.stageMinutes.deep} | ${overnight.stagePercent.deep}% |
| Awake / latency | ${overnight.stageMinutes.awake} | ${overnight.stagePercent.awake}% |

## Respiration
- **Mean:** ${respiration.meanBpm ?? '—'} bpm
- **Range:** ${respiration.minBpm ?? '—'} – ${respiration.maxBpm ?? '—'} bpm
- **Snore epochs:** ${respiration.snoreEpochs}

## Morning check-in
- **Subjective alertness:** ${morning.alertnessScore ?? '—'} / 5
- **PVT median:** ${morning.pvtMedianMs ?? '—'} ms (${morning.pvtLapses ?? '—'} lapses)
- **Inertia:** ${morning.inertia ?? '—'}

## Cycle calibration
- **Nights recorded:** ${payload.calibrationTrajectory.length}
- **Current cycle estimate:** ${payload.calibrationTrajectory.at(-1)?.cycleMinutes ?? '—'} min

> ${payload.disclaimer}
`;
}

export function downloadFile(filename: string, content: string, mimeType: string): void {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  // Revoking in the same task cancels the download in some browsers.
  window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export async function copyReportToClipboard(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    /* fall through */
  }
  return false;
}

/** Kept for the old call sites that only need a stage label. */
export function formatMinutesLabel(minutes: number): string {
  return formatMinutesTo12Hour(minutes);
}
