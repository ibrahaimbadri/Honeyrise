import { useCallback, useEffect, useRef, useState } from 'react';
import { scorePvt } from '../services/pvt.ts';
import type { PvtResult, PvtTrial } from '../services/pvt.ts';

export type PvtPhase = 'idle' | 'waiting' | 'stimulus' | 'complete';

interface UsePvtOptions {
  trialCount?: number;
  minIsiMs?: number;
  maxIsiMs?: number;
  onComplete?: (result: PvtResult) => void;
}

/**
 * Drives a real mini-PVT: randomised inter-stimulus intervals, false-start
 * detection, and a proper trial count. The arena is tap-anywhere so it also
 * works with assitive technologies that trigger a button press late.
 */
export function usePvt({
  trialCount = 5,
  minIsiMs = 1400,
  maxIsiMs = 3200,
  onComplete,
}: UsePvtOptions = {}) {
  const [phase, setPhase] = useState<PvtPhase>('idle');
  const [trials, setTrials] = useState<PvtTrial[]>([]);
  const [result, setResult] = useState<PvtResult | null>(null);
  const [stimulusVisible, setStimulusVisible] = useState(false);

  const timeoutRef = useRef<number | null>(null);
  const stimulusAtRef = useRef<number>(0);
  const trialsRef = useRef<PvtTrial[]>([]);
  const completedRef = useRef(false);

  const clearTimer = useCallback(() => {
    if (timeoutRef.current !== null) {
      window.clearTimeout(timeoutRef.current);
      timeoutRef.current = null;
    }
  }, []);

  useEffect(() => clearTimer, [clearTimer]);

  const scheduleNext = useCallback(
    (index: number) => {
      setPhase('waiting');
      setStimulusVisible(false);
      const delay = minIsiMs + Math.random() * (maxIsiMs - minIsiMs);
      timeoutRef.current = window.setTimeout(() => {
        stimulusAtRef.current = performance.now();
        setStimulusVisible(true);
        setPhase('stimulus');
      }, delay);
      // index is only used for the UI label
      void index;
    },
    [minIsiMs, maxIsiMs]
  );

  const start = useCallback(() => {
    clearTimer();
    completedRef.current = false;
    trialsRef.current = [];
    setTrials([]);
    setResult(null);
    scheduleNext(0);
  }, [clearTimer, scheduleNext]);

  const reset = useCallback(() => {
    clearTimer();
    completedRef.current = false;
    trialsRef.current = [];
    setTrials([]);
    setResult(null);
    setStimulusVisible(false);
    setPhase('idle');
  }, [clearTimer]);

  const tap = useCallback(() => {
    if (phase === 'waiting') {
      // Early tap: record a false start and restart the same trial.
      trialsRef.current = [...trialsRef.current, { reactionMs: null, falseStart: true }];
      setTrials(trialsRef.current);
      clearTimer();
      scheduleNext(trialsRef.current.length);
      return;
    }
    if (phase !== 'stimulus') return;

    const reactionMs = Math.round(performance.now() - stimulusAtRef.current);
    clearTimer();
    setStimulusVisible(false);

    const validTrials = trialsRef.current.filter((trial) => !trial.falseStart).length;

    if (reactionMs < 120) {
      // Anticipation — not a valid reaction, repeat the trial.
      trialsRef.current = [...trialsRef.current, { reactionMs: null, falseStart: true }];
      setTrials(trialsRef.current);
      scheduleNext(trialsRef.current.length);
      return;
    }

    const updated = [...trialsRef.current, { reactionMs, falseStart: false }];
    trialsRef.current = updated;
    setTrials(updated);

    if (validTrials + 1 >= trialCount) {
      const scored = scorePvt(updated);
      setResult(scored);
      setPhase('complete');
      completedRef.current = true;
      onComplete?.(scored);
      return;
    }

    scheduleNext(updated.length);
  }, [phase, clearTimer, scheduleNext, trialCount, onComplete]);

  const validTrialCount = trials.filter((trial) => !trial.falseStart).length;

  return {
    phase,
    trials,
    result,
    stimulusVisible,
    validTrialCount,
    trialCount,
    start,
    tap,
    reset,
    isRunning: phase === 'waiting' || phase === 'stimulus',
  };
}
