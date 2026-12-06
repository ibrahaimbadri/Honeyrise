import React, { useEffect, useMemo, useState } from 'react';
import { AlarmClock, BellOff, Fingerprint, Sun, Timer } from 'lucide-react';
import { useSleepEngine } from '../context/SleepEngineContext.tsx';
import { usePvt } from '../hooks/usePvt.ts';
import { describePvt } from '../services/pvt.ts';
import { somnaHaptics } from '../services/hapticEngine.ts';
import { formatClockDuration } from '../utils/sleepMath.ts';
import { somnaAudio } from '../utils/audioEngine.ts';
import { stageLabel } from '../utils/sensorMath.ts';

const ALERTNESS_LABELS: Record<number, string> = {
  1: 'Heavy — I could fall back asleep',
  2: 'Groggy',
  3: 'Neutral',
  4: 'Clear-headed',
  5: 'Fully awake',
};

/**
 * The mandatory morning gate. Replaces the old PVT modal, which had a frozen
 * clock, a 3-trial test with a 150 ms floor, and no snooze handling.
 */
export const WakeGate: React.FC = () => {
  const {
    isWakeGateOpen,
    wakeReason,
    wakeElapsedSeconds,
    wakeStageAt,
    snoozeWakeAlarm,
    snoozesRemaining,
    completeWakeCheckIn,
    settings,
    notify,
  } = useSleepEngine();

  const [clock, setClock] = useState(() => new Date());
  const [alertness, setAlertness] = useState(4);
  const [showPvt, setShowPvt] = useState(true);
  const [isCompleting, setIsCompleting] = useState(false);

  const pvt = usePvt({ trialCount: 5 });

  useEffect(() => {
    if (!isWakeGateOpen) return;
    setClock(new Date());
    const timer = window.setInterval(() => setClock(new Date()), 1000);
    return () => window.clearInterval(timer);
  }, [isWakeGateOpen]);

  useEffect(() => {
    if (isWakeGateOpen) {
      pvt.reset();
      setShowPvt(true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isWakeGateOpen]);

  // Quieter while the reaction test is running.
  const testing = pvt.phase !== 'idle' && pvt.phase !== 'complete';
  useEffect(() => {
    somnaAudio.setAlarmDucked(isWakeGateOpen && testing);
  }, [isWakeGateOpen, testing]);

  const handleTap = () => {
    void somnaHaptics.triggerFeedback('subtle');
    pvt.tap();
  };

  const handleComplete = () => {
    if (isCompleting) return;
    setIsCompleting(true);
    const result = pvt.result;
    completeWakeCheckIn({ alertnessScore: alertness, pvt: result });
    setIsCompleting(false);
  };

  const handleSnooze = async () => {
    const snoozed = await snoozeWakeAlarm();
    if (snoozed) notify(`Snoozed for ${settings.snoozeMinutes} minutes.`, 'info');
  };

  const beaconStyle = useMemo(() => (settings.deafVisualBeaconEnabled ? 'beacon-pulse' : ''), [settings.deafVisualBeaconEnabled]);

  if (!isWakeGateOpen) return null;

  const minutesRinging = Math.floor(wakeElapsedSeconds / 60);

  return (
    <div className="fixed inset-0 z-[70] bg-[#070605] text-[#A69680] flex flex-col select-none overflow-y-auto">
      {settings.deafVisualBeaconEnabled && (
        <div
          aria-hidden="true"
          className={`pointer-events-none fixed inset-0 ${beaconStyle} bg-[#D97736]/25`}
        />
      )}

      <div className="relative z-10 flex-1 flex flex-col px-5 pt-[max(16px,env(safe-area-inset-top))] pb-[max(16px,env(safe-area-inset-bottom))]">
        <div className="text-center">
          <span className="inline-flex items-center gap-1.5 text-[11px] uppercase tracking-[0.18em] text-[#D97736]">
            <AlarmClock className="w-3.5 h-3.5" aria-hidden="true" />
            {wakeReason === 'smart-wake' ? 'You stirred inside your wake window' : 'Wake alarm'}
          </span>
          <p className="font-mono-tabular text-6xl font-light text-[#D97736] mt-2" aria-live="off">
            {clock.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: !settings.use24Hour })}
          </p>
          <p className="mt-1 text-xs text-[#6E6254]">
            Ringing for {formatClockDuration(wakeElapsedSeconds)} · woke from {stageLabel(wakeStageAt).toLowerCase()}
          </p>
          {minutesRinging >= 3 && (
            <p className="mt-2 text-xs text-[#D97736]">
              You have been asleep a long time — the pattern will keep getting stronger until you dismiss it.
            </p>
          )}
        </div>

        <div className="mt-5 rounded-2xl border border-[#26211C] bg-[#161310] p-4">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Fingerprint className="w-4 h-4 text-[#D97736]" aria-hidden="true" />
              <h2 className="text-xs font-medium text-[#A69680]">Reaction check</h2>
            </div>
            <span className="text-[11px] font-mono-tabular text-[#6E6254]">
              {pvt.validTrialCount}/{pvt.trialCount} trials
            </span>
          </div>

          <p className="mt-1.5 text-[11px] leading-relaxed text-[#6E6254]">
            Optional. Tap the amber circle the instant it appears. Five taps give a rough read on how
            alert you are, which the app compares across mornings and sleep lengths.
          </p>

          {!showPvt ? null : pvt.phase === 'idle' || pvt.phase === 'complete' ? (
            <div className="mt-3 space-y-2">
              {pvt.result && (
                <p className="text-xs font-mono-tabular text-[#6B8E63]">{describePvt(pvt.result)}</p>
              )}
              <button
                type="button"
                onClick={() => pvt.start()}
                className="w-full min-h-[56px] rounded-xl bg-[#D97736] text-[#070605] font-semibold text-sm"
              >
                {pvt.phase === 'complete' ? 'Retest (5 trials)' : 'Start reaction check'}
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={handleTap}
              className="mt-3 w-full h-40 rounded-xl border border-[#26211C] bg-[#0D0B09] flex items-center justify-center"
              aria-label={pvt.stimulusVisible ? 'Tap the amber target now' : 'Wait for the amber target'}
            >
              {pvt.stimulusVisible ? (
                <span className="w-24 h-24 rounded-full bg-[#D97736] text-[#070605] font-bold text-sm flex items-center justify-center">
                  TAP
                </span>
              ) : (
                <span className="font-mono-tabular text-xs text-[#6E6254]">Wait for the amber circle…</span>
              )}
            </button>
          )}

          {pvt.result && pvt.phase === 'complete' && (
            <p className="mt-2 text-[11px] text-[#6E6254]">
              Counts towards learning which sleep lengths leave you sharpest.
            </p>
          )}
        </div>

        <div className="mt-4 rounded-2xl border border-[#26211C] bg-[#161310] p-4">
          <div className="flex items-center justify-between">
            <h2 className="text-xs font-medium text-[#A69680]">How do you feel?</h2>
            <span className="text-[11px] font-mono-tabular text-[#D97736]">{alertness}/5</span>
          </div>
          <div className="mt-2 grid grid-cols-5 gap-2" role="radiogroup" aria-label="Subjective alertness">
            {[1, 2, 3, 4, 5].map((score) => (
              <button
                key={score}
                type="button"
                role="radio"
                aria-checked={alertness === score}
                onClick={() => setAlertness(score)}
                className={`min-h-[48px] rounded-xl font-mono-tabular text-sm font-semibold border ${
                  alertness === score
                    ? 'bg-[#D97736] border-[#D97736] text-[#070605]'
                    : 'bg-[#0D0B09] border-[#26211C] text-[#A69680]'
                }`}
              >
                {score}
              </button>
            ))}
          </div>
          <p className="mt-1.5 text-[11px] text-[#6E6254]">{ALERTNESS_LABELS[alertness]}</p>
        </div>

        <div className="mt-auto pt-5 space-y-2">
          <button
            type="button"
            onClick={handleComplete}
            disabled={isCompleting}
            className="w-full min-h-[52px] rounded-xl bg-[#D97736] text-[#070605] font-semibold text-sm disabled:opacity-60"
          >
            Dismiss alarm &amp; update my cycle
          </button>

          {snoozesRemaining > 0 ? (
            <button
              type="button"
              onClick={handleSnooze}
              className="w-full min-h-[48px] rounded-xl border border-[#26211C] bg-[#161310] text-xs font-medium text-[#A69680] flex items-center justify-center gap-2"
            >
              <Timer className="w-4 h-4 text-[#8C5A3C]" aria-hidden="true" />
              Snooze {settings.snoozeMinutes} min ({snoozesRemaining} left)
            </button>
          ) : (
            <p className="text-center text-[11px] text-[#6E6254] py-2">
              No snoozes left. Complete the check-in to silence the alarm.
            </p>
          )}

          <button
            type="button"
            onClick={() => setShowPvt((value) => !value)}
            className="w-full py-2 text-[11px] text-[#6E6254] flex items-center justify-center gap-1.5"
          >
            {showPvt ? <BellOff className="w-3 h-3" /> : <Sun className="w-3 h-3" />}
            {showPvt ? 'Hide reaction test' : 'Show reaction test'}
          </button>
        </div>
      </div>
    </div>
  );
};
