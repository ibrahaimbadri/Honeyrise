import React, { useState } from 'react';
import { ArrowRight, FastForward, Pause, Play, RotateCcw, Sunrise } from 'lucide-react';
import { useSleepEngine } from '../context/SleepEngineContext.tsx';

/**
 * Gradual phase advance: move the wake time 15 minutes earlier every 3 days,
 * the way chronotherapy does it, with an adherence readout that stays kind.
 */
export const PhasePlanCard: React.FC = () => {
  const {
    settings,
    phasePlan,
    phaseProgress,
    phaseAdherence,
    phasePlanPreview,
    startPhasePlan,
    togglePhasePlanPaused,
    cancelPhasePlan,
    suggestPhaseTarget,
  } = useSleepEngine();

  const [target, setTarget] = useState<string>(() => phasePlan.targetTime24 || suggestPhaseTarget());
  const [expanded, setExpanded] = useState(false);

  const preview = phasePlanPreview(target);
  const isRunning = phasePlan.active;
  const isPaused = !phasePlan.active && !phasePlan.completed && Boolean(phasePlan.startedAtIso);

  return (
    <section aria-label="Gradual wake-time shift" className="bg-[#161310] border border-[#26211C] rounded-2xl p-4 space-y-3">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Sunrise className="w-4 h-4 text-[#D97736]" aria-hidden="true" />
          <h2 className="text-xs font-medium text-[#A69680]">Shift my body clock</h2>
        </div>
        <span className="text-[10px] font-mono-tabular text-[#6E6254]">
          {phasePlan.stepMinutes}m / {phasePlan.everyDays}d
        </span>
      </div>

      {!phasePlan.active && !isPaused ? (
        <>
          <p className="text-[11px] text-[#6E6254] leading-relaxed">
            Pick a target wake time. Honeyrise moves your wake time{' '}
            <span className="text-[#A69680]">{phasePlan.stepMinutes} minutes earlier every{' '}
            {phasePlan.everyDays} days</span> until it reaches the target — small steps, not one jump. The
            alarm rings at whatever your wake time currently is.
          </p>

          <div className="flex items-center gap-2">
            <label htmlFor="phase-target" className="text-[11px] text-[#A69680] shrink-0">
              Target
            </label>
            <input
              id="phase-target"
              type="time"
              value={target}
              onChange={(event) => {
                if (event.target.value) setTarget(event.target.value);
              }}
              className="flex-1 bg-[#0D0B09] border border-[#26211C] rounded-lg px-2.5 py-2 text-sm font-mono-tabular text-[#A69680]"
            />
            <button
              type="button"
              onClick={() => setTarget(suggestPhaseTarget())}
              className="min-h-[36px] px-2.5 rounded-lg border border-[#26211C] bg-[#0D0B09] text-[10px] text-[#6E6254]"
            >
              Suggest
            </button>
          </div>

          {preview.length === 0 ? (
            <p className="text-[11px] text-[#D97736]">
              That target is not earlier than your current wake time ({settings.wakeTime24}). Pick an
              earlier time.
            </p>
          ) : (
            <>
              <button
                type="button"
                onClick={() => setExpanded((value) => !value)}
                className="w-full text-left text-[11px] font-mono-tabular text-[#6B8E63] flex items-center gap-1.5"
              >
                <FastForward className="w-3 h-3" /> {preview.length} steps · preview
                <ArrowRight className={`w-3 h-3 transition-transform ${expanded ? 'rotate-90' : ''}`} />
              </button>

              {expanded && (
                <ol className="space-y-1 max-h-40 overflow-y-auto pr-1">
                  {preview.map((step) => (
                    <li
                      key={step.step}
                      className="flex items-center justify-between text-[10px] font-mono-tabular text-[#6E6254]"
                    >
                      <span>
                        Step {step.step} · {step.time12}
                      </span>
                      <span>{step.effectiveAt.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}</span>
                    </li>
                  ))}
                </ol>
              )}

              <button
                type="button"
                onClick={() => startPhasePlan(target)}
                className="w-full min-h-[44px] rounded-xl bg-[#D97736] text-[#070605] text-xs font-semibold"
              >
                Start the plan
              </button>
            </>
          )}
        </>
      ) : (
        <>
          <div className="rounded-xl border border-[#26211C] bg-[#0D0B09] p-3 space-y-2">
            <div className="flex items-center justify-between text-[11px]">
              <span className="text-[#6E6254]">
                {phaseProgress.currentTime24} → {phaseProgress.targetTime24}
              </span>
              <span className="font-mono-tabular text-[#D97736]">
                {phaseProgress.stepsApplied}/{phaseProgress.totalSteps} steps
              </span>
            </div>

            <div className="h-1.5 rounded-full bg-[#161310] overflow-hidden">
              <div className="h-full bg-[#D97736]" style={{ width: `${Math.max(3, phaseProgress.percent)}%` }} />
            </div>

            <p className="text-[10px] font-mono-tabular text-[#6E6254]">
              {phaseProgress.completed
                ? 'Target reached.'
                : phaseProgress.daysUntilNextStep === 0
                ? 'Next step: on your next app open.'
                : `Next step in ${phaseProgress.daysUntilNextStep} day${
                    phaseProgress.daysUntilNextStep === 1 ? '' : 's'
                  }`}
              {isRunning ? '' : ' · paused'}
            </p>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <div className="rounded-xl border border-[#26211C] bg-[#0D0B09] p-2.5">
              <span className="text-[9px] uppercase tracking-wider text-[#6E6254] block">On target</span>
              <span className="font-mono-tabular text-lg text-[#6B8E63]">
                {phaseAdherence.percent}%
              </span>
              <span className="text-[9px] text-[#6E6254] block">
                {phaseAdherence.onTargetNights}/{phaseAdherence.nights} nights
              </span>
            </div>
            <div className="rounded-xl border border-[#26211C] bg-[#0D0B09] p-2.5">
              <span className="text-[9px] uppercase tracking-wider text-[#6E6254] block">Avg drift</span>
              <span className="font-mono-tabular text-lg text-[#A69680]">
                ±{phaseAdherence.averageOffsetMinutes}m
              </span>
              <span className="text-[9px] text-[#6E6254] block">from target</span>
            </div>
          </div>

          <p className="text-[11px] text-[#6E6254] leading-relaxed">{phaseAdherence.note}</p>

          <div className="flex gap-2">
            <button
              type="button"
              onClick={togglePhasePlanPaused}
              disabled={phaseProgress.completed}
              className="flex-1 min-h-[40px] rounded-xl border border-[#26211C] bg-[#0D0B09] text-[11px] text-[#A69680] flex items-center justify-center gap-1.5 disabled:opacity-40"
            >
              {isRunning ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
              {isRunning ? 'Pause' : 'Resume'}
            </button>
            <button
              type="button"
              onClick={cancelPhasePlan}
              className="flex-1 min-h-[40px] rounded-xl border border-[#26211C] bg-[#0D0B09] text-[11px] text-[#6E6254] flex items-center justify-center gap-1.5"
            >
              <RotateCcw className="w-3.5 h-3.5" /> End plan
            </button>
          </div>
        </>
      )}

      <p className="text-[10px] text-[#6E6254] leading-snug">
        Small earlier steps are the behavioural core of chronotherapy. Morning light is what makes the shift
        stick — turn on the morning prompt above. This is a routine tool, not medical treatment.
      </p>
    </section>
  );
};
