import React, { useState } from 'react';
import {
  AlarmClock,
  BatteryCharging,
  BellRing,
  CheckCircle2,
  ChevronRight,
  Clock,
  Coffee,
  CloudRain,
  Info,
  MapPin,
  Moon,
  ShieldAlert,
  Sliders,
  Square,
  Sun,
  XCircle,
} from 'lucide-react';
import { useSleepEngine } from '../context/SleepEngineContext.tsx';
import { AlarmList } from './AlarmList.tsx';
import { BedtimeCountdown } from './BedtimeCountdown.tsx';
import { PhasePlanCard } from './PhasePlanCard.tsx';
import { getCurrentCoordinates } from '../services/environment.ts';
import { useAlarmCountdown } from '../hooks/useAlarmCountdown.ts';
import { alarmService } from '../services/alarmService.ts';
import { stageLabel } from '../utils/sensorMath.ts';
import { formatClockDuration, formatDurationMinutes, formatMinutesTo12Hour, formatTimestampTo12Hour, parseTime24ToMinutes } from '../utils/sleepMath.ts';
import type { Weekday } from '../services/storageService.ts';

const WEEKDAY_LABELS = ['S', 'M', 'T', 'W', 'T', 'F', 'S'];
const WEEKDAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

interface ReliabilityRowProps {
  ok: boolean;
  title: string;
  detail: string;
  actionLabel?: string;
  onAction?: () => void;
}

const ReliabilityRow: React.FC<ReliabilityRowProps> = ({ ok, title, detail, actionLabel, onAction }) => (
  <div className="flex items-start gap-2.5 py-2 border-b border-[#26211C] last:border-b-0">
    {ok ? (
      <CheckCircle2 className="w-4 h-4 text-[#6B8E63] shrink-0 mt-0.5" aria-hidden="true" />
    ) : (
      <XCircle className="w-4 h-4 text-[#D97736] shrink-0 mt-0.5" aria-hidden="true" />
    )}
    <div className="min-w-0 flex-1">
      <p className="text-xs text-[#A69680]">{title}</p>
      <p className="text-[11px] text-[#6E6254] leading-snug">{detail}</p>
    </div>
    {!ok && actionLabel && onAction && (
      <button
        type="button"
        onClick={onAction}
        className="shrink-0 min-h-[32px] px-2 py-1 rounded-lg border border-[#D97736]/60 text-[11px] text-[#D97736]"
      >
        {actionLabel}
      </button>
    )}
  </div>
);

export const CyclePlannerView: React.FC = () => {
  const {
    settings,
    updateSettings,
    bedtimeOptions,
    wakeWindowFormatted,
    selectedCyclesCard,
    setSelectedCyclesCard,
    alarmStatus,
    alarmCapabilities,
    refreshAlarmCapabilities,
    armAlarm,
    disarmAlarm,
    runReliabilityTest,
    openSystemSettings,
    isSessionActive,
    sensorStatus,
    telemetry,
    currentStage,
    startSession,
    stopSession,
    simulateWake,
    setSensorMode,
    startNap,
    notify,
    wakeQuality,
  } = useSleepEngine();

  const [showAdvanced, setShowAdvanced] = useState(false);
  const alarmCountdownSec = useAlarmCountdown(30_000);

  const toggleWeekday = (day: Weekday) => {
    const current = new Set(settings.alarmWeekdays);
    if (current.has(day)) current.delete(day);
    else current.add(day);
    const next = Array.from(current).sort((a, b) => a - b) as Weekday[];
    updateSettings({ alarmWeekdays: next.length > 0 ? next : [day] });
  };

  // "Going to bed now": a one-off alarm at the end of a whole number of cycles from this moment.
  const sleepNow = async (label: string, minutes: number) => {
    await alarmService.armOneOff(minutes, `Sleep now · ${label}`);
    notify(`Alarm set for ${label}. Your regular alarm still rings if it comes first.`, 'success');
    await startSession();
  };

  // Cycle multiples, plus the sleep lengths this user has woken best from.
  const sleepNowChoices = [
    ...[4, 5, 6].map((cycles) => ({
      label: `${cycles} cycles`,
      minutes: Math.round(settings.sleepLatencyMinutes + cycles * settings.personalCycleMinutes),
      personal: false,
    })),
    ...wakeQuality.best.map((finding) => ({
      label: 'your best',
      minutes: Math.round(settings.sleepLatencyMinutes + finding.minutes),
      personal: true,
    })),
  ];

  const capabilities = alarmCapabilities;
  const volumeOk = capabilities.alarmVolumePercent > 20;
  const isAndroid = capabilities.platform === 'android';

  // Shown on the main screen only while something needs fixing; otherwise it lives under "More".
  const reliabilityOk =
    !isAndroid ||
    (capabilities.canScheduleExactAlarms &&
      capabilities.ignoringBatteryOptimizations &&
      capabilities.notificationsEnabled &&
      volumeOk);

  const reliabilitySection = (
      <section aria-label="Overnight reliability check" className="bg-[#161310] border border-[#26211C] rounded-2xl p-4">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <ShieldAlert className="w-4 h-4 text-[#6B8E63]" aria-hidden="true" />
            <h2 className="text-xs font-medium text-[#A69680]">
              {reliabilityOk ? 'Will it ring?' : 'Finish setup so the alarm can ring'}
            </h2>
          </div>
          <button
            type="button"
            onClick={() => void refreshAlarmCapabilities()}
            className="text-[11px] font-mono-tabular text-[#6B8E63]"
          >
            Re-check
          </button>
        </div>

        <div className="mt-2">
          <ReliabilityRow
            ok={isAndroid ? capabilities.canScheduleExactAlarms : true}
            title="Exact alarm permission"
            detail={
              isAndroid
                ? 'Android can delay alarms that are not exact. Grant "Alarms & reminders".'
                : 'Browser preview: scheduling accuracy depends on the tab staying open.'
            }
            actionLabel="Fix"
            onAction={() => void openSystemSettings('exact')}
          />
          <ReliabilityRow
            ok={isAndroid ? capabilities.ignoringBatteryOptimizations : true}
            title="Battery optimisation exemption"
            detail="Without this, aggressive OEM battery managers can kill the alarm overnight."
            actionLabel="Fix"
            onAction={() => void openSystemSettings('battery')}
          />
          <ReliabilityRow
            ok={capabilities.notificationsEnabled}
            title="Notifications allowed"
            detail="Required for the ongoing tracking notification and the wind-down reminder."
            actionLabel="Fix"
            onAction={() => void openSystemSettings('notifications')}
          />
          <ReliabilityRow
            ok={volumeOk}
            title={`Alarm volume ${capabilities.alarmVolumePercent}%`}
            detail="The wake alarm uses the ALARM stream, not media volume."
          />
          <ReliabilityRow
            ok={capabilities.dndAccessGranted}
            title="Do Not Disturb access"
            detail={
              capabilities.dndAccessGranted
                ? 'Alarms can bypass Do Not Disturb.'
                : 'Optional. Without it, a fully silent DND profile may mute the alarm.'
            }
            actionLabel="Open"
            onAction={() => void openSystemSettings('dnd')}
          />
        </div>

        <button
          type="button"
          onClick={() => void runReliabilityTest()}
          className="mt-3 w-full min-h-[44px] rounded-xl border border-[#D97736]/60 bg-[#D97736]/10 text-[#D97736] text-xs font-semibold flex items-center justify-center gap-2"
        >
          <BellRing className="w-4 h-4" aria-hidden="true" />
          Fire a test alarm in 10 seconds
        </button>
        <p className="mt-1.5 text-[11px] text-[#6E6254]">
          Lock the screen after tapping. If it does not ring with the screen off, fix the items above.
        </p>
      </section>
  );

  return (
    <div className="space-y-4 pb-6">
      {/* 0. One big number: time until bed */}
      <BedtimeCountdown />

      {/* 1. Alarm schedule */}
      <section aria-label="Alarm schedule" className="bg-[#161310] border border-[#26211C] rounded-2xl p-4">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <AlarmClock className="w-4 h-4 text-[#D97736]" aria-hidden="true" />
            <h2 className="text-xs font-medium text-[#A69680]">Alarm</h2>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={settings.alarmEnabled}
            onClick={() => (settings.alarmEnabled ? void disarmAlarm() : void armAlarm())}
            className={`min-h-[36px] px-3 rounded-lg text-[11px] font-mono-tabular font-medium ${
              settings.alarmEnabled
                ? 'bg-[#D97736] text-[#070605]'
                : 'bg-[#0D0B09] border border-[#26211C] text-[#6E6254]'
            }`}
          >
            {settings.alarmEnabled ? 'Armed' : 'Off'}
          </button>
        </div>

        <div className="mt-3 rounded-xl bg-[#0D0B09] border border-[#26211C] p-3">
          <div className="flex items-baseline justify-between">
            <label htmlFor="wake-time" className="sr-only">
              Wake time
            </label>
            <input
              id="wake-time"
              type="time"
              value={settings.wakeTime24}
              onChange={(event) => {
                if (event.target.value) updateSettings({ wakeTime24: event.target.value });
              }}
              className="bg-transparent font-mono-tabular text-4xl font-semibold text-[#A69680] max-w-[190px]"
            />
            <span className="text-[11px] font-mono-tabular text-[#6E6254]">
              {settings.alarmEnabled
                ? alarmCountdownSec !== null
                  ? `in ${formatClockDuration(alarmCountdownSec)}`
                  : 'next occurrence'
                : 'disabled'}
            </span>
          </div>
          <p className="mt-1 text-[11px] text-[#6E6254]">
            Wake window {wakeWindowFormatted.rangeLabel} · rings early if you stir inside it
          </p>
          {alarmStatus.phase === 'snoozed' && (
            <p className="mt-1 text-[11px] text-[#D97736]">Snoozed — {alarmStatus.snoozesUsed} used</p>
          )}

          {/* Only speak up when something is wrong. */}
          {isAndroid && alarmStatus.phase !== 'disarmed' && !alarmStatus.nativeScheduled && (
            <p className="mt-1.5 flex items-center gap-1.5 text-[11px] text-[#D97736]">
              <XCircle className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              Android has not accepted this alarm yet. Check the setup list below.
            </p>
          )}
        </div>

        <div className="mt-3">
          <span className="text-[11px] text-[#6E6254]">Repeat on</span>
          <div className="mt-1.5 grid grid-cols-7 gap-1" role="group" aria-label="Repeat days">
            {WEEKDAY_LABELS.map((label, index) => {
              const day = index as Weekday;
              const active = settings.alarmWeekdays.includes(day);
              return (
                <button
                  key={day}
                  type="button"
                  aria-pressed={active}
                  aria-label={WEEKDAY_NAMES[day]}
                  onClick={() => toggleWeekday(day)}
                  className={`min-h-[40px] rounded-lg text-[11px] font-mono-tabular font-semibold ${
                    active
                      ? 'bg-[#D97736]/20 border border-[#D97736] text-[#D97736]'
                      : 'bg-[#0D0B09] border border-[#26211C] text-[#6E6254]'
                  }`}
                >
                  {label}
                </button>
              );
            })}
          </div>
        </div>

        {alarmStatus.phase === 'armed' && (
          <button
            type="button"
            onClick={() => void (alarmStatus.skippedUntil ? alarmService.clearSkip() : alarmService.skipNext())}
            className="mt-3 w-full min-h-[36px] text-[11px] text-[#8C5A3C]"
          >
            {alarmStatus.skippedUntil ? 'Next alarm skipped · Undo' : 'Skip the next alarm'}
          </button>
        )}

        <button
          type="button"
          onClick={() => setShowAdvanced((value) => !value)}
          aria-expanded={showAdvanced}
          className="mt-3 w-full min-h-[40px] rounded-xl border border-[#26211C] bg-[#0D0B09] text-[11px] text-[#A69680] flex items-center justify-center gap-1.5"
        >
          <Sliders className="w-3.5 h-3.5 text-[#8C5A3C]" aria-hidden="true" />
          {showAdvanced ? 'Hide options' : 'Snooze, ramp and smart wake'}
        </button>

        {showAdvanced && (
          <div className="mt-3 space-y-3 border-t border-[#26211C] pt-3">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[11px] text-[#6E6254]">Smart wake window</span>
          <div className="flex gap-1 p-1 bg-[#0D0B09] border border-[#26211C] rounded-lg" role="group" aria-label="Smart wake window">
            {[20, 30].map((minutes) => (
              <button
                key={minutes}
                type="button"
                onClick={() => updateSettings({ smartWakeWindowMinutes: minutes as 20 | 30 })}
                className={`min-h-[34px] px-3 rounded-md text-[11px] font-medium ${
                  settings.smartWakeWindowMinutes === minutes
                    ? 'bg-[#D97736] text-[#070605] font-semibold'
                    : 'text-[#A69680]'
                }`}
              >
                {minutes} min
              </button>
            ))}
          </div>
        </div>
            <div>
              <div className="flex items-center justify-between text-[11px]">
                <label htmlFor="ramp-seconds" className="text-[#A69680]">
                  Volume ramp
                </label>
                <span className="font-mono-tabular text-[#D97736]">{settings.alarmRampSeconds}s</span>
              </div>
              <input
                id="ramp-seconds"
                type="range"
                min={30}
                max={180}
                step={15}
                value={settings.alarmRampSeconds}
                onChange={(event) => updateSettings({ alarmRampSeconds: Number(event.target.value) })}
                className="w-full circadian-slider"
              />
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label htmlFor="snooze-minutes" className="text-[11px] text-[#A69680]">
                  Snooze length
                </label>
                <div className="mt-1 flex items-center gap-1.5">
                  <button
                    type="button"
                    aria-label="Decrease snooze"
                    onClick={() => updateSettings({ snoozeMinutes: Math.max(1, settings.snoozeMinutes - 1) })}
                    className="min-h-[36px] min-w-[36px] rounded-lg bg-[#0D0B09] border border-[#26211C] text-[#A69680]"
                  >
                    −
                  </button>
                  <span className="flex-1 text-center font-mono-tabular text-xs">{settings.snoozeMinutes}m</span>
                  <button
                    type="button"
                    aria-label="Increase snooze"
                    onClick={() => updateSettings({ snoozeMinutes: Math.min(30, settings.snoozeMinutes + 1) })}
                    className="min-h-[36px] min-w-[36px] rounded-lg bg-[#0D0B09] border border-[#26211C] text-[#A69680]"
                  >
                    +
                  </button>
                </div>
              </div>
              <div>
                <label htmlFor="max-snoozes" className="text-[11px] text-[#A69680]">
                  Max snoozes
                </label>
                <div className="mt-1 flex items-center gap-1.5">
                  <button
                    type="button"
                    aria-label="Decrease max snoozes"
                    onClick={() => updateSettings({ maxSnoozes: Math.max(0, settings.maxSnoozes - 1) })}
                    className="min-h-[36px] min-w-[36px] rounded-lg bg-[#0D0B09] border border-[#26211C] text-[#A69680]"
                  >
                    −
                  </button>
                  <span className="flex-1 text-center font-mono-tabular text-xs">{settings.maxSnoozes}</span>
                  <button
                    type="button"
                    aria-label="Increase max snoozes"
                    onClick={() => updateSettings({ maxSnoozes: Math.min(10, settings.maxSnoozes + 1) })}
                    className="min-h-[36px] min-w-[36px] rounded-lg bg-[#0D0B09] border border-[#26211C] text-[#A69680]"
                  >
                    +
                  </button>
                </div>
              </div>
            </div>
            <label className="flex items-center justify-between gap-2 min-h-[40px]">
              <span className="text-[11px] text-[#A69680]">Vibrate with the alarm</span>
              <input
                type="checkbox"
                checked={settings.alarmVibrate}
                onChange={(event) => updateSettings({ alarmVibrate: event.target.checked })}
                className="w-5 h-5 accent-[#D97736]"
              />
            </label>
            <label className="flex items-center justify-between gap-2 min-h-[40px]">
              <span className="text-[11px] text-[#A69680]">24-hour clock</span>
              <input
                type="checkbox"
                checked={settings.use24Hour}
                onChange={(event) => updateSettings({ use24Hour: event.target.checked })}
                className="w-5 h-5 accent-[#D97736]"
              />
            </label>
          </div>
        )}
      </section>

      {!reliabilityOk && reliabilitySection}

      {/* 6. Night session + sensing */}
      <section aria-label="Night tracking" className="bg-[#161310] border border-[#26211C] rounded-2xl p-4 space-y-3">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Moon className="w-4 h-4 text-[#D97736]" aria-hidden="true" />
            <h2 className="text-xs font-medium text-[#A69680]">Tonight</h2>
          </div>
          <span
            className={`text-[11px] font-mono-tabular ${
              isSessionActive ? 'text-[#6B8E63]' : 'text-[#6E6254]'
            }`}
          >
            {isSessionActive ? `tracking · ${stageLabel(currentStage).toLowerCase()}` : 'not tracking'}
          </span>
        </div>

        {isSessionActive ? (
          <>
        <div className="grid grid-cols-3 gap-2 text-center">
          <div className="rounded-xl bg-[#0D0B09] border border-[#26211C] p-2.5">
            <span className="text-[10px] text-[#6E6254] block">Breathing</span>
            <span className="font-mono-tabular text-sm text-[#A69680]">
              {telemetry.bpm > 0 ? `${telemetry.bpm.toFixed(1)}` : '—'}
            </span>
            <span className="text-[9px] text-[#6E6254] block">
              {telemetry.bpm > 0 ? 'bpm' : telemetry.availability === 'no-signal' ? 'no signal' : telemetry.availability}
            </span>
          </div>
          <div className="rounded-xl bg-[#0D0B09] border border-[#26211C] p-2.5">
            <span className="text-[10px] text-[#6E6254] block">Movement</span>
            <span className="font-mono-tabular text-sm text-[#A69680]">
              {Math.round(telemetry.movementMagnitude * 100)}%
            </span>
            <span className="text-[9px] text-[#6E6254] block">{telemetry.isMoving ? 'moving' : 'still'}</span>
          </div>
          <div className="rounded-xl bg-[#0D0B09] border border-[#26211C] p-2.5">
            <span className="text-[10px] text-[#6E6254] block">Confidence</span>
            <span className="font-mono-tabular text-sm text-[#A69680]">
              {Math.round(telemetry.confidence * 100)}%
            </span>
            <span className="text-[9px] text-[#6E6254] block">breath fit</span>
          </div>
        </div>

        <p className="text-[11px] text-[#6E6254] leading-relaxed">{sensorStatus.detail}</p>

          </>
        ) : (
          <>
            <p className="text-[11px] text-[#6E6254] leading-relaxed">
              Put the phone on the nightstand or the mattress, plug it in, and start when you are ready to sleep.
            </p>
            <div>
              <span className="text-[11px] text-[#6E6254]">Going to bed now? Wake at the end of a cycle:</span>
              <div className="mt-1.5 grid grid-cols-3 gap-1.5">
                {sleepNowChoices.map(({ label, minutes, personal }) => (
                  <button
                    key={`${label}-${minutes}`}
                    type="button"
                    onClick={() => void sleepNow(label, minutes)}
                    className={`min-h-[50px] rounded-xl border bg-[#0D0B09] flex flex-col items-center justify-center ${
                      personal ? 'border-[#D97736]' : 'border-[#26211C]'
                    }`}
                  >
                    <span className="font-mono-tabular text-sm text-[#A69680]">
                      {formatTimestampTo12Hour(Date.now() + minutes * 60_000)}
                    </span>
                    <span className={`text-[9px] ${personal ? 'text-[#D97736]' : 'text-[#6E6254]'}`}>{label}</span>
                  </button>
                ))}
              </div>
            </div>
          </>
        )}

        <button
          type="button"
          onClick={() => (isSessionActive ? stopSession() : void startSession())}
          className={`w-full min-h-[50px] rounded-xl text-sm font-semibold flex items-center justify-center gap-2 ${
            isSessionActive
              ? 'bg-[#0D0B09] border border-[#6B8E63] text-[#6B8E63]'
              : 'bg-[#D97736] text-[#070605]'
          }`}
        >
          {isSessionActive ? <Square className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
          {isSessionActive ? 'End session' : 'Start night'}
        </button>
      </section>

      {/* 5. Bedtime options */}
      <section aria-label="Recommended bedtimes" className="space-y-2.5">
        <div className="flex items-center justify-between px-1">
          <h2 className="text-xs font-medium text-[#6E6254]">Be in bed by</h2>
        </div>

        {/* What this user's own mornings say */}
        <div className="rounded-2xl border border-[#26211C] bg-[#12100e] p-3.5">
          <p className="text-[10px] uppercase tracking-[0.18em] text-[#8C5A3C]">What suits you</p>
          {wakeQuality.best.length > 0 ? (
            <div className="mt-1.5 space-y-1.5">
              {wakeQuality.best.map((finding) => (
                <div key={finding.minutes} className="flex items-baseline justify-between gap-3">
                  <span className="text-xs text-[#A69680]">
                    You wake best after about{' '}
                    <span className="font-mono-tabular text-[#D97736]">{formatDurationMinutes(finding.minutes)}</span>
                  </span>
                  <span className="font-mono-tabular text-xs text-[#A69680] whitespace-nowrap">
                    bed by{' '}
                    {formatMinutesTo12Hour(
                      (((parseTime24ToMinutes(settings.wakeTime24) - finding.minutes - settings.sleepLatencyMinutes) % 1440) + 1440) % 1440
                    )}
                  </span>
                </div>
              ))}
              {wakeQuality.worst && (
                <p className="text-[11px] text-[#6E6254]">
                  Around {formatDurationMinutes(wakeQuality.worst.minutes)} you are usually groggier.
                </p>
              )}
            </div>
          ) : null}
          <p className="mt-1.5 text-[11px] text-[#6E6254] leading-snug">{wakeQuality.message}</p>
        </div>

        {bedtimeOptions.map((option) => {
          const isSelected = selectedCyclesCard === option.cycles;
          return (
            <button
              key={option.cycles}
              type="button"
              onClick={() => setSelectedCyclesCard(option.cycles)}
              aria-pressed={isSelected}
              className={`w-full text-left rounded-2xl p-3.5 border transition-colors ${
                isSelected ? 'bg-[#161310] border-[#D97736]' : 'bg-[#161310]/80 border-[#26211C]'
              }`}
            >
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5 text-xs whitespace-nowrap">
                    <span
                      className={`font-semibold ${
                        option.cycles === 5
                          ? 'text-[#D97736]'
                          : option.cycles === 6
                          ? 'text-[#6B8E63]'
                          : 'text-[#8C5A3C]'
                      }`}
                    >
                      {option.cycles} cycles · {option.label}
                    </span>
                    <span className="text-[#6E6254]">·</span>
                    <span className="font-mono-tabular text-[#A69680]">{option.durationFormatted}</span>
                  </div>
                  <p className="text-[11px] text-[#6E6254] mt-1 leading-snug">{option.description}</p>
                </div>
                <div className="text-right shrink-0">
                  <div className="text-xl font-bold font-mono-tabular text-[#A69680] whitespace-nowrap">
                    {option.bedtime12}
                  </div>
                  <div className="text-[10px] font-mono-tabular text-[#6E6254] whitespace-nowrap">
                    wind-down {option.windDown12}
                  </div>
                </div>
              </div>
            </button>
          );
        })}
      </section>

      {/* Everything that is set once and then left alone */}
      <details className="group rounded-2xl border border-[#26211C] bg-[#12100e]">
        <summary className="list-none [&::-webkit-details-marker]:hidden cursor-pointer min-h-[52px] px-4 flex items-center justify-between">
          <span className="text-xs font-medium text-[#A69680]">More</span>
          <span className="flex items-center gap-1 text-[10px] text-[#6E6254]">
            naps, extra alarms, reminders, tracking
            <ChevronRight className="w-4 h-4 transition-transform group-open:rotate-90" aria-hidden="true" />
          </span>
        </summary>
        <div className="space-y-4 px-3 pb-3">
      {/* 7. Nap */}
      <section aria-label="Nap timer" className="bg-[#161310] border border-[#26211C] rounded-2xl p-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Coffee className="w-4 h-4 text-[#8C5A3C]" aria-hidden="true" />
            <h2 className="text-xs font-medium text-[#A69680]">Nap</h2>
          </div>
          <span className="text-[10px] font-mono-tabular text-[#6E6254]">one-off alarm</span>
        </div>
        <div className="mt-2 grid grid-cols-2 gap-2">
          <button
            type="button"
            onClick={() => void startNap(20)}
            className="min-h-[44px] rounded-xl bg-[#0D0B09] border border-[#26211C] text-[11px] text-[#A69680] flex items-center justify-center gap-1.5"
          >
            <Clock className="w-3.5 h-3.5 text-[#6B8E63]" /> Power nap · 20m
          </button>
          <button
            type="button"
            onClick={() => void startNap(90)}
            className="min-h-[44px] rounded-xl bg-[#0D0B09] border border-[#26211C] text-[11px] text-[#A69680] flex items-center justify-center gap-1.5"
          >
            <BatteryCharging className="w-3.5 h-3.5 text-[#D97736]" /> Full cycle · 90m
          </button>
        </div>
      </section>

      {/* 3b. Additional alarms */}
      <AlarmList />

      {/* 3c. Body-clock prompts */}
      <section aria-label="Body clock reminders" className="bg-[#161310] border border-[#26211C] rounded-2xl p-4 space-y-3">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Sun className="w-4 h-4 text-[#D97736]" aria-hidden="true" />
            <h2 className="text-xs font-medium text-[#A69680]">Body-clock prompts</h2>
          </div>
          <span className="text-[10px] font-mono-tabular text-[#6E6254]">notifications</span>
        </div>

        <button
          type="button"
          role="switch"
          aria-checked={settings.windDownReminderEnabled}
          onClick={() => updateSettings({ windDownReminderEnabled: !settings.windDownReminderEnabled })}
          className="w-full min-h-[42px] rounded-xl border border-[#26211C] bg-[#0D0B09] px-3 flex items-center justify-between gap-2"
        >
          <span className="flex items-center gap-2 min-w-0">
            <Moon className="w-3.5 h-3.5 text-[#8C5A3C] shrink-0" />
            <span className="text-[11px] text-[#A69680] text-left">Wind-down alert, 45 min before bed</span>
          </span>
          <span
            className={`text-[10px] font-mono-tabular px-2 py-0.5 rounded shrink-0 ${
              settings.windDownReminderEnabled ? 'bg-[#6B8E63]/20 text-[#6B8E63]' : 'text-[#6E6254]'
            }`}
          >
            {settings.windDownReminderEnabled ? 'on' : 'off'}
          </span>
        </button>

        <button
          type="button"
          role="switch"
          aria-checked={settings.morningLightPromptEnabled}
          onClick={() => updateSettings({ morningLightPromptEnabled: !settings.morningLightPromptEnabled })}
          className="w-full min-h-[42px] rounded-xl border border-[#26211C] bg-[#0D0B09] px-3 flex items-center justify-between gap-2"
        >
          <span className="flex items-center gap-2 min-w-0">
            <Sun className="w-3.5 h-3.5 text-[#D97736] shrink-0" />
            <span className="text-[11px] text-[#A69680] text-left">Morning light prompt, 2 min after waking</span>
          </span>
          <span
            className={`text-[10px] font-mono-tabular px-2 py-0.5 rounded shrink-0 ${
              settings.morningLightPromptEnabled ? 'bg-[#6B8E63]/20 text-[#6B8E63]' : 'text-[#6E6254]'
            }`}
          >
            {settings.morningLightPromptEnabled ? 'on' : 'off'}
          </span>
        </button>

        <button
          type="button"
          role="switch"
          aria-checked={settings.sunriseAfterWake}
          onClick={() => updateSettings({ sunriseAfterWake: !settings.sunriseAfterWake })}
          className="w-full min-h-[42px] rounded-xl border border-[#26211C] bg-[#0D0B09] px-3 flex items-center justify-between gap-2"
        >
          <span className="flex items-center gap-2 min-w-0">
            <Sun className="w-3.5 h-3.5 text-[#8C5A3C] shrink-0" />
            <span className="text-[11px] text-[#A69680] text-left">Show the real sky after the alarm</span>
          </span>
          <span
            className={`text-[10px] font-mono-tabular px-2 py-0.5 rounded shrink-0 ${
              settings.sunriseAfterWake ? 'bg-[#6B8E63]/20 text-[#6B8E63]' : 'text-[#6E6254]'
            }`}
          >
            {settings.sunriseAfterWake ? 'on' : 'off'}
          </span>
        </button>

        <button
          type="button"
          role="switch"
          aria-checked={settings.weatherEnabled}
          onClick={() => updateSettings({ weatherEnabled: !settings.weatherEnabled })}
          className="w-full min-h-[42px] rounded-xl border border-[#26211C] bg-[#0D0B09] px-3 flex items-center justify-between gap-2"
        >
          <span className="flex items-center gap-2 min-w-0">
            <CloudRain className="w-3.5 h-3.5 text-[#8C5A3C] shrink-0" />
            <span className="text-[11px] text-[#A69680] text-left">Live weather in the sky view</span>
          </span>
          <span
            className={`text-[10px] font-mono-tabular px-2 py-0.5 rounded shrink-0 ${
              settings.weatherEnabled ? 'bg-[#6B8E63]/20 text-[#6B8E63]' : 'text-[#6E6254]'
            }`}
          >
            {settings.weatherEnabled ? 'on' : 'off'}
          </span>
        </button>

        <div className="rounded-xl border border-[#26211C] bg-[#0D0B09] p-2.5 space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] text-[#A69680] flex items-center gap-1.5">
              <MapPin className="w-3 h-3 text-[#8C5A3C]" /> Sky location
            </span>
            <span className="text-[10px] font-mono-tabular text-[#6E6254] truncate max-w-[150px]">
              {settings.latitude !== null && settings.longitude !== null
                ? `${settings.latitude.toFixed(2)}, ${settings.longitude.toFixed(2)}`
                : 'automatic'}
            </span>
          </div>

          <div className="flex gap-1.5">
            <button
              type="button"
              onClick={async () => {
                try {
                  const point = await getCurrentCoordinates();
                  updateSettings({ latitude: point.latitude, longitude: point.longitude });
                  notify('Sky location saved from GPS. It is used offline and cached.', 'success');
                } catch {
                  notify(
                    'GPS is unavailable here. The sky uses a timezone estimate instead.',
                    'warning'
                  );
                }
              }}
              className="flex-1 min-h-[32px] rounded-lg border border-[#26211C] bg-[#161310] text-[10px] text-[#A69680]"
            >
              Use my location
            </button>
            {(settings.latitude !== null || settings.longitude !== null) && (
              <button
                type="button"
                onClick={() => {
                  updateSettings({ latitude: null, longitude: null });
                  notify('Location cleared — using the timezone estimate.', 'info');
                }}
                className="min-h-[32px] px-2.5 rounded-lg border border-[#26211C] bg-[#161310] text-[10px] text-[#6E6254]"
              >
                Clear
              </button>
            )}
          </div>

          <p className="text-[9px] text-[#6E6254] leading-snug">
            Location is captured once and cached locally; the app never tracks you. If weather is on,
            coordinates rounded to ~1 km are sent to Open-Meteo (open-meteo.com) and the reply is cached for
            15 minutes. Turn it off and the sky still follows the real sun, just without cloud or rain.
          </p>
        </div>

        <p className="text-[10px] text-[#6E6254] leading-relaxed">
          A consistent wake time is the strongest lever you have over your body clock; morning daylight is the
          second. These are prompts, not treatment. If your sleep schedule is persistently out of step with
          your life — or you suspect insomnia or a circadian rhythm disorder — that is worth a clinician&apos;s
          time.
        </p>
      </section>

      {/* 3d. Gradual phase advance */}
      <PhasePlanCard />

      {/* 4. Biometrics */}
      <section aria-label="Personal cycle parameters" className="bg-[#161310] border border-[#26211C] rounded-2xl p-4">
        <div className="flex items-center justify-between gap-2 mb-2">
          <h2 className="text-xs font-medium text-[#A69680]">Your cycle</h2>
          <span className="text-[11px] font-mono-tabular text-[#6E6254]">
            {settings.personalCycleMinutes.toFixed(1)}m · latency {settings.sleepLatencyMinutes.toFixed(1)}m
          </span>
        </div>

        <div className="rounded-xl bg-[#0D0B09] border border-[#26211C] p-2.5 text-[11px] leading-relaxed text-[#6E6254]">
          Cycle length starts at 90 minutes. A phone alone cannot measure it, so it only learns from
          nights your watch recorded heart rate; you can always set it yourself. Time to fall asleep is
          learned from every night. Both only shape the suggested bedtimes.
        </div>

        <div className="mt-3">
          <div className="flex items-center justify-between text-[11px] mb-1">
            <label htmlFor="cycle-slider">Cycle length (manual override)</label>
            <span className="font-mono-tabular font-semibold text-[#D97736]">
              {settings.personalCycleMinutes.toFixed(1)}m
            </span>
          </div>
          <input
            id="cycle-slider"
            type="range"
            min={60}
            max={130}
            step={0.5}
            value={settings.personalCycleMinutes}
            onChange={(event) => updateSettings({ personalCycleMinutes: Number(event.target.value) })}
            className="w-full circadian-slider"
          />
          <div className="flex justify-between text-[10px] font-mono-tabular text-[#6E6254] mt-1">
            <span>60m short</span>
            <span>90m typical</span>
            <span>130m long</span>
          </div>
        </div>

        <div className="mt-3 pt-2 border-t border-[#26211C] flex items-center justify-between gap-2">
          <div>
            <span className="text-[11px] text-[#A69680] block">Fall-asleep latency</span>
            <span className="text-[10px] text-[#6E6254]">Measured from your first sleep epoch</span>
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              aria-label="Decrease sleep latency"
              onClick={() => updateSettings({ sleepLatencyMinutes: Math.max(0, settings.sleepLatencyMinutes - 1) })}
              className="min-h-[36px] min-w-[36px] rounded-lg bg-[#0D0B09] border border-[#26211C] text-xs text-[#A69680]"
            >
              −
            </button>
            <span className="w-12 text-center text-xs font-mono-tabular font-semibold text-[#A69680]">
              {settings.sleepLatencyMinutes.toFixed(0)}m
            </span>
            <button
              type="button"
              aria-label="Increase sleep latency"
              onClick={() => updateSettings({ sleepLatencyMinutes: Math.min(90, settings.sleepLatencyMinutes + 1) })}
              className="min-h-[36px] min-w-[36px] rounded-lg bg-[#0D0B09] border border-[#26211C] text-xs text-[#A69680]"
            >
              +
            </button>
          </div>
        </div>
      </section>

      {/* Tracking settings */}
      <section aria-label="Tracking settings" className="bg-[#161310] border border-[#26211C] rounded-2xl p-4 space-y-3">
        <h2 className="text-xs font-medium text-[#A69680]">Tracking</h2>
        <div>
          <span className="text-[11px] text-[#6E6254]">Sensing mode</span>
          <div className="mt-1 grid grid-cols-3 gap-1.5" role="radiogroup" aria-label="Sensing mode">
            {[
              { id: 'acoustic', label: 'Mic' },
              { id: 'mattress-actigraphy', label: 'Bed motion' },
              { id: 'combined', label: 'Both' },
            ].map((mode) => (
              <button
                key={mode.id}
                type="button"
                role="radio"
                aria-checked={settings.sensorMode === mode.id}
                onClick={() => setSensorMode(mode.id as typeof settings.sensorMode)}
                className={`min-h-[38px] rounded-lg border text-[11px] ${
                  settings.sensorMode === mode.id
                    ? 'border-[#D97736] bg-[#D97736]/10 text-[#D97736]'
                    : 'border-[#26211C] bg-[#0D0B09] text-[#6E6254]'
                }`}
              >
                {mode.label}
              </button>
            ))}
          </div>
        </div>

        <div>
          <span className="text-[11px] text-[#6E6254]">Movement sensitivity</span>
          <div className="mt-1 grid grid-cols-3 gap-1.5" role="radiogroup" aria-label="Movement sensitivity">
            {(['low', 'normal', 'high'] as const).map((level) => (
              <button
                key={level}
                type="button"
                role="radio"
                aria-checked={settings.motionSensitivity === level}
                onClick={() => updateSettings({ motionSensitivity: level })}
                className={`min-h-[38px] rounded-lg border text-[11px] capitalize ${
                  settings.motionSensitivity === level
                    ? 'border-[#D97736] bg-[#D97736]/10 text-[#D97736]'
                    : 'border-[#26211C] bg-[#0D0B09] text-[#6E6254]'
                }`}
              >
                {level}
              </button>
            ))}
          </div>
          <p className="mt-1 text-[10px] text-[#6E6254] leading-snug">
            Raise it if a whole night reads as still; lower it if it reads as awake.
          </p>
        </div>

        <button
          type="button"
          role="switch"
          aria-checked={settings.sonarEnabled}
          onClick={() => updateSettings({ sonarEnabled: !settings.sonarEnabled })}
          className="w-full min-h-[42px] rounded-xl border border-[#26211C] bg-[#0D0B09] px-3 flex items-center justify-between gap-2"
        >
          <span className="text-[11px] text-[#A69680] text-left">Sonar breathing</span>
          <span
            className={`text-[10px] font-mono-tabular px-2 py-0.5 rounded shrink-0 ${
              settings.sonarEnabled ? 'bg-[#6B8E63]/20 text-[#6B8E63]' : 'text-[#6E6254]'
            }`}
          >
            {settings.sonarEnabled ? 'on' : 'off'}
          </span>
        </button>
        <p className="text-[10px] text-[#6E6254] leading-snug">
          Experimental. Plays one tone at a time between 19 and 21 kHz that most adults cannot hear and reads
          breathing from its echo. It tries each for two seconds and keeps the clearest. Needs the
          microphone and media volume around half; some children and pets may hear it. Leave it off when
          using headphones. Applies from the next night you start.
        </p>

        <button
          type="button"
          onClick={simulateWake}
          className="w-full min-h-[40px] rounded-xl border border-[#26211C] bg-[#0D0B09] text-[11px] text-[#A69680] flex items-center justify-center gap-2"
        >
          <Sun className="w-3.5 h-3.5 text-[#D97736]" />
          Preview the wake screen
        </button>

        <div className="flex items-center justify-between gap-2 pt-1">
          <span className="text-[10px] text-[#6E6254] flex items-center gap-1">
            <Info className="w-3 h-3" /> Demo mode produces synthetic values
          </span>
          <button
            type="button"
            role="switch"
            aria-checked={settings.demoMode}
            onClick={() => {
              updateSettings({ demoMode: !settings.demoMode });
              notify(
                settings.demoMode ? 'Demo mode off — using real sensors.' : 'Demo mode on — values are synthetic.',
                'info'
              );
            }}
            className={`min-h-[30px] px-2.5 rounded-lg text-[10px] font-mono-tabular ${
              settings.demoMode ? 'bg-[#D97736] text-[#070605]' : 'bg-[#0D0B09] border border-[#26211C] text-[#6E6254]'
            }`}
          >
            {settings.demoMode ? 'Demo on' : 'Demo off'}
          </button>
        </div>
      </section>

          {reliabilityOk && reliabilitySection}
        </div>
      </details>
    </div>
  );
};
