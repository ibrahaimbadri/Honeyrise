import React, { useState } from 'react';
import { Headphones, Play, Sparkles, Speaker, Square } from 'lucide-react';
import { useSleepEngine } from '../context/SleepEngineContext.tsx';
import { BEAT_BAND_LIST, BEAT_CARRIER_HZ, beatSoundscapeId, beatTones, parseBeatId } from '../utils/beats.ts';
import type { BeatBand, BeatKind } from '../utils/beats.ts';

/**
 * Everything written here comes from papers read for this feature, not from
 * marketing. The honest summary is that entrainment is unproven and the sounds are
 * a gentle aid; the per-mode lines say how strong the evidence for that band is.
 */
const MODES: Record<BeatBand, { title: string; goodFor: string; evidence: string }> = {
  delta: {
    title: 'Delta · falling asleep',
    goodFor: 'A slow, steady pulse to drift off to.',
    evidence:
      'The weakest of the three. In the 2023 review, 3 studies tested delta beats and none found more delta brain activity. We did not find solid evidence that they improve sleep.',
  },
  theta: {
    title: 'Theta · winding down',
    goodFor: 'Easing off in the half hour before bed. The most studied band.',
    evidence:
      'Mixed: of 10 studies in the 2023 review, some saw more theta activity and others saw none. In a 2-week trial (43 people with mild sleep problems, 30 minutes before bed), theta beats with music did not improve sleep more than the music alone.',
  },
  alpha: {
    title: 'Alpha · calm, awake',
    goodFor: 'Relaxing while awake, such as during stress. Not a sleep sound.',
    evidence:
      'Brain-activity results are mixed. Small dental-anxiety trials using 10 Hz beats found less anxiety, but one found calm music worked just as well.',
  },
};

const KINDS: Array<{ id: BeatKind; label: string; sub: string; Icon: React.ComponentType<{ className?: string }> }> = [
  { id: 'binaural', label: 'Headphones', sub: 'binaural', Icon: Headphones },
  { id: 'monaural', label: 'Speaker', sub: 'monaural', Icon: Speaker },
];

export const BrainwaveBeats: React.FC = () => {
  const { activeSoundscape, toggleSoundscape } = useSleepEngine();
  const [kind, setKind] = useState<BeatKind>('binaural');

  const activeBeat = activeSoundscape ? parseBeatId(activeSoundscape) : null;

  const chooseKind = (next: BeatKind) => {
    setKind(next);
    // Playing now: carry on with the same band in the new style.
    if (activeBeat && activeBeat.kind !== next) toggleSoundscape(beatSoundscapeId(next, activeBeat.band));
  };

  return (
    <section aria-label="Brainwave beats" className="bg-[#161310] border border-[#26211C] rounded-2xl p-4 space-y-3">
      <div className="flex items-center gap-2">
        <Sparkles className="w-4 h-4 text-[#D97736]" aria-hidden="true" />
        <h2 className="text-xs font-medium text-[#A69680]">Brainwave beats</h2>
      </div>

      <div className="rounded-xl border border-[#26211C] bg-[#0D0B09] p-2.5 space-y-1.5 text-[11px] leading-snug text-[#6E6254]">
        <p>
          <span className="text-[#A69680]">An unproven aid.</span> A 2023 review of 14 EEG studies found 5
          consistent with the idea that beats entrain the brain, 8 contradicting it and 1 mixed. Pooled across 22
          studies, beats showed a medium average effect on memory, attention, anxiety and pain together
          (g = 0.45), though the studies differ a lot in design. Treat these as gentle sounds some people find
          relaxing, not as a treatment.
        </p>
        <p>
          Keep the volume low, and do not use them while driving. A seizure risk is considered theoretical, but if
          you have epilepsy, ask your doctor first.
        </p>
      </div>

      <div className="grid grid-cols-2 gap-1.5" role="radiogroup" aria-label="Beat style">
        {KINDS.map(({ id, label, sub, Icon }) => (
          <button
            key={id}
            type="button"
            role="radio"
            aria-checked={kind === id}
            onClick={() => chooseKind(id)}
            className={`min-h-[44px] rounded-xl border flex items-center justify-center gap-2 ${
              kind === id
                ? 'border-[#D97736] bg-[#D97736]/10 text-[#D97736]'
                : 'border-[#26211C] bg-[#0D0B09] text-[#6E6254]'
            }`}
          >
            <Icon className="w-4 h-4" />
            <span className="text-[11px] font-semibold">{label}</span>
            <span className="text-[9px] font-mono-tabular opacity-70">{sub}</span>
          </button>
        ))}
      </div>

      <p className="text-[11px] leading-snug text-[#6E6254]">
        {kind === 'binaural'
          ? 'One slightly different tone in each ear. The beat only exists in your brain, so you need stereo headphones.'
          : 'The two tones are mixed in the sound itself, so it works from a phone speaker or one earbud. In one 16-person EEG study monaural beats drove brain activity more strongly than binaural ones; speaker studies are few and small.'}
      </p>

      <div className="space-y-2">
        {BEAT_BAND_LIST.map((band) => {
          const id = beatSoundscapeId(kind, band);
          const playing = activeSoundscape === id;
          const { low, high, beat } = beatTones(band);
          const mode = MODES[band];
          return (
            <div
              key={band}
              className={`rounded-xl p-3 border ${playing ? 'bg-[#0D0B09] border-[#D97736]' : 'bg-[#0D0B09]/70 border-[#26211C]'}`}
            >
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="text-xs font-semibold text-[#A69680]">{mode.title}</div>
                  <div className="text-[10px] font-mono-tabular text-[#8C5A3C] mt-0.5">
                    {beat} Hz beat ·{' '}
                    {kind === 'binaural' ? `${low} Hz left / ${high} Hz right` : `${low} + ${high} Hz`}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => toggleSoundscape(id)}
                  aria-label={playing ? `Stop ${mode.title}` : `Play ${mode.title}`}
                  className={`min-h-[40px] px-3 rounded-xl text-[11px] font-semibold flex items-center gap-1.5 shrink-0 ${
                    playing ? 'bg-[#D97736] text-[#070605]' : 'bg-[#161310] border border-[#26211C] text-[#A69680]'
                  }`}
                >
                  {playing ? <Square className="w-3 h-3 fill-current" /> : <Play className="w-3 h-3 fill-current" />}
                  {playing ? 'Stop' : 'Play'}
                </button>
              </div>
              <p className="text-[11px] text-[#A69680] leading-snug mt-1.5">
                <span className="text-[#6E6254]">Good for: </span>
                {mode.goodFor}
              </p>
              <p className="text-[11px] text-[#6E6254] leading-snug mt-1">
                <span className="text-[#8C5A3C]">What the studies say: </span>
                {mode.evidence}
              </p>
            </div>
          );
        })}
      </div>

      <p className="text-[10px] leading-snug text-[#6E6254]">
        Tones are centred on {BEAT_CARRIER_HZ} Hz, inside the 100–900 Hz range the studies used. Try 15–30 minutes at
        low volume, and let the sleep timer fade it out. Sources: Ingendoh et al. 2023 (PLOS ONE); Garcia-Argibay
        et al. 2019 (Psychological Research); Bang et al. 2019; Orozco Perez et al. 2020 (eNeuro).
      </p>
    </section>
  );
};
