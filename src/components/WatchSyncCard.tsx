import React, { useState } from 'react';
import { Capacitor } from '@capacitor/core';
import { Watch } from 'lucide-react';
import { forgetWatch, syncWatch } from '../services/watchSync.ts';
import type { WatchSyncResult } from '../services/watchSync.ts';
import { getSessions, getWatchRecordings } from '../services/storageService.ts';
import { HeartCommentary } from './HeartCommentary.tsx';
import { isWatchNightActive, summariseRecording } from '../services/watchNight.ts';

const clock = (minute: number) => `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`;

/** Noise (IDO) watch: pairing and a manual sync, last night's watch recording, and the heart-rate commentary. */
export const WatchSyncCard: React.FC = () => {
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<WatchSyncResult | null>(null);

  if (!Capacitor.isNativePlatform()) return null; // Bluetooth needs the Android app

  const run = async () => {
    setBusy(true);
    try {
      setResult(await syncWatch(setStatus));
    } catch (e) {
      setStatus(`Failed: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBusy(false);
    }
  };

  const lastNight = getWatchRecordings().at(-1);
  const lastScored = getSessions().find((x) => x.watch); // newest first
  const night = lastNight && summariseRecording(lastNight);
  const time = (ms: number) => new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  const active = result?.steps?.buckets
    .map((b, i) => ({ ...b, from: i * result.steps!.minutesPerItem }))
    .filter((b) => b.steps > 0);
  const panel = 'rounded-xl bg-[#0D0B09] border border-[#26211C] p-3 text-[11px] font-mono-tabular text-[#A69680] space-y-1';

  return (
    <section aria-label="Watch" className="bg-[#161310] border border-[#26211C] rounded-2xl p-4 space-y-3">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <Watch className="w-4 h-4 text-[#D97736]" aria-hidden="true" />
          <h2 className="text-xs font-medium text-[#A69680]">Watch</h2>
        </div>
        <button type="button" onClick={forgetWatch} className="text-[11px] font-mono-tabular text-[#6E6254]">
          forget
        </button>
      </div>
      <p className="text-[11px] text-[#6E6254]">
        Force-stop NoiseFit before syncing or sleeping: only one app can talk to the watch at a time. During a sleep
        session Honeyrise records heart rate every 5 s and sets the watch back to automatic in the morning.
      </p>
      <button
        type="button"
        disabled={busy}
        onClick={run}
        className="w-full min-h-[44px] rounded-xl bg-[#D97736] text-[#0D0B09] text-sm font-medium disabled:opacity-50"
      >
        {busy ? 'Syncing…' : 'Sync now'}
      </button>
      {status && <p role="status" className="text-[11px] font-mono-tabular text-[#A69680]">{status}</p>}
      <div className={panel}>
        <div className="text-[#D97736]">Overnight · source: watch heart-rate sensor</div>
        {isWatchNightActive() ? (
          <div>Recording now. It started with your sleep session and stops when you dismiss the alarm.</div>
        ) : !lastNight ? (
          <div>No night recorded yet. Start a sleep session with NoiseFit force-stopped.</div>
        ) : night ? (
          <>
            <div>
              {new Date(lastNight.sessionStart).toLocaleDateString()} {time(lastNight.sessionStart)}–
              {lastNight.end ? time(lastNight.end) : 'unfinished'}
            </div>
            <div>{night.readings} readings · {night.minBpm}/{night.avgBpm}/{night.maxBpm} bpm (min/avg/max)</div>
            <div>{night.gapMinutes} min without readings · {night.drops} connection drops</div>
          </>
        ) : (
          <div>Last session got no heart rate from the watch ({lastNight.link.at(-1)?.[1] ?? 'never connected'}).</div>
        )}
        <div className="text-[#6E6254]">
          Stages start from the phone (microphone / motion); at the end of the night watch heart rate re-scores awake,
          deep and REM minutes. Minutes without watch readings stay phone-only.
        </div>
      </div>
      {lastScored && <HeartCommentary night={lastScored} />}
      {result && (
        <div className={panel}>
          {result.steps && <div>{result.steps.date}: {result.steps.totalSteps} steps</div>}
          {active?.map((b) => (
            <div key={b.from} className="flex justify-between">
              <span>{clock(b.from)}–{clock(b.from + result.steps!.minutesPerItem)}</span>
              <span>{b.steps} steps</span>
            </div>
          ))}
          <div>Heart rate today: {result.heartRate.length} stored readings</div>
        </div>
      )}
    </section>
  );
};
