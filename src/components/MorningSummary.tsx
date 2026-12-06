import React from 'react';
import { useSleepEngine } from '../context/SleepEngineContext.tsx';
import { formatDurationMinutes } from '../utils/sleepMath.ts';
import { stageLabel } from '../utils/sensorMath.ts';
import { HeartCommentary } from './HeartCommentary.tsx';

/** One card after the morning check-in: what last night looked like. Estimates, not measurements. */
export const MorningSummary: React.FC = () => {
  const { morningSummary: night, closeMorningSummary } = useSleepEngine();
  if (!night) return null;

  const asleep = night.timeInLightMinutes + night.timeInDeepMinutes + night.timeInRemMinutes;

  // Awakenings: each time the night goes from sleep into "Awake" after first falling asleep.
  let awakenings = 0;
  let slept = false;
  night.epochs.forEach((epoch, index) => {
    const sleeping = epoch.stage !== 'Awake' && epoch.stage !== 'Sleep Latency';
    if (sleeping) slept = true;
    if (slept && epoch.stage === 'Awake' && night.epochs[index - 1]?.stage !== 'Awake') awakenings++;
  });

  const rows: Array<[string, string]> = [
    ['Asleep', formatDurationMinutes(asleep)],
    ['Fell asleep in', night.latencyMinutes > 0 ? `${night.latencyMinutes} min` : 'not detected'],
    ['Awakenings', String(awakenings)],
    ['Woke from', stageLabel(night.wakeStage)],
  ];
  if (night.watch) {
    rows.push(['Heart rate asleep', night.watch.sleepingLowBpm ? `low ${night.watch.sleepingLowBpm} · avg ${night.watch.avgBpm} bpm` : '—']);
    rows.push(['Watch off wrist', `${night.watch.notWornMinutes} min`]);
  }

  return (
    <div
      role="dialog"
      aria-label="Last night"
      className="fixed inset-0 z-[80] bg-[#070605]/90 flex items-end sm:items-center justify-center p-4"
    >
      <div className="w-full max-w-[400px] rounded-3xl border border-[#26211C] bg-[#161310] p-5">
        <p className="text-[10px] uppercase tracking-[0.18em] text-[#8C5A3C]">Last night</p>
        <p className="mt-1 font-mono-tabular text-4xl font-semibold text-[#D97736]">
          {formatDurationMinutes(night.totalDurationMinutes)}
          <span className="ml-2 text-xs font-normal text-[#6E6254]">in bed</span>
        </p>

        <dl className="mt-4 grid grid-cols-2 gap-2">
          {rows.map(([label, value]) => (
            <div key={label} className="rounded-xl border border-[#26211C] bg-[#0D0B09] p-3">
              <dt className="text-[10px] text-[#6E6254]">{label}</dt>
              <dd className="font-mono-tabular text-sm text-[#A69680]">{value}</dd>
            </div>
          ))}
        </dl>

        <div className="mt-3 max-h-[40vh] overflow-y-auto">
          <HeartCommentary night={night} />
        </div>

        <p className="mt-3 text-[10px] text-[#6E6254] leading-snug">
          {night.watch
            ? `Estimated from sound and movement, re-scored with ${night.watch.readings} watch heart-rate readings (${night.watch.rescoredMinutes} min changed). Full detail is in the Trends tab.`
            : 'Estimated from sound and movement. Full detail is in the Trends tab.'}
        </p>

        <button
          type="button"
          onClick={closeMorningSummary}
          className="mt-4 w-full min-h-[48px] rounded-xl bg-[#D97736] text-[#070605] text-sm font-semibold"
        >
          Done
        </button>
      </div>
    </div>
  );
};
