import React, { useState } from 'react';
import { heartCommentary, SOURCES } from '../services/heartCommentary.ts';
import type { SourceId } from '../services/heartCommentary.ts';
import { getSessions } from '../services/storageService.ts';
import type { SleepSessionSummary } from '../utils/sensorMath.ts';

const TONE = { good: 'text-[#6B8E63]', neutral: 'text-[#A69680]', watch: 'text-[#D97736]' } as const;

/** Short notes on the night's heart rate, compared with earlier nights, with the research behind each. */
export const HeartCommentary: React.FC<{ night: SleepSessionSummary }> = ({ night }) => {
  const [showSources, setShowSources] = useState(false);
  if (!night.watch) return null;
  const history = getSessions()
    .filter((s) => s.id !== night.id && s.startTime < night.startTime && s.watch)
    .slice(0, 14)
    .map((s) => s.watch!);
  const notes = heartCommentary(night.watch, history);
  if (!notes.length) return null;
  const cited = [...new Set(notes.flatMap((n) => n.sources))] as SourceId[];

  return (
    <div className="rounded-xl border border-[#26211C] bg-[#0D0B09] p-3 space-y-1.5">
      <p className="text-[10px] uppercase tracking-[0.14em] text-[#8C5A3C]">Your heart overnight</p>
      {notes.map((n) => (
        <p key={n.text} className={`text-[11px] leading-snug ${TONE[n.tone]}`}>{n.text}</p>
      ))}
      {cited.length > 0 && (
        <button type="button" onClick={() => setShowSources((v) => !v)} className="text-[10px] font-mono-tabular text-[#6E6254] underline">
          {showSources ? 'hide sources' : 'sources'}
        </button>
      )}
      {showSources && (
        <ul className="space-y-1">
          {cited.map((id) => (
            <li key={id} className="text-[10px] leading-snug">
              <a href={SOURCES[id].url} target="_blank" rel="noreferrer" className="text-[#A69680] underline">
                {SOURCES[id].label}
              </a>
            </li>
          ))}
        </ul>
      )}
      <p className="text-[10px] text-[#6E6254] leading-snug">Observations from a wrist sensor, not a diagnosis.</p>
    </div>
  );
};
