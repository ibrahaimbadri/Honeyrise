import React, { useMemo, useState } from 'react';
import {
  Activity,
  Brain,
  CheckCircle2,
  Copy,
  FileDown,
  Moon,
  TrendingDown,
  Zap,
} from 'lucide-react';
import { useSleepEngine } from '../context/SleepEngineContext.tsx';
import { HypnogramChart } from './HypnogramChart.tsx';
import { WatchSyncCard } from './WatchSyncCard.tsx';
import { usePvt } from '../hooks/usePvt.ts';
import { describePvt } from '../services/pvt.ts';
import {
  buildSleepReportPayload,
  copyReportToClipboard,
  downloadFile,
  formatReportMarkdown,
} from '../utils/reportExporter.ts';
import { formatDurationMinutes } from '../utils/sleepMath.ts';

const ALERTNESS_LABELS: Record<number, string> = {
  1: 'Heavy sleep inertia',
  2: 'Groggy',
  3: 'Neutral',
  4: 'Clear',
  5: 'Fully awake',
};

export const CalibrationLabView: React.FC = () => {
  const {
    settings,
    calibrationHistory,
    latestSession,
    lastCalibration,
    logMorningCheckIn,
    notify,
  } = useSleepEngine();

  const [alertness, setAlertness] = useState(4);
  const [hasCopied, setHasCopied] = useState(false);
  const [showAdvanced, setShowAdvanced] = useState(false);

  const pvt = usePvt({ trialCount: 5 });

  const handleLog = () => {
    logMorningCheckIn({ alertnessScore: alertness, pvt: pvt.result });
  };

  const convergence = useMemo(() => {
    const points = calibrationHistory.map((record) => record.estimatedCycleMinutes);
    if (points.length === 0) return null;

    const min = Math.min(...points, settings.personalCycleMinutes) - 1;
    const max = Math.max(...points, settings.personalCycleMinutes) + 1;
    const span = Math.max(2, max - min);
    const width = 340;
    const height = 120;
    const leftPad = 30;
    const rightPad = 10;
    const topPad = 12;
    const bottomPad = 14;
    const plotWidth = width - leftPad - rightPad;
    const plotHeight = height - topPad - bottomPad;

    const coords = points.map((value, index) => {
      const x = leftPad + (index / Math.max(1, points.length - 1)) * plotWidth;
      const y = topPad + ((max - value) / span) * plotHeight;
      return { x, y, value };
    });

    return { width, height, coords, min, max };
  }, [calibrationHistory, settings.personalCycleMinutes]);

  const handleDownloadJson = () => {
    const payload = buildSleepReportPayload(latestSession, calibrationHistory);
    downloadFile(
      `somnacycle-report-${new Date().toISOString().slice(0, 10)}.json`,
      JSON.stringify(payload, null, 2),
      'application/json'
    );
    notify('Report exported as JSON.', 'success');
  };

  const handleDownloadMarkdown = () => {
    const markdown = formatReportMarkdown(latestSession, calibrationHistory);
    downloadFile(
      `somnacycle-report-${new Date().toISOString().slice(0, 10)}.md`,
      markdown,
      'text/markdown'
    );
    notify('Report exported as Markdown.', 'success');
  };

  const handleCopy = async () => {
    const markdown = formatReportMarkdown(latestSession, calibrationHistory);
    const copied = await copyReportToClipboard(markdown);
    if (copied) {
      setHasCopied(true);
      window.setTimeout(() => setHasCopied(false), 2500);
      notify('Report copied to the clipboard.', 'success');
    } else {
      notify('The clipboard is not available in this context.', 'warning');
    }
  };

  return (
    <div className="space-y-4 pb-6">
      <WatchSyncCard />

      {/* Calibration status */}
      <section className="bg-[#161310] border border-[#26211C] rounded-2xl p-4 space-y-2">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Brain className="w-4 h-4 text-[#D97736]" aria-hidden="true" />
            <h2 className="text-xs font-medium text-[#A69680]">Your model</h2>
          </div>
          <span className="text-[11px] font-mono-tabular text-[#6B8E63]">
            {calibrationHistory.length} night{calibrationHistory.length === 1 ? '' : 's'}
          </span>
        </div>

        <div className="grid grid-cols-2 gap-2">
          <div className="rounded-xl bg-[#0D0B09] border border-[#26211C] p-3">
            <span className="text-[10px] text-[#6E6254] block">Cycle length</span>
            <span className="font-mono-tabular text-lg text-[#A69680]">
              {settings.personalCycleMinutes.toFixed(1)}m
            </span>
          </div>
          <div className="rounded-xl bg-[#0D0B09] border border-[#26211C] p-3">
            <span className="text-[10px] text-[#6E6254] block">Onset latency</span>
            <span className="font-mono-tabular text-lg text-[#A69680]">
              {settings.sleepLatencyMinutes.toFixed(1)}m
            </span>
          </div>
        </div>

        <p className="text-[11px] text-[#6E6254] leading-relaxed">
          The model only moves when a night contains enough clean cycles to fit a period. If the estimate is
          weak, the value is held steady instead of drifting — the previous build nudged the number by 0.3 min
          and then rounded it back to where it started.
        </p>
      </section>

      {/* Morning check-in */}
      <section aria-label="Morning check-in" className="bg-[#161310] border border-[#26211C] rounded-2xl p-4 space-y-3">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Activity className="w-4 h-4 text-[#D97736]" aria-hidden="true" />
            <h2 className="text-xs font-medium text-[#A69680]">Morning check-in</h2>
          </div>
          <span className="text-[11px] font-mono-tabular text-[#6B8E63]">{alertness}/5</span>
        </div>

        <div>
          <p className="text-[11px] text-[#6E6254] mb-1.5">{ALERTNESS_LABELS[alertness]}</p>
          <div className="grid grid-cols-5 gap-2" role="radiogroup" aria-label="Alertness">
            {[1, 2, 3, 4, 5].map((score) => (
              <button
                key={score}
                type="button"
                role="radio"
                aria-checked={alertness === score}
                onClick={() => setAlertness(score)}
                className={`min-h-[44px] rounded-xl font-mono-tabular text-sm font-semibold border ${
                  alertness === score
                    ? 'bg-[#D97736] border-[#D97736] text-[#070605]'
                    : 'bg-[#0D0B09] border-[#26211C] text-[#A69680]'
                }`}
              >
                {score}
              </button>
            ))}
          </div>
        </div>

        <div className="rounded-xl border border-[#26211C] bg-[#0D0B09] p-3">
          <div className="flex items-center justify-between">
            <span className="text-[11px] text-[#A69680] flex items-center gap-1.5">
              <Zap className="w-3.5 h-3.5 text-[#D97736]" /> Reaction test (5 trials)
            </span>
            <span className="text-[10px] font-mono-tabular text-[#6E6254]">
              {pvt.validTrialCount}/{pvt.trialCount}
            </span>
          </div>

          {pvt.phase === 'idle' || pvt.phase === 'complete' ? (
            <div className="mt-2 space-y-2">
              {pvt.result && (
                <p className="text-[11px] font-mono-tabular text-[#6B8E63]">{describePvt(pvt.result)}</p>
              )}
              <button
                type="button"
                onClick={() => pvt.start()}
                className="w-full min-h-[44px] rounded-xl bg-[#D97736] text-[#070605] text-xs font-semibold"
              >
                {pvt.phase === 'complete' ? 'Retest' : 'Start test'}
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => pvt.tap()}
              className="mt-2 w-full h-32 rounded-xl border border-[#26211C] bg-[#161310] flex items-center justify-center"
            >
              {pvt.stimulusVisible ? (
                <span className="w-20 h-20 rounded-full bg-[#D97736] text-[#070605] font-bold text-xs flex items-center justify-center">
                  TAP
                </span>
              ) : (
                <span className="text-[11px] font-mono-tabular text-[#6E6254]">Wait for the amber circle…</span>
              )}
            </button>
          )}
        </div>

        <button
          type="button"
          onClick={handleLog}
          className="w-full min-h-[48px] rounded-xl bg-[#D97736] text-[#070605] text-sm font-semibold flex items-center justify-center gap-2"
        >
          <CheckCircle2 className="w-4 h-4" />
          Log check-in &amp; update my model
        </button>

        {lastCalibration && (
          <div className="rounded-xl border border-[#6B8E63]/40 bg-[#6B8E63]/5 p-3 space-y-1">
            <p className="text-[11px] text-[#A69680]">{lastCalibration.outcome.summary}</p>
            <p className="text-[10px] font-mono-tabular text-[#6E6254]">
              cycle {lastCalibration.outcome.cycleDeltaMinutes >= 0 ? '+' : ''}
              {lastCalibration.outcome.cycleDeltaMinutes.toFixed(2)}m · latency{' '}
              {lastCalibration.outcome.latencyDeltaMinutes >= 0 ? '+' : ''}
              {lastCalibration.outcome.latencyDeltaMinutes.toFixed(2)}m · model confidence{' '}
              {lastCalibration.outcome.confidencePercent}%
            </p>
            <p className="text-[10px] text-[#6E6254] leading-snug">{lastCalibration.cycleEstimate.reason}</p>
            {!lastCalibration.persisted && (
              <p className="text-[10px] text-[#B4543C]">{lastCalibration.persistError}</p>
            )}
          </div>
        )}
      </section>

      {/* Hypnogram */}
      <section aria-label="Last night hypnogram" className="bg-[#161310] border border-[#26211C] rounded-2xl p-4 space-y-3">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Moon className="w-4 h-4 text-[#D97736]" aria-hidden="true" />
            <h2 className="text-xs font-medium text-[#A69680]">Last night</h2>
          </div>
          {latestSession && (
            <span className="text-[11px] font-mono-tabular text-[#6B8E63]">
              {latestSession.sleepEfficiencyPercent}% efficiency
            </span>
          )}
        </div>

        {latestSession ? (
          <HypnogramChart session={latestSession} />
        ) : (
          <p className="text-xs text-[#6E6254] leading-relaxed py-2">
            No night recorded yet. Start a session from the Planner before bed; the hypnogram, stage totals and
            cycle fit all come from that recording.
          </p>
        )}
      </section>

      {/* Convergence */}
      <section aria-label="Cycle convergence" className="bg-[#161310] border border-[#26211C] rounded-2xl p-4 space-y-3">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <TrendingDown className="w-4 h-4 text-[#6B8E63]" aria-hidden="true" />
            <h2 className="text-xs font-medium text-[#A69680]">Cycle estimate history</h2>
          </div>
          <span className="text-[11px] font-mono-tabular text-[#6E6254]">
            {calibrationHistory.length > 0 ? `${calibrationHistory.length} points` : 'no data'}
          </span>
        </div>

        {convergence ? (
          <div className="bg-[#0D0B09] border border-[#26211C] rounded-xl p-2">
            <svg viewBox={`0 0 ${convergence.width} ${convergence.height}`} className="w-full h-32" role="img" aria-label="Cycle length estimate over nights">
              <text x="2" y="16" fill="#6E6254" fontSize="8" fontFamily="JetBrains Mono">
                {convergence.max.toFixed(0)}m
              </text>
              <text x="2" y={convergence.height - 4} fill="#6E6254" fontSize="8" fontFamily="JetBrains Mono">
                {convergence.min.toFixed(0)}m
              </text>
              <polyline
                fill="none"
                stroke="#D97736"
                strokeWidth="2"
                points={convergence.coords.map((point) => `${point.x.toFixed(1)},${point.y.toFixed(1)}`).join(' ')}
              />
              {convergence.coords.map((point, index) => (
                <circle
                  key={index}
                  cx={point.x}
                  cy={point.y}
                  r={index === convergence.coords.length - 1 ? 4 : 2.5}
                  fill={index === convergence.coords.length - 1 ? '#6B8E63' : '#D97736'}
                />
              ))}
            </svg>
            <p className="text-[10px] font-mono-tabular text-[#6E6254] px-1">
              {calibrationHistory[0]?.dateLabel} · {calibrationHistory[0]?.estimatedCycleMinutes.toFixed(1)}m →{' '}
              {calibrationHistory.at(-1)?.dateLabel} · {settings.personalCycleMinutes.toFixed(1)}m
            </p>
          </div>
        ) : (
          <p className="text-xs text-[#6E6254] leading-relaxed">
            The convergence chart appears after your first calibrated night. Nothing is plotted in advance.
          </p>
        )}
      </section>

      {/* Export */}
      <section className="bg-[#161310] border border-[#26211C] rounded-2xl p-4 space-y-3">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <FileDown className="w-4 h-4 text-[#D97736]" aria-hidden="true" />
            <h2 className="text-xs font-medium text-[#A69680]">Export for your doctor</h2>
          </div>
          <span className="text-[10px] font-mono-tabular text-[#6B8E63]">on-device only</span>
        </div>

        <p className="text-[11px] text-[#6E6254] leading-relaxed">
          A plain-language report with the night summary, stage estimates, respiration and your calibration
          history. It states its own limitations and is not a polysomnogram.
        </p>

        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            onClick={handleDownloadJson}
            className="min-h-[44px] rounded-xl border border-[#26211C] bg-[#0D0B09] text-[11px] text-[#A69680] flex items-center justify-center gap-1.5"
          >
            <FileDown className="w-3.5 h-3.5 text-[#D97736]" /> JSON
          </button>
          <button
            type="button"
            onClick={handleDownloadMarkdown}
            className="min-h-[44px] rounded-xl border border-[#26211C] bg-[#0D0B09] text-[11px] text-[#A69680] flex items-center justify-center gap-1.5"
          >
            <FileDown className="w-3.5 h-3.5 text-[#6B8E63]" /> Markdown
          </button>
        </div>

        <button
          type="button"
          onClick={handleCopy}
          className="w-full min-h-[44px] rounded-xl border border-[#26211C] bg-[#0D0B09] text-[11px] text-[#A69680] flex items-center justify-center gap-1.5"
        >
          {hasCopied ? (
            <>
              <CheckCircle2 className="w-3.5 h-3.5 text-[#6B8E63]" /> Copied
            </>
          ) : (
            <>
              <Copy className="w-3.5 h-3.5 text-[#D97736]" /> Copy summary
            </>
          )}
        </button>
      </section>

      {latestSession && (
        <section className="bg-[#161310] border border-[#26211C] rounded-2xl p-4">
          <button
            type="button"
            onClick={() => setShowAdvanced((value) => !value)}
            className="w-full flex items-center justify-between text-xs font-medium text-[#A69680]"
          >
            <span>Raw numbers</span>
            <span className="text-[11px] font-mono-tabular text-[#6E6254]">{showAdvanced ? 'hide' : 'show'}</span>
          </button>
          {showAdvanced && (
            <dl className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1 text-[11px] font-mono-tabular text-[#6E6254]">
              <dt>In bed</dt>
              <dd className="text-right text-[#A69680]">{formatDurationMinutes(latestSession.totalDurationMinutes)}</dd>
              <dt>Light</dt>
              <dd className="text-right text-[#A69680]">
                {latestSession.timeInLightMinutes + latestSession.timeInRemMinutes} min
              </dd>
              <dt>Quiet sleep</dt>
              <dd className="text-right text-[#A69680]">{latestSession.timeInDeepMinutes} min</dd>
              <dt>Awake</dt>
              <dd className="text-right text-[#A69680]">{latestSession.timeInAwakeMinutes} min</dd>
              <dt>Smart wake</dt>
              <dd className="text-right text-[#A69680]">{latestSession.smartWakeFired ? 'yes' : 'no'}</dd>
              <dt>Ended by</dt>
              <dd className="text-right text-[#A69680]">{latestSession.endReason}</dd>
              <dt>Breath confidence</dt>
              <dd className="text-right text-[#A69680]">
                {Math.round(latestSession.averageBreathConfidence * 100)}%
              </dd>
            </dl>
          )}
        </section>
      )}
    </div>
  );
};
