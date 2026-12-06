/**
 * Honeyrise — overnight session state machine.
 *
 * Fixes over the previous version:
 *  - Epochs are closed against the wall clock and MISSED epochs are back-filled,
 *    so a throttled interval no longer silently shortens the night.
 *  - Awakenings are representable (the old classifier could never emit 'Awake').
 *  - Non-Light stage changes need two consecutive agreeing epochs (dwell), which
 *    stops the hypnogram from flickering every minute.
 *  - Sleep onset reports a measured latency that feeds the calibration EMA.
 */

import { classifyEpoch, summarizeSleepSession, STAGE_THRESHOLDS } from '../utils/sensorMath.ts';
import type { RespirationTelemetry, SleepEpoch, SleepSessionSummary, SleepStageType } from '../utils/sensorMath.ts';
import type { SessionEndReason } from '../utils/sensorMath.ts';
import { refineStagesWithActigraphy } from './actigraphy.ts';
import type { ActigraphyRefinement } from './actigraphy.ts';
import { refineStagesWithHeartRate } from './heartRateStaging.ts';

export interface SessionConfig {
  wakeTime24: string;
  smartWakeWindowMinutes: number;
  /**
   * True when the accelerometer contributed to this session. Only then is the
   * Cole–Kripke pass meaningful (it is calibrated for actigraphy counts).
   */
  useActigraphy?: boolean;
  /** Adjusts the movement-index → activity-count mapping. */
  activityGain?: number;
}

export interface SleepStageEngineEvents {
  onStageChange?: (stage: SleepStageType) => void;
  onSleepOnset?: (timestamp: number, latencyMinutes: number) => void;
  /**
   * Emitted when the stage machine believes an early wake is appropriate.
   * Return true when the alarm actually fired; anything else keeps the engine
   * offering later candidates.
   */
  onSmartWakeCandidate?: (stage: SleepStageType, at: number) => boolean | void;
  onEpochRecorded?: (epoch: SleepEpoch) => void;
  onSessionFinish?: (summary: SleepSessionSummary) => void;
}

const EPOCH_MS = 60_000;
const TICK_MS = 5_000;

interface MinuteBuffer {
  movement: number[];
  bpm: number[];
  confidence: number[];
  /** Telemetry samples this minute that heard snoring. */
  snore: number;
}

function emptyBuffer(): MinuteBuffer {
  return { movement: [], bpm: [], confidence: [], snore: 0 };
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[middle - 1] + sorted[middle]) / 2 : sorted[middle];
}

class SleepStageEngine {
  private isSessionActive = false;
  private sessionId = '';
  private sessionStart = 0;
  private config: SessionConfig = { wakeTime24: '06:30', smartWakeWindowMinutes: 30 };

  private epochs: SleepEpoch[] = [];
  private events: SleepStageEngineEvents = {};

  private buffer: MinuteBuffer = emptyBuffer();
  private nextEpochBoundary = 0;
  private tickTimerId: number | null = null;

  private currentStage: SleepStageType = 'Sleep Latency';
  private pendingStage: SleepStageType | null = null;
  private pendingCount = 0;

  private lowMovementRun = 0;
  private highMovementRun = 0;

  private onsetRecorded = false;
  private smartWakeFired = false;
  private lastTelemetryAt = 0;
  private lastRefinement: ActigraphyRefinement | null = null;

  public setEvents(events: SleepStageEngineEvents): void {
    this.events = events;
  }

  public getIsSessionActive(): boolean {
    return this.isSessionActive;
  }

  public getCurrentStage(): SleepStageType {
    return this.currentStage;
  }

  public getEpochs(): SleepEpoch[] {
    return [...this.epochs];
  }

  public getSessionStart(): number {
    return this.sessionStart;
  }

  public startSession(config: SessionConfig): void {
    this.stopSession();
    this.config = config;
    this.isSessionActive = true;
    this.sessionId = `session_${Date.now()}`;
    this.sessionStart = Date.now();
    this.nextEpochBoundary = this.sessionStart + EPOCH_MS;
    this.epochs = [];
    this.buffer = emptyBuffer();
    this.currentStage = 'Sleep Latency';
    this.pendingStage = null;
    this.pendingCount = 0;
    this.lowMovementRun = 0;
    this.highMovementRun = 0;
    this.onsetRecorded = false;
    this.smartWakeFired = false;
    this.lastTelemetryAt = 0;

    this.tickTimerId = window.setInterval(() => this.tick(), TICK_MS);
    this.events.onStageChange?.(this.currentStage);
  }

  public ingestTelemetry(telemetry: RespirationTelemetry): void {
    if (!this.isSessionActive) return;

    // Demo mode is never allowed to drive staging or the alarm.
    if (telemetry.availability === 'demo') return;

    this.lastTelemetryAt = Date.now();
    this.buffer.movement.push(telemetry.movementMagnitude);
    if (this.buffer.movement.length > 600) this.buffer.movement.shift();

    if (telemetry.bpm > 0 && telemetry.confidence >= STAGE_THRESHOLDS.minBreathConfidence) {
      this.buffer.bpm.push(telemetry.bpm);
      this.buffer.confidence.push(telemetry.confidence);
      if (this.buffer.bpm.length > 600) this.buffer.bpm.shift();
      if (this.buffer.confidence.length > 600) this.buffer.confidence.shift();
    }

    if (telemetry.snoreDetected) this.buffer.snore++;
  }

  /**
   * @param watchHr [unix seconds, bpm] from the watch for this night, if one was recording. It re-scores
   * awake, deep and REM after the phone passes (see heartRateStaging.ts).
   */
  public finishSession(endReason: SessionEndReason = 'dismissed', watchHr: Array<[number, number]> = []): SleepSessionSummary {
    // Cole–Kripke refinement runs once, retrospectively, when accelerometer data
    // contributed to the session. It re-scores awakenings but never changes the
    // live decision that was used to ring the alarm.
    if (this.config.useActigraphy) {
      this.lastRefinement = refineStagesWithActigraphy(this.epochs, {
        gain: this.config.activityGain,
      });
    } else {
      this.lastRefinement = null;
    }

    let epochs = this.lastRefinement?.applied ? this.lastRefinement.epochs : this.epochs;

    // Heart rate goes last: it is the strongest wake and REM signal available, so it has the final say.
    const heart = watchHr.length ? refineStagesWithHeartRate(epochs, watchHr) : null;
    if (heart?.applied) epochs = heart.epochs;

    const summary = summarizeSleepSession(
      this.sessionId,
      this.sessionStart,
      Date.now(),
      this.config.wakeTime24,
      epochs,
      { endReason, smartWakeFired: this.smartWakeFired }
    );
    if (heart?.applied) {
      const c = heart.changed;
      summary.watch = {
        readings: watchHr.length,
        notWornMinutes: heart.notWornMinutes,
        sleepingLowBpm: heart.sleepingLowBpm,
        avgBpm: heart.avgBpm,
        rescoredMinutes: c.awake + c.deep + c.rem + c.light,
        settleBpm: heart.settleBpm,
        firstHalfBpm: heart.firstHalfBpm,
        secondHalfBpm: heart.secondHalfBpm,
        lowAtFraction: heart.lowAtFraction,
        surges: heart.surges,
        sleepMinutesWithHr: heart.sleepMinutesWithHr,
      };
    }
    this.stopSession();
    this.events.onSessionFinish?.(summary);
    return summary;
  }

  /** Populated after `finishSession()` when actigraphy scoring was applied. */
  public getLastActigraphyRefinement(): ActigraphyRefinement | null {
    return this.lastRefinement;
  }

  public stopSession(): void {
    this.isSessionActive = false;
    if (this.tickTimerId !== null) {
      window.clearInterval(this.tickTimerId);
      this.tickTimerId = null;
    }
  }

  /* ---------------------------- internals ---------------------------- */

  private tick(): void {
    if (!this.isSessionActive) return;
    const now = Date.now();

    // Close every elapsed epoch. If the WebView was suspended the missed minutes
    // are recorded as gaps (see closeEpoch), so the night keeps its real length.
    let guard = 0;
    while (now >= this.nextEpochBoundary && guard < 12 * 60) {
      this.closeEpoch(this.nextEpochBoundary);
      this.nextEpochBoundary += EPOCH_MS;
      guard++;
    }
  }

  private closeEpoch(epochEnd: number): void {
    const movementSamples = this.buffer.movement;

    // No telemetry at all this minute (WebView suspended, sensor dead). That is
    // "unknown", not "lying still": hold the stage and leave the stillness runs
    // alone, otherwise a gap is scored as sleep onset or deep sleep.
    if (movementSamples.length === 0) {
      const gap: SleepEpoch = {
        timestamp: epochEnd,
        relativeMinute: this.epochs.length,
        stage: this.currentStage,
        respirationBpm: 0,
        movementIntensity: 0,
        snoreActive: false,
        breathConfidence: 0,
      };
      this.epochs.push(gap);
      this.events.onEpochRecorded?.(gap);
      return;
    }

    const meanMovement =
      movementSamples.length > 0
        ? movementSamples.reduce((a, b) => a + b, 0) / movementSamples.length
        : 0;
    const peakMovement = movementSamples.length > 0 ? Math.max(...movementSamples) : 0;
    const bpm = median(this.buffer.bpm);
    const confidence =
      this.buffer.confidence.length > 0
        ? this.buffer.confidence.reduce((a, b) => a + b, 0) / this.buffer.confidence.length
        : 0;

    // Movement runs use the peak, not the mean: a single real toss must count.
    if (peakMovement >= STAGE_THRESHOLDS.awakeMovement) {
      this.highMovementRun++;
      this.lowMovementRun = 0;
    } else if (meanMovement < STAGE_THRESHOLDS.lightMovement) {
      this.lowMovementRun++;
      this.highMovementRun = 0;
    } else {
      this.lowMovementRun = 0;
      this.highMovementRun = 0;
    }

    const relativeMinute = this.epochs.length;
    const snoreShare = this.buffer.snore / movementSamples.length;
    const candidate = classifyEpoch({
      previousStage: this.currentStage,
      minutesSinceInBed: relativeMinute + 1,
      lowMovementRun: this.lowMovementRun,
      highMovementRun: this.highMovementRun,
      // One loud instant (a cough, a door) must not score the whole minute as
      // awake: capped just under the awake limit, it takes a sustained minute or
      // two consecutive restless ones.
      movementIndex: Math.max(meanMovement, Math.min(peakMovement * 0.8, 0.49)),
      breathBpm: bpm,
      breathConfidence: confidence,
      // Share of the minute with snoring. One flagged second used to mark the
      // whole minute, and a snoring minute can be neither deep nor REM.
      snoreRatio: snoreShare,
      hasSlept: this.onsetRecorded,
      baselineBpm: this.breathingBaseline(),
    });

    const previousStage = this.currentStage;
    const committed = this.applyDwell(candidate);
    this.currentStage = committed;

    const epoch: SleepEpoch = {
      timestamp: epochEnd,
      relativeMinute,
      stage: committed,
      respirationBpm: Number(bpm.toFixed(1)),
      movementIntensity: Number(meanMovement.toFixed(2)),
      snoreActive: snoreShare >= 0.2,
      breathConfidence: Number(confidence.toFixed(2)),
    };
    this.epochs.push(epoch);
    this.events.onEpochRecorded?.(epoch);
    this.events.onStageChange?.(committed);

    if (!this.onsetRecorded && committed !== 'Awake' && committed !== 'Sleep Latency') {
      this.onsetRecorded = true;
      this.events.onSleepOnset?.(
        epochEnd,
        Math.max(1, Math.round((epochEnd - this.sessionStart) / 60000))
      );
    }

    // Spec 2.3: wake on a transition out of Deep/REM into light sleep. The alarm
    // service decides whether we are inside the window, so the flag is only
    // set when it accepts. (It used to be burned by the first light minutes of
    // the night, which meant smart wake could never fire in the window.)
    // (Now movement-driven.) Stirring in your sleep is the well-supported sign
    // of light sleep, and it does not depend on telling stages apart. So a
    // candidate is: any stir once asleep, or leaving a quiet stretch.
    const stirred =
      this.onsetRecorded &&
      (committed === 'Awake' || (committed === 'Light Sleep' && peakMovement >= STAGE_THRESHOLDS.awakeMovement));
    const leftQuiet = previousStage === 'Deep Slow-Wave' && committed === 'Light Sleep';
    if (!this.smartWakeFired && (stirred || leftQuiet)) {
      this.smartWakeFired = this.events.onSmartWakeCandidate?.(committed, epochEnd) === true;
    }

    this.buffer = emptyBuffer();
  }

  /** Median breathing rate over tonight's confident sleep minutes; 0 until there are enough. */
  private breathingBaseline(): number {
    const rates = this.epochs
      .filter(
        (epoch) =>
          epoch.respirationBpm > 0 &&
          epoch.breathConfidence >= STAGE_THRESHOLDS.minBreathConfidence &&
          epoch.stage !== 'Awake' &&
          epoch.stage !== 'Sleep Latency'
      )
      .map((epoch) => epoch.respirationBpm);
    return rates.length >= STAGE_THRESHOLDS.baselineMinEpochs ? median(rates) : 0;
  }

  /**
   * Two-epoch dwell for stage escalation/de-escalation. Light Sleep is the
   * default state and commits immediately; Awake commits immediately because
   * an arousal must not be delayed by a minute.
   */
  private applyDwell(candidate: SleepStageType): SleepStageType {
    if (candidate === this.currentStage) {
      this.pendingStage = null;
      this.pendingCount = 0;
      return this.currentStage;
    }
    if (candidate === 'Awake') {
      this.pendingStage = null;
      this.pendingCount = 0;
      return 'Awake';
    }
    if (candidate === 'Light Sleep') {
      this.pendingStage = null;
      this.pendingCount = 0;
      return 'Light Sleep';
    }
    if (this.pendingStage === candidate) {
      this.pendingCount++;
    } else {
      this.pendingStage = candidate;
      this.pendingCount = 1;
    }
    if (this.pendingCount >= 2) {
      this.pendingStage = null;
      this.pendingCount = 0;
      return candidate;
    }
    return this.currentStage;
  }
}

export const somnaSleepStageEngine = new SleepStageEngine();
