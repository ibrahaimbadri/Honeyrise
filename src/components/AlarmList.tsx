import React from 'react';
import { AlarmClock, Plus, Trash2 } from 'lucide-react';
import { useSleepEngine } from '../context/SleepEngineContext.tsx';
import type { Weekday } from '../services/storageService.ts';

const DAY_LABELS = ['S', 'M', 'T', 'W', 'T', 'F', 'S'];
const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

function describeDays(days: Weekday[]): string {
  if (days.length === 0 || days.length === 7) return 'Every day';
  if (days.length === 5 && [1, 2, 3, 4, 5].every((day) => days.includes(day as Weekday))) {
    return 'Weekdays';
  }
  if (days.length === 2 && days.includes(0) && days.includes(6)) return 'Weekends';
  return days.map((day) => DAY_NAMES[day].slice(0, 3)).join(' ');
}

/**
 * Extra alarms beyond the primary wake time.
 *
 * The primary alarm stays in the wake-time card because the cycle planner and
 * smart-wake window are anchored to it. These are plain schedules (weekend wake,
 * backup, a second shift) and are scheduled with the same native backstop: the
 * OS always holds the earliest upcoming alarm from this whole list.
 */
export const AlarmList: React.FC = () => {
  const { alarms, addAlarm, updateAlarm, deleteAlarm, alarmStatus } = useSleepEngine();
  const extras = alarms.filter((alarm) => !alarm.isPrimary);

  const toggleDay = (id: string, days: Weekday[], day: Weekday) => {
    // An empty list means "every day", so start from all seven. Tapping a lit
    // day used to leave only that day on, the opposite of what was asked.
    const current = days.length === 0 ? ([0, 1, 2, 3, 4, 5, 6] as Weekday[]) : days;
    const next = current.includes(day) ? current.filter((entry) => entry !== day) : [...current, day];
    if (next.length === 0) return; // keep at least one day, like the primary alarm
    updateAlarm(id, {
      weekdays: next.length === 7 ? [] : ([...next].sort((a, b) => a - b) as Weekday[]),
    });
  };

  return (
    <section aria-label="Other alarms" className="bg-[#161310] border border-[#26211C] rounded-2xl p-4 space-y-3">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <AlarmClock className="w-4 h-4 text-[#8C5A3C]" aria-hidden="true" />
          <h2 className="text-xs font-medium text-[#A69680]">Other alarms</h2>
        </div>
        <button
          type="button"
          onClick={addAlarm}
          className="min-h-[32px] px-2.5 rounded-lg border border-[#26211C] bg-[#0D0B09] text-[11px] text-[#A69680] flex items-center gap-1"
        >
          <Plus className="w-3 h-3 text-[#6B8E63]" /> Add
        </button>
      </div>

      {alarmStatus.armedAlarmLabel && alarmStatus.phase !== 'ringing' && alarmStatus.phase !== 'disarmed' && (
        <p className="text-[10px] font-mono-tabular text-[#6E6254]">
          Next: {alarmStatus.armedAlarmLabel} · {alarmStatus.scheduledCount} alarm
          {alarmStatus.scheduledCount === 1 ? '' : 's'} scheduled
        </p>
      )}

      {extras.length === 0 ? (
        <p className="text-[11px] text-[#6E6254] leading-relaxed">
          Add a second schedule — a weekend wake time, a backup ten minutes later, or a different shift.
          The primary wake time above still drives the cycle planner and the smart-wake window.
        </p>
      ) : (
        <div className="space-y-2">
          {extras.map((alarm) => (
            <div key={alarm.id} className="rounded-xl border border-[#26211C] bg-[#0D0B09] p-2.5 space-y-2">
              <div className="flex items-center gap-2">
                <label className="sr-only" htmlFor={`alarm-time-${alarm.id}`}>
                  Alarm time
                </label>
                <input
                  id={`alarm-time-${alarm.id}`}
                  type="time"
                  value={alarm.time24}
                  onChange={(event) => {
                    if (event.target.value) updateAlarm(alarm.id, { time24: event.target.value });
                  }}
                  className="bg-transparent text-base font-semibold font-mono-tabular text-[#A69680] w-[86px]"
                />

                <label className="sr-only" htmlFor={`alarm-label-${alarm.id}`}>
                  Alarm name
                </label>
                <input
                  id={`alarm-label-${alarm.id}`}
                  type="text"
                  value={alarm.label}
                  maxLength={30}
                  onChange={(event) => updateAlarm(alarm.id, { label: event.target.value })}
                  className="flex-1 min-w-0 bg-[#161310] border border-[#26211C] rounded-lg px-2 py-1.5 text-[11px] text-[#A69680]"
                />

                <button
                  type="button"
                  role="switch"
                  aria-checked={alarm.enabled}
                  aria-label={`${alarm.label} enabled`}
                  onClick={() => updateAlarm(alarm.id, { enabled: !alarm.enabled })}
                  className={`min-h-[32px] px-2 rounded-lg text-[10px] font-mono-tabular shrink-0 ${
                    alarm.enabled
                      ? 'bg-[#D97736] text-[#070605]'
                      : 'bg-[#161310] border border-[#26211C] text-[#6E6254]'
                  }`}
                >
                  {alarm.enabled ? 'On' : 'Off'}
                </button>

                <button
                  type="button"
                  onClick={() => deleteAlarm(alarm.id)}
                  aria-label={`Delete ${alarm.label}`}
                  className="p-1.5 text-[#6E6254] hover:text-[#B4543C] shrink-0"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>

              <div className="flex items-center gap-1">
                <div className="grid grid-cols-7 gap-1 flex-1" role="group" aria-label={`${alarm.label} repeat days`}>
                  {DAY_LABELS.map((label, index) => {
                    const day = index as Weekday;
                    const active = alarm.weekdays.length === 0 || alarm.weekdays.includes(day);
                    return (
                      <button
                        key={day}
                        type="button"
                        aria-pressed={active}
                        aria-label={DAY_NAMES[day]}
                        onClick={() => toggleDay(alarm.id, alarm.weekdays, day)}
                        className={`min-h-[30px] rounded-md text-[10px] font-mono-tabular font-semibold ${
                          active
                            ? 'bg-[#8C5A3C]/25 border border-[#8C5A3C] text-[#A69680]'
                            : 'bg-[#161310] border border-[#26211C] text-[#6E6254]'
                        }`}
                      >
                        {label}
                      </button>
                    );
                  })}
                </div>
                <span className="text-[9px] font-mono-tabular text-[#6E6254] w-[52px] text-right shrink-0">
                  {describeDays(alarm.weekdays)}
                </span>
              </div>
            </div>
          ))}
        </div>
      )}

      <p className="text-[10px] text-[#6E6254] leading-snug">
        Extra alarms ring at their own time; only the primary alarm can fire early inside the smart-wake
        window. Android always holds the earliest upcoming alarm from this list as the OS-level backstop.
      </p>
    </section>
  );
};
