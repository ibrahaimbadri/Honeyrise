import React, { useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Download,
  HeartPulse,
  Moon,
  RefreshCw,
  Trash2,
  TrendingDown,
  TrendingUp,
  Upload,
  Zap,
} from 'lucide-react';
import { useSleepEngine } from '../context/SleepEngineContext.tsx';
import { computeRhythmConsistency, computeSleepDebt, toNightPoint } from '../services/insights.ts';
import type { NightPoint } from '../services/insights.ts';
import { formatDurationMinutes, formatTimestampTo12Hour } from '../utils/sleepMath.ts';

const RANGES = [7, 14, 30] as const;

function formatBedtime(timestamp: number): string {
  return formatTimestampTo12Hour(timestamp);
}

export const TrendsView: React.FC = () => {
  const {
    sessions,
    settings,
    updateSettings,
    deleteNight,
    exportData,
    importData,
    resetAllData,
    notify,
    healthConnectSupported,
    healthStatus,
    refreshHealthStatus,
    connectHealthConnect,
    sendNightToHealthConnect,
    watchNights,
  } = useSleepEngine();

  const [range, setRange] = useState<number>(7);
  const [showData, setShowData] = useState(false);
  const importInputRef = useRef<HTMLInputElement | null>(null);

  const nights: NightPoint[] = useMemo(
    () => sessions.slice(0, range).map(toNightPoint).reverse(),
    [sessions, range]
  );

  const debt = useMemo(
    () => computeSleepDebt(sessions, settings.targetSleepMinutes, range),
    [sessions, settings.targetSleepMinutes, range]
  );

  const rhythm = useMemo(() => computeRhythmConsistency(sessions, Math.max(range, 14)), [sessions, range]);

  const chart = useMemo(() => {
    const width = 340;
    const height = 130;
    const leftPad = 30;
    const bottomPad = 18;
    const plotWidth = width - leftPad - 8;
    const plotHeight = height - bottomPad - 8;
    const maxMinutes = Math.max(settings.targetSleepMinutes + 60, ...nights.map((night) => night.inBedMinutes), 60);

    const bars = nights.map((night, index) => {
      const slot = plotWidth / Math.max(1, nights.length);
      const barWidth = Math.max(4, slot * 0.62);
      const sleepHeight = (night.sleepMinutes / maxMinutes) * plotHeight;
      const inBedHeight = (night.inBedMinutes / maxMinutes) * plotHeight;
      const x = leftPad + index * slot + (slot - barWidth) / 2;
      return {
        night,
        x,
        barWidth,
        sleepY: 8 + (plotHeight - sleepHeight),
        sleepHeight,
        inBedY: 8 + (plotHeight - inBedHeight),
        inBedHeight,
      };
    });

    const targetY = 8 + plotHeight - (settings.targetSleepMinutes / maxMinutes) * plotHeight;
    return { width, height, leftPad, bottomPad, plotWidth, plotHeight, bars, targetY };
  }, [nights, settings.targetSleepMinutes]);

  const handleExport = () => {
    const blob = new Blob([exportData()], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `honeyrise-backup-${new Date().toISOString().slice(0, 10)}.json`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
    notify('Backup downloaded. It contains your settings and every recorded night.', 'success');
  };

  const handleImport = async (file: File) => {
    const text = await file.text();
    importData(text);
    if (importInputRef.current) importInputRef.current.value = '';
  };

  if (sessions.length === 0) {
    return (
      <div className="space-y-4 pb-6">
        <section className="bg-[#161310] border border-[#26211C] rounded-2xl p-6 text-center">
          <Moon className="w-8 h-8 text-[#8C5A3C] mx-auto" aria-hidden="true" />
          <h2 className="mt-3 text-sm font-semibold text-[#A69680]">No nights recorded yet</h2>
          <p className="mt-1.5 text-xs text-[#6E6254] leading-relaxed">
            Honeyrise starts empty on purpose — there is no demo history pretending to be your data.
            Set your wake time in the Planner, then tap <span className="text-[#A69680]">Start night</span>{' '}
            when you go to bed. Your first hypnogram appears here in the morning.
          </p>
        </section>

        <section className="bg-[#161310] border border-[#26211C] rounded-2xl p-4 space-y-3">
          <h2 className="text-xs font-medium text-[#A69680]">Sleep goal</h2>
          <div className="flex items-center justify-between text-[11px]">
            <label htmlFor="target-sleep">Target sleep per night</label>
            <span className="font-mono-tabular text-[#D97736]">
              {formatDurationMinutes(settings.targetSleepMinutes)}
            </span>
          </div>
          <input
            id="target-sleep"
            type="range"
            min={300}
            max={660}
            step={15}
            value={settings.targetSleepMinutes}
            onChange={(event) => updateSettings({ targetSleepMinutes: Number(event.target.value) })}
            className="w-full circadian-slider"
          />
          <p className="text-[11px] text-[#6E6254]">
            Used for sleep-debt maths only. It does not change the alarm.
          </p>
        </section>
      </div>
    );
  }

  const trendIcon =
    debt.trend === 'improving' ? (
      <TrendingUp className="w-4 h-4 text-[#6B8E63]" aria-hidden="true" />
    ) : debt.trend === 'worsening' ? (
      <TrendingDown className="w-4 h-4 text-[#D97736]" aria-hidden="true" />
    ) : (
      <Activity className="w-4 h-4 text-[#8C5A3C]" aria-hidden="true" />
    );

  return (
    <div className="space-y-4 pb-6">
      {/* Range selector */}
      <div className="flex items-center justify-between gap-2">
        <h1 className="text-xs font-medium text-[#6E6254]">Sleep trends</h1>
        <div className="flex gap-1 p-1 bg-[#0D0B09] border border-[#26211C] rounded-lg" role="group" aria-label="Range">
          {RANGES.map((value) => (
            <button
              key={value}
              type="button"
              onClick={() => setRange(value)}
              className={`min-h-[32px] px-2.5 rounded-md text-[11px] font-mono-tabular ${
                range === value ? 'bg-[#D97736] text-[#070605] font-semibold' : 'text-[#A69680]'
              }`}
            >
              {value}d
            </button>
          ))}
        </div>
      </div>

      {/* Debt summary */}
      <section className="bg-[#161310] border border-[#26211C] rounded-2xl p-4 space-y-3">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Zap className="w-4 h-4 text-[#D97736]" aria-hidden="true" />
            <h2 className="text-xs font-medium text-[#A69680]">Last {debt.nights} nights</h2>
          </div>
          <span className="flex items-center gap-1 text-[11px] font-mono-tabular text-[#6E6254]">
            {trendIcon}
            {debt.trend}
          </span>
        </div>

        <div className="grid grid-cols-2 gap-2">
          <div className="rounded-xl bg-[#0D0B09] border border-[#26211C] p-3">
            <span className="text-[10px] text-[#6E6254] block">Average sleep</span>
            <span className="font-mono-tabular text-lg text-[#A69680]">
              {formatDurationMinutes(debt.averageSleepMinutes)}
            </span>
            <span className="text-[10px] text-[#6E6254] block">
              of {formatDurationMinutes(settings.targetSleepMinutes)} goal
            </span>
          </div>
          <div className="rounded-xl bg-[#0D0B09] border border-[#26211C] p-3">
            <span className="text-[10px] text-[#6E6254] block">Sleep debt</span>
            <span
              className={`font-mono-tabular text-lg ${
                debt.debtMinutes > 120 ? 'text-[#D97736]' : 'text-[#6B8E63]'
              }`}
            >
              {formatDurationMinutes(debt.debtMinutes)}
            </span>
            <span className="text-[10px] text-[#6E6254] block">cumulative</span>
          </div>
          <div className="rounded-xl bg-[#0D0B09] border border-[#26211C] p-3">
            <span className="text-[10px] text-[#6E6254] block">Bedtime spread</span>
            <span className="font-mono-tabular text-lg text-[#A69680]">
              ±{debt.bedtimeConsistencyMinutes}m
            </span>
            <span className="text-[10px] text-[#6E6254] block">
              {debt.bedtimeConsistencyMinutes <= 30 ? 'very regular' : debt.bedtimeConsistencyMinutes <= 60 ? 'somewhat regular' : 'irregular'}
            </span>
          </div>
          <div className="rounded-xl bg-[#0D0B09] border border-[#26211C] p-3">
            <span className="text-[10px] text-[#6E6254] block">Efficiency</span>
            <span className="font-mono-tabular text-lg text-[#6B8E63]">{debt.averageEfficiencyPercent}%</span>
            <span className="text-[10px] text-[#6E6254] block">time asleep / in bed</span>
          </div>
        </div>

        <p className="text-[11px] text-[#6E6254] leading-relaxed">
          Consistency matters as much as duration: a ±{debt.bedtimeConsistencyMinutes}-minute swing in bedtime
          is roughly what most people see from social jetlag. Avaliability confidence is shown per night below.
        </p>
      </section>

      {/* Rhythm score — a spread, not a streak */}
      <section className="bg-[#161310] border border-[#26211C] rounded-2xl p-4 space-y-3">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Activity className="w-4 h-4 text-[#D97736]" aria-hidden="true" />
            <h2 className="text-xs font-medium text-[#A69680]">Rhythm, not streaks</h2>
          </div>
          <span className="text-[11px] font-mono-tabular text-[#6B8E63]">
            {rhythm.nights} nights
          </span>
        </div>

        <div className="flex items-center gap-3">
          <div className="relative w-16 h-16 shrink-0">
            <svg viewBox="0 0 36 36" className="w-16 h-16 -rotate-90">
              <circle cx="18" cy="18" r="15.5" fill="none" stroke="#26211C" strokeWidth="3.5" />
              <circle
                cx="18"
                cy="18"
                r="15.5"
                fill="none"
                stroke={rhythm.score >= 72 ? '#6B8E63' : rhythm.score >= 45 ? '#D97736' : '#8C5A3C'}
                strokeWidth="3.5"
                strokeLinecap="round"
                strokeDasharray={`${(rhythm.score / 100) * 97.4} 97.4`}
              />
            </svg>
            <span className="absolute inset-0 flex items-center justify-center font-mono-tabular text-sm text-[#A69680]">
              {rhythm.score}
            </span>
          </div>

          <div className="min-w-0">
            <p className="text-[11px] text-[#A69680] capitalize">{rhythm.band} timing</p>
            <p className="text-[10px] font-mono-tabular text-[#6E6254]">
              bed ±{rhythm.bedtimeSpreadMinutes}m · wake ±{rhythm.wakeSpreadMinutes}m
            </p>
          </div>
        </div>

        <p className="text-[11px] text-[#6E6254] leading-relaxed">{rhythm.note}</p>
        <p className="text-[10px] text-[#6E6254] leading-snug">
          This is a spread, not a streak: one late night moves it a little and then it recovers. There is
          nothing to break, and no day to start over from.
        </p>
      </section>

      {/* Duration chart */}
      <section className="bg-[#161310] border border-[#26211C] rounded-2xl p-4 space-y-2">
        <div className="flex items-center justify-between">
          <h2 className="text-xs font-medium text-[#A69680]">Time asleep per night</h2>
          <span className="text-[10px] font-mono-tabular text-[#6E6254]">goal {formatDurationMinutes(settings.targetSleepMinutes)}</span>
        </div>

        <div className="bg-[#0D0B09] border border-[#26211C] rounded-xl p-2">
          <svg viewBox={`0 0 ${chart.width} ${chart.height}`} className="w-full h-36" role="img" aria-label="Time asleep per night">
            <line
              x1={chart.leftPad}
              y1={chart.targetY}
              x2={chart.width - 8}
              y2={chart.targetY}
              stroke="#6B8E63"
              strokeDasharray="3 3"
              strokeWidth="1"
              opacity="0.7"
            />
            <text x="2" y={chart.targetY + 3} fill="#6B8E63" fontSize="8" fontFamily="JetBrains Mono">
              goal
            </text>

            {chart.bars.map(({ night, x, barWidth, sleepY, sleepHeight, inBedY, inBedHeight }) => (
              <g key={night.id}>
                <rect x={x} y={inBedY} width={barWidth} height={inBedHeight} rx="2" fill="#26211C" />
                <rect x={x} y={sleepY} width={barWidth} height={sleepHeight} rx="2" fill="#8C5A3C" />
                <rect
                  x={x}
                  y={sleepY}
                  width={barWidth}
                  height={Math.max(2, (night.deepPercent / 100) * sleepHeight)}
                  rx="2"
                  fill="#D97736"
                  opacity="0.85"
                />
              </g>
            ))}

            {chart.bars.map(({ night, x, barWidth }, index) =>
              index % Math.ceil(chart.bars.length / 6) === 0 ? (
                <text
                  key={`label-${night.id}`}
                  x={x + barWidth / 2}
                  y={chart.height - 4}
                  fill="#6E6254"
                  fontSize="7"
                  textAnchor="middle"
                  fontFamily="JetBrains Mono"
                >
                  {night.dateLabel}
                </text>
              ) : null
            )}
          </svg>
          <div className="flex items-center justify-center gap-3 text-[10px] text-[#6E6254] mt-1">
            <span className="flex items-center gap-1">
              <span className="w-2 h-2 rounded-sm bg-[#26211C]" /> in bed
            </span>
            <span className="flex items-center gap-1">
              <span className="w-2 h-2 rounded-sm bg-[#8C5A3C]" /> asleep
            </span>
            <span className="flex items-center gap-1">
              <span className="w-2 h-2 rounded-sm bg-[#D97736]" /> deep sleep
            </span>
          </div>
        </div>
      </section>

      {/* Per-night list */}
      <section className="bg-[#161310] border border-[#26211C] rounded-2xl p-4 space-y-2">
        <h2 className="text-xs font-medium text-[#A69680]">Nights</h2>
        <div className="divide-y divide-[#26211C]">
          {[...sessions.slice(0, range)].map((session) => {
            const confidence = session.averageBreathConfidence;
            return (
              <div key={session.id} className="py-2.5 flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5 text-[11px] text-[#A69680]">
                    <span className="font-mono-tabular">{formatBedtime(session.startTime)}</span>
                    <span className="text-[#6E6254]">→</span>
                    <span className="font-mono-tabular">{formatBedtime(session.endTime)}</span>
                  </div>
                  <p className="text-[10px] text-[#6E6254] mt-0.5">
                    {formatDurationMinutes(session.totalDurationMinutes)} in bed · {session.sleepEfficiencyPercent}% efficient
                    {confidence > 0 ? ` · signal ${Math.round(confidence * 100)}%` : ' · no breath signal'}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    deleteNight(session.id);
                    notify('Night deleted.', 'info');
                  }}
                  aria-label="Delete this night"
                  className="shrink-0 p-1.5 text-[#6E6254] hover:text-[#B4543C]"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            );
          })}
        </div>
      </section>

      {/* Health Connect */}
      <section className="bg-[#161310] border border-[#26211C] rounded-2xl p-4 space-y-3">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <HeartPulse className="w-4 h-4 text-[#D97736]" aria-hidden="true" />
            <h2 className="text-xs font-medium text-[#A69680]">Health Connect</h2>
          </div>
          <button
            type="button"
            onClick={() => void refreshHealthStatus()}
            className="text-[11px] font-mono-tabular text-[#6B8E63]"
          >
            Check
          </button>
        </div>

        {!healthConnectSupported ? (
          <p className="text-[11px] text-[#6E6254] leading-relaxed">
            Health Connect is an Android feature. In the Android build, finished nights can be written
            into your system health record so other apps can see them.
          </p>
        ) : (
          <>
            <p className="text-[11px] text-[#6E6254] leading-relaxed">
              {healthStatus?.statusText ?? 'Checking Health Connect…'}
            </p>

            {healthStatus?.available &&
              !(healthStatus.canWriteSleep && healthStatus.canReadSleep && healthStatus.canReadHeartRate) && (
              <button
                type="button"
                onClick={() => void connectHealthConnect()}
                className="w-full min-h-[42px] rounded-xl bg-[#D97736] text-[#070605] text-[12px] font-semibold"
              >
                {healthStatus.canWriteSleep ? 'Also read sleep and heart rate from my watch' : 'Connect Health Connect'}
              </button>
            )}

            {healthStatus?.canReadSleep && (
              <div className="rounded-xl border border-[#26211C] bg-[#0D0B09] p-3 text-[11px] leading-relaxed">
                <p className="text-[10px] uppercase tracking-[0.18em] text-[#8C5A3C]">From your watch</p>
                {watchNights.length === 0 ? (
                  <p className="mt-1 text-[#6E6254]">
                    No sleep from a watch or another app in the last 14 days. Open the watch&apos;s app so it
                    syncs, then come back.
                  </p>
                ) : (
                  (() => {
                    const latest = watchNights[watchNights.length - 1];
                    const hm = (minutes: number) => `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, '0')}m`;
                    return (
                      <>
                        <p className="mt-1 text-[#A69680]">
                          Latest night: asleep <span className="font-mono-tabular text-[#D97736]">{hm(latest.asleepMinutes)}</span>
                          {latest.stageMinutes &&
                            ` (light ${hm(latest.stageMinutes.light)}, deep ${hm(latest.stageMinutes.deep)}, REM ${hm(latest.stageMinutes.rem)})`}
                        </p>
                        <p className="mt-1 text-[#6E6254]">
                          {watchNights.length} night{watchNights.length === 1 ? '' : 's'} read · ended{' '}
                          {new Date(latest.endTimeMillis).toLocaleString([], { weekday: 'short', hour: '2-digit', minute: '2-digit' })} ·{' '}
                          {latest.source}
                        </p>
                        <p className="mt-1 text-[#6E6254]">
                          The watch&apos;s sleep length is used for &quot;What suits you&quot; on mornings you check in.
                          Its stages are the watch&apos;s own estimate.
                        </p>
                      </>
                    );
                  })()
                )}
              </div>
            )}

            {healthStatus?.canWriteSleep && (
              <>
                <button
                  type="button"
                  onClick={() => void sendNightToHealthConnect()}
                  className="w-full min-h-[42px] rounded-xl bg-[#D97736] text-[#070605] text-[12px] font-semibold"
                >
                  Send last night to Health Connect
                </button>

                <button
                  type="button"
                  role="switch"
                  aria-checked={settings.healthConnectEnabled}
                  onClick={() => updateSettings({ healthConnectEnabled: !settings.healthConnectEnabled })}
                  className="w-full min-h-[42px] rounded-xl border border-[#26211C] bg-[#0D0B09] px-3 flex items-center justify-between"
                >
                  <span className="text-[11px] text-[#A69680]">Write automatically after each wake-up</span>
                  <span
                    className={`text-[10px] font-mono-tabular px-2 py-0.5 rounded ${
                      settings.healthConnectEnabled
                        ? 'bg-[#6B8E63]/20 text-[#6B8E63]'
                        : 'text-[#6E6254]'
                    }`}
                  >
                    {settings.healthConnectEnabled ? 'on' : 'off'}
                  </span>
                </button>

                <p className="text-[10px] text-[#6E6254] leading-snug">
                  One record is written per night, after the session ends, keyed by the session id so a
                  retry replaces instead of duplicating. Stage labels are estimates and are stored as such.
                </p>
              </>
            )}
          </>
        )}
      </section>

      {/* Data ownership */}
      <section className="bg-[#161310] border border-[#26211C] rounded-2xl p-4 space-y-2.5">
        <button
          type="button"
          onClick={() => setShowData((value) => !value)}
          className="w-full flex items-center justify-between text-xs font-medium text-[#A69680]"
        >
          <span>Your data</span>
          <span className="text-[11px] font-mono-tabular text-[#6E6254]">{showData ? 'hide' : 'manage'}</span>
        </button>

        {showData && (
          <div className="space-y-2 pt-1">
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={handleExport}
                className="min-h-[42px] rounded-xl border border-[#26211C] bg-[#0D0B09] text-[11px] text-[#A69680] flex items-center justify-center gap-1.5"
              >
                <Download className="w-3.5 h-3.5 text-[#6B8E63]" /> Export JSON
              </button>
              <button
                type="button"
                onClick={() => importInputRef.current?.click()}
                className="min-h-[42px] rounded-xl border border-[#26211C] bg-[#0D0B09] text-[11px] text-[#A69680] flex items-center justify-center gap-1.5"
              >
                <Upload className="w-3.5 h-3.5 text-[#8C5A3C]" /> Import backup
              </button>
            </div>
            <input
              ref={importInputRef}
              type="file"
              accept="application/json"
              className="sr-only"
              onChange={(event) => {
                const file = event.target.files?.[0];
                if (file) void handleImport(file);
              }}
            />
            <button
              type="button"
              onClick={() => {
                if (window.confirm('Erase every recorded night, calibration record and setting on this device?')) {
                  resetAllData();
                }
              }}
              className="w-full min-h-[42px] rounded-xl border border-[#B4543C]/50 text-[11px] text-[#B4543C] flex items-center justify-center gap-1.5"
            >
              <Trash2 className="w-3.5 h-3.5" /> Erase all local data
            </button>
            <p className="text-[10px] text-[#6E6254] leading-relaxed">
              Everything stays on this device. Export before reinstalling — a reinstall clears app storage.
            </p>
          </div>
        )}
      </section>

      <section className="rounded-xl border border-[#D97736]/30 bg-[#D97736]/5 p-3 flex items-start gap-2">
        <AlertTriangle className="w-4 h-4 text-[#D97736] shrink-0 mt-0.5" aria-hidden="true" />
        <p className="text-[11px] text-[#6E6254] leading-relaxed">
          Stage estimates come from microphone and motion heuristics, not polysomnography, and should not be
          used to diagnose or treat any condition. If you suspect a sleep disorder, see a clinician.
        </p>
      </section>

      <button
        type="button"
        onClick={() => window.location.reload()}
        className="w-full min-h-[38px] text-[10px] text-[#6E6254] flex items-center justify-center gap-1"
      >
        <RefreshCw className="w-3 h-3" /> Reload the app
      </button>
    </div>
  );
};
