/**
 * Gradual circadian phase advance.
 *
 * The behavioural protocol behind chronotherapy is simple: wake earlier, get
 * light immediately, and move the wake time in small steps rather than all at
 * once. This module implements the schedule arithmetic only — it never claims to
 * be light therapy, and it never shifts faster than the user configured.
 *
 * Direction is deliberately one-way (earlier). Delaying is trivial to do badly
 * and is not what this feature is for.
 */

import type { PhasePlan } from './storageService.ts';
import type { SleepSessionSummary } from '../utils/sensorMath.ts';
import { formatMinutesTo12Hour, formatMinutesTo24Hour, parseTime24ToMinutes } from '../utils/sleepMath.ts';

export interface PhaseStep {
  step: number;
  time24: string;
  time12: string;
  /** When this step becomes the active wake time. */
  effectiveAt: Date;
  isTarget: boolean;
}

export interface PhaseProgress {
  active: boolean;
  completed: boolean;
  currentTime24: string;
  targetTime24: string;
  totalSteps: number;
  stepsApplied: number;
  /** 0-100, based on steps completed. */
  percent: number;
  nextStepAt: Date | null;
  daysUntilNextStep: number | null;
  remainingMinutes: number;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** Whole-day difference, ignoring time of day. */
function daysBetween(fromIso: string, to: Date): number {
  if (!fromIso) return 0;
  const from = new Date(fromIso);
  if (Number.isNaN(from.getTime())) return 0;
  const fromDay = new Date(from.getFullYear(), from.getMonth(), from.getDate()).getTime();
  const toDay = new Date(to.getFullYear(), to.getMonth(), to.getDate()).getTime();
  return Math.max(0, Math.round((toDay - fromDay) / DAY_MS));
}

/** Minutes the target sits earlier than the current wake time (0 if not earlier). */
export function minutesEarlier(currentTime24: string, targetTime24: string): number {
  const current = parseTime24ToMinutes(currentTime24);
  const target = parseTime24ToMinutes(targetTime24);
  const diff = current - target;
  return diff > 0 ? diff : 0;
}

export function buildPhaseSteps(
  currentTime24: string,
  targetTime24: string,
  stepMinutes: number,
  everyDays: number,
  startAt: Date = new Date()
): PhaseStep[] {
  const total = minutesEarlier(currentTime24, targetTime24);
  if (total <= 0) return [];

  const stepCount = Math.ceil(total / stepMinutes);
  const steps: PhaseStep[] = [];
  let cursor = parseTime24ToMinutes(currentTime24);

  for (let index = 1; index <= stepCount; index++) {
    cursor -= stepMinutes;
    const reachedTarget = cursor <= parseTime24ToMinutes(targetTime24);
    const time24 = formatMinutesTo24Hour(reachedTarget ? parseTime24ToMinutes(targetTime24) : cursor);
    steps.push({
      step: index,
      time24,
      time12: formatMinutesTo12Hour(parseTime24ToMinutes(time24)),
      effectiveAt: new Date(startAt.getTime() + index * everyDays * DAY_MS),
      isTarget: reachedTarget,
    });
  }

  return steps;
}

export function computePhaseProgress(
  plan: PhasePlan,
  currentTime24: string,
  now: Date = new Date()
): PhaseProgress {
  const totalMinutes = minutesEarlier(currentTime24, plan.targetTime24);
  const totalSteps = Math.max(1, Math.ceil(totalMinutes / Math.max(1, plan.stepMinutes)));
  const lastStepAt = plan.lastStepAtIso || plan.startedAtIso;

  const elapsedDays = daysBetween(lastStepAt, now);
  const daysUntilNextStep =
    plan.active && !plan.completed ? Math.max(0, plan.everyDays - elapsedDays) : null;

  return {
    active: plan.active,
    completed: plan.completed,
    currentTime24,
    targetTime24: plan.targetTime24,
    totalSteps,
    stepsApplied: plan.stepsApplied,
    percent: Math.min(100, Math.round((plan.stepsApplied / totalSteps) * 100)),
    nextStepAt:
      daysUntilNextStep !== null && lastStepAt
        ? new Date(new Date(lastStepAt).getTime() + plan.everyDays * DAY_MS)
        : null,
    daysUntilNextStep,
    remainingMinutes: totalMinutes,
  };
}

export interface PhaseStepOutcome {
  changed: boolean;
  nextSettingsTime24: string;
  plan: PhasePlan;
  reason: string;
}

/**
 * Applies at most one step per call. Called on app open/resume, so the schedule
 * advances the first time the user opens the app after a step is due.
 */
export function applyDuePhaseStep(
  currentTime24: string,
  plan: PhasePlan,
  now: Date = new Date()
): PhaseStepOutcome {
  if (!plan.active || plan.completed) {
    return { changed: false, nextSettingsTime24: currentTime24, plan, reason: 'No active plan.' };
  }

  const remaining = minutesEarlier(currentTime24, plan.targetTime24);
  if (remaining <= 0) {
    return {
      changed: false,
      nextSettingsTime24: currentTime24,
      plan: { ...plan, active: false, completed: true },
      reason: 'Target reached.',
    };
  }

  const reference = plan.lastStepAtIso || plan.startedAtIso;
  const elapsedDays = daysBetween(reference, now);
  if (reference && elapsedDays < plan.everyDays) {
    return {
      changed: false,
      nextSettingsTime24: currentTime24,
      plan,
      reason: `Next step in ${plan.everyDays - elapsedDays} day(s).`,
    };
  }

  const step = Math.min(plan.stepMinutes, remaining);
  const nextMinutes = parseTime24ToMinutes(currentTime24) - step;
  const nextTime24 = formatMinutesTo24Hour(nextMinutes);
  const reachedTarget = minutesEarlier(nextTime24, plan.targetTime24) <= 0;

  return {
    changed: true,
    nextSettingsTime24: reachedTarget ? plan.targetTime24 : nextTime24,
    plan: {
      ...plan,
      active: !reachedTarget,
      completed: reachedTarget,
      lastStepAtIso: now.toISOString(),
      stepsApplied: plan.stepsApplied + 1,
    },
    reason: reachedTarget
      ? 'Target wake time reached.'
      : `Moved ${step} minutes earlier.`,
  };
}

export interface PhaseAdherence {
  nights: number;
  onTargetNights: number;
  percent: number;
  averageOffsetMinutes: number;
  note: string;
}

/**
 * How often the user actually woke near the target, since the plan started.
 * Deliberately forgiving: a night counts when it lands within 25 minutes, and a
 * missed night is described as information rather than failure.
 */
export function computePhaseAdherence(
  sessions: SleepSessionSummary[],
  targetTime24: string,
  sinceIso: string,
  toleranceMinutes = 25
): PhaseAdherence {
  const since = sinceIso ? new Date(sinceIso).getTime() : 0;
  const targetMinutes = parseTime24ToMinutes(targetTime24);

  const relevant = sessions.filter((session) => session.endTime >= since);
  if (relevant.length === 0) {
    return {
      nights: 0,
      onTargetNights: 0,
      percent: 0,
      averageOffsetMinutes: 0,
      note: 'No nights recorded since the plan started.',
    };
  }

  let onTarget = 0;
  let offsetSum = 0;

  relevant.forEach((session) => {
    const woke = new Date(session.endTime);
    const wokeMinutes = woke.getHours() * 60 + woke.getMinutes();
    // Compare on a circle so 23:55 vs 00:05 is a 10-minute difference.
    let offset = Math.abs(wokeMinutes - targetMinutes);
    if (offset > 720) offset = 1440 - offset;
    offsetSum += offset;
    if (offset <= toleranceMinutes) onTarget++;
  });

  const percent = Math.round((onTarget / relevant.length) * 100);
  return {
    nights: relevant.length,
    onTargetNights: onTarget,
    percent,
    averageOffsetMinutes: Math.round(offsetSum / relevant.length),
    note:
      percent >= 70
        ? 'Your wake time is holding close to target.'
        : percent >= 40
        ? 'Partly on target — the drift is worth looking at, not punishing.'
        : 'The wake time is still moving. Smaller steps or a pause is fine.',
  };
}

/** Suggested target: one hour earlier than now, never before 04:30. */
export function suggestTarget(currentTime24: string): string {
  const current = parseTime24ToMinutes(currentTime24);
  const floor = 4 * 60 + 30;
  const suggested = Math.max(floor, current - 60);
  return formatMinutesTo24Hour(suggested);
}
