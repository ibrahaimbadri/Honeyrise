import React, { useEffect, useState } from 'react';
import { Moon, Sun } from 'lucide-react';
import { useSleepEngine } from '../context/SleepEngineContext.tsx';
import { formatClockDuration, parseTime24ToMinutes } from '../utils/sleepMath.ts';
import { useAlarmCountdown } from '../hooks/useAlarmCountdown.ts';

/**
 * One number, very large. Time blindness is better served by "bed in 12 min"
 * than by a schedule table.
 */
export const BedtimeCountdown: React.FC = () => {
  const { selectedBedtime, nextAlarmLabel, settings } = useSleepEngine();
  const alarmCountdownSec = useAlarmCountdown(30_000);
  const [, setTick] = useState(0);

  useEffect(() => {
    const timer = window.setInterval(() => setTick((value) => value + 1), 20_000);
    return () => window.clearInterval(timer);
  }, []);

  if (!selectedBedtime) return null;

  const now = new Date();
  const nowMinutes = now.getHours() * 60 + now.getMinutes();
  const bedMinutes = parseTime24ToMinutes(selectedBedtime.bedtime24);
  const windDownMinutes = ((bedMinutes - 45) % 1440 + 1440) % 1440;

  const until = (targetMinutes: number) => {
    const diff = targetMinutes - nowMinutes;
    return diff >= 0 ? diff : diff + 1440;
  };

  const minutesToWindDown = until(windDownMinutes);
  const minutesToBed = until(bedMinutes);
  // Up to 6 h after the planned bedtime, say so instead of counting ~24 h to tomorrow's.
  const minutesPastBed = (1440 - minutesToBed) % 1440;
  const isPastBedtime = minutesPastBed > 0 && minutesPastBed <= 360;
  const isWindDownPhase = !isPastBedtime && minutesToWindDown > 0 && minutesToWindDown <= 600;
  const minutes = isPastBedtime ? minutesPastBed : isWindDownPhase ? minutesToWindDown : minutesToBed;

  const hoursPart = Math.floor(minutes / 60);
  const minutesPart = minutes % 60;

  return (
    <section
      aria-label="Time until bed"
      className="rounded-2xl border border-[#26211C] bg-gradient-to-b from-[#1a1512] to-[#12100e] p-4"
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-[10px] uppercase tracking-[0.18em] text-[#8C5A3C]">
            {isPastBedtime ? 'Past bedtime by' : isWindDownPhase ? 'Wind down in' : 'In bed in'}
          </p>

          <div className="flex items-baseline gap-1.5 mt-0.5">
            {hoursPart > 0 ? (
              <>
                <span className="font-mono-tabular text-5xl font-semibold text-[#D97736] leading-none">
                  {hoursPart}
                </span>
                <span className="text-xs text-[#6E6254]">h</span>
                <span className="font-mono-tabular text-3xl font-semibold text-[#D97736] leading-none">
                  {String(minutesPart).padStart(2, '0')}
                </span>
                <span className="text-xs text-[#6E6254]">m</span>
              </>
            ) : (
              <>
                <span className="font-mono-tabular text-5xl font-semibold text-[#D97736] leading-none">
                  {minutesPart}
                </span>
                <span className="text-xs text-[#6E6254]">min</span>
              </>
            )}
          </div>

          <p className="mt-1.5 text-[11px] text-[#6E6254]">
            {isPastBedtime
              ? `lights out was ${selectedBedtime.bedtime12} · pick fewer cycles or go to bed now`
              : isWindDownPhase
              ? `be in bed by ${selectedBedtime.bedtime12}`
              : `lights out ${selectedBedtime.bedtime12} · ${selectedBedtime.cycles} cycles`}
          </p>
        </div>

        <div className="rounded-xl border border-[#26211C] bg-[#0D0B09] px-2.5 py-2 text-right shrink-0">
          <span className="text-[9px] uppercase tracking-wider text-[#6E6254] block">
            {settings.alarmEnabled ? 'Alarm' : 'Alarm off'}
          </span>
          <span className="font-mono-tabular text-xs text-[#A69680] flex items-center justify-end gap-1">
            <Sun className="w-3 h-3 text-[#D97736]" aria-hidden="true" />
            {nextAlarmLabel}
          </span>
          {alarmCountdownSec !== null && alarmCountdownSec > 0 && (
            <span className="text-[9px] font-mono-tabular text-[#6E6254] block">
              in {formatClockDuration(alarmCountdownSec)}
            </span>
          )}
        </div>
      </div>

      <div className="mt-3 flex items-center gap-2">
        {[
          { label: 'Wind-down', minutes: isPastBedtime ? 0 : minutesToWindDown },
          { label: 'Bed', minutes: isPastBedtime ? 0 : minutesToBed },
        ].map((marker) => (
          <div key={marker.label} className="flex-1">
            <div className="h-1.5 rounded-full bg-[#0D0B09] overflow-hidden">
              <div
                className="h-full bg-[#8C5A3C]"
                style={{
                  width: `${Math.max(4, Math.min(100, 100 - (marker.minutes / 720) * 100))}%`,
                }}
              />
            </div>
            <span className="mt-1 flex items-center gap-1 text-[9px] font-mono-tabular text-[#6E6254]">
              <Moon className="w-2.5 h-2.5 text-[#8C5A3C]" aria-hidden="true" />
              {isPastBedtime ? `${marker.label} passed` : `${marker.label} in ${formatClockDuration(marker.minutes * 60)}`}
            </span>
          </div>
        ))}
      </div>
    </section>
  );
};
