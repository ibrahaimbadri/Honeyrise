import { useEffect, useState } from 'react';
import { useSleepEngine } from '../context/SleepEngineContext.tsx';

/**
 * Seconds until the next ring, owned by the component that displays it.
 *
 * The old version kept a 1-second "now" value in the app-wide context, which
 * re-rendered every screen on every tick. A local timer keeps that cost inside
 * the one small component showing the number.
 */
export function useAlarmCountdown(intervalMs = 30_000): number | null {
  const { getSecondsUntilRing, alarmStatus } = useSleepEngine();
  const [seconds, setSeconds] = useState<number | null>(() => getSecondsUntilRing());

  useEffect(() => {
    const update = () => setSeconds(getSecondsUntilRing());
    update();
    const timer = window.setInterval(update, intervalMs);
    return () => window.clearInterval(timer);
    // deadlineAt: refresh at once when the alarm moves (skip, snooze, new time).
  }, [getSecondsUntilRing, intervalMs, alarmStatus.deadlineAt]);

  return seconds;
}
