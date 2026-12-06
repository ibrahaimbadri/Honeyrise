import React, { useState } from 'react';
import { Moon } from 'lucide-react';
import type { SleepSessionSummary, SleepStageType } from '../utils/sensorMath.ts';
import { formatTimestampTo12Hour } from '../utils/sleepMath.ts';

const STAGE_Y: Record<SleepStageType, number> = {
  Awake: 18,
  'Sleep Latency': 18,
  REM: 74, // nights recorded before REM was dropped: drawn as light sleep
  'Light Sleep': 74,
  'Deep Slow-Wave': 102,
};

const STAGE_COLOR: Record<SleepStageType, string> = {
  Awake: '#6E6254',
  'Sleep Latency': '#6E6254',
  REM: '#6B8E63',
  'Light Sleep': '#6B8E63',
  'Deep Slow-Wave': '#8C5A3C',
};

const SHORT_STAGE: Record<SleepStageType, string> = {
  Awake: 'Awake',
  'Sleep Latency': 'Latency',
  REM: 'Light',
  'Light Sleep': 'Light',
  'Deep Slow-Wave': 'Quiet',
};

export const HypnogramChart: React.FC<{ session: SleepSessionSummary }> = ({ session }) => {
  const [inspected, setInspected] = useState<number | null>(null);
  const epochs = session.epochs;

  const width = 340;
  const height = 120;
  const leftPad = 32;
  const rightPad = 10;
  const plotWidth = width - leftPad - rightPad;

  const xAt = (index: number) => leftPad + (index / Math.max(1, epochs.length - 1)) * plotWidth;

  let path = '';
  epochs.forEach((epoch, index) => {
    const y = STAGE_Y[epoch.stage] ?? 74;
    path += index === 0 ? `M ${xAt(index).toFixed(1)} ${y}` : ` H ${xAt(index).toFixed(1)} V ${y}`;
  });

  const active = inspected !== null ? epochs[inspected] : null;

  if (epochs.length === 0) {
    return (
      <p className="text-xs text-[#6E6254] leading-relaxed">
        This session ended before a full one-minute epoch was recorded, so there is nothing to plot.
      </p>
    );
  }

  return (
    <div className="space-y-3">
      <div className="grid grid-cols-4 gap-2">
        {[
          { label: 'In bed', value: `${Math.floor(session.totalDurationMinutes / 60)}h ${session.totalDurationMinutes % 60}m` },
          { label: 'Efficiency', value: `${session.sleepEfficiencyPercent}%` },
          { label: 'Latency', value: `${session.latencyMinutes}m` },
          { label: 'Woke from', value: SHORT_STAGE[session.wakeStage] },
        ].map((metric) => (
          <div key={metric.label} className="bg-[#0D0B09] border border-[#26211C] rounded-xl p-2 text-center">
            <span className="text-[10px] text-[#6E6254] block">{metric.label}</span>
            <span className="text-xs font-mono-tabular font-bold text-[#A69680]">{metric.value}</span>
          </div>
        ))}
      </div>

      <div className="bg-[#0D0B09] border border-[#26211C] rounded-xl p-2">
        <div className="flex items-center justify-between text-[11px] mb-1 px-1">
          <span className="text-[#6E6254] flex items-center gap-1 font-mono-tabular">
            <Moon className="w-3.5 h-3.5 text-[#D97736]" aria-hidden="true" /> Estimated stages
          </span>
          {active ? (
            <span style={{ color: STAGE_COLOR[active.stage] }} className="font-mono-tabular font-semibold">
              min {active.relativeMinute}: {SHORT_STAGE[active.stage]}
              {active.respirationBpm > 0 ? ` · ${active.respirationBpm} bpm` : ''}
            </span>
          ) : (
            <span className="text-[#6E6254] font-mono-tabular">tap to inspect</span>
          )}
        </div>

        <svg
          viewBox={`0 0 ${width} ${height}`}
          className="w-full h-32"
          role="img"
          aria-label="Estimated sleep stage hypnogram"
          onMouseLeave={() => setInspected(null)}
        >
          {(
            [
              ['WAKE', 18],
              ['LIGHT', 74],
              ['QUIET', 102],
            ] as const
          ).map(([label, y]) => (
            <g key={label}>
              <text x="2" y={y + 3} fill="#6E6254" fontSize="8" fontFamily="JetBrains Mono">
                {label}
              </text>
              <line
                x1={leftPad}
                y1={y}
                x2={width - rightPad}
                y2={y}
                stroke="#26211C"
                strokeDasharray="2 2"
              />
            </g>
          ))}

          <path d={path} fill="none" stroke="#D97736" strokeWidth="2.2" strokeLinejoin="round" />

          {epochs.map((epoch, index) => {
            const sliceWidth = plotWidth / Math.max(1, epochs.length);
            return (
              <rect
                key={`${epoch.timestamp}-${index}`}
                x={xAt(index) - sliceWidth / 2}
                y={0}
                width={Math.max(1, sliceWidth)}
                height={height}
                fill="transparent"
                onMouseEnter={() => setInspected(index)}
                onTouchStart={() => setInspected(index)}
              />
            );
          })}

          {active && (
            <g>
              <line
                x1={xAt(inspected as number)}
                y1={0}
                x2={xAt(inspected as number)}
                y2={height}
                stroke="#A69680"
                strokeDasharray="3 2"
              />
              <circle cx={xAt(inspected as number)} cy={STAGE_Y[active.stage]} r="4" fill={STAGE_COLOR[active.stage]} />
            </g>
          )}
        </svg>

        <div className="flex justify-between text-[10px] font-mono-tabular text-[#6E6254] mt-1 px-1 border-t border-[#26211C] pt-1">
          <span>bed {formatTimestampTo12Hour(session.startTime)}</span>
          <span>target {session.targetWakeTime24}</span>
          <span>woke {formatTimestampTo12Hour(session.endTime)}</span>
        </div>
      </div>

      <div className="bg-[#0D0B09] border border-[#26211C] rounded-xl p-3 space-y-2">
        <div className="flex items-center justify-between text-[11px]">
          <span className="text-[#A69680]">Stage distribution</span>
          <span className="font-mono-tabular text-[#6E6254]">{session.totalDurationMinutes} min total</span>
        </div>

        <div className="w-full h-2.5 bg-[#161310] rounded-full overflow-hidden flex">
          {(
            [
              ['Deep Slow-Wave', session.timeInDeepMinutes, '#8C5A3C'],
              ['Light Sleep', session.timeInLightMinutes + session.timeInRemMinutes, '#6B8E63'],
              ['Awake', session.timeInAwakeMinutes, '#6E6254'],
            ] as const
          ).map(([stage, minutes, color]) => (
            <div
              key={stage}
              style={{ width: `${(minutes / Math.max(1, session.totalDurationMinutes)) * 100}%` }}
              className="h-full"
              title={`${stage}: ${minutes}m`}
            >
              <div className="h-full w-full" style={{ backgroundColor: color }} />
            </div>
          ))}
        </div>

        <div className="grid grid-cols-3 gap-1 text-[10px] font-mono-tabular text-[#6E6254]">
          {(
            [
              ['Quiet', session.timeInDeepMinutes, '#8C5A3C'],
              ['Light', session.timeInLightMinutes + session.timeInRemMinutes, '#6B8E63'],
              ['Awake', session.timeInAwakeMinutes, '#6E6254'],
            ] as const
          ).map(([label, minutes, color]) => (
            <span key={label} className="flex items-center gap-1">
              <span className="w-2 h-2 rounded-full shrink-0" style={{ backgroundColor: color }} />
              {label} {Math.round((minutes / Math.max(1, session.totalDurationMinutes)) * 100)}%
            </span>
          ))}
        </div>

        <p className="text-[10px] text-[#6E6254] leading-snug">
          Breath-signal confidence {Math.round(session.averageBreathConfidence * 100)}% · stage estimates, not
          polysomnography.
        </p>
      </div>
    </div>
  );
};
