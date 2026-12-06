/**
 * Brainwave-beat sounds: which tones to play for each mode.
 *
 * What the research supports is deliberately modest (see BrainwaveBeats.tsx for
 * the wording shown to the user): a 2023 systematic review of 14 EEG studies
 * found 5 consistent with brainwave entrainment, 8 contradictory and 1 mixed.
 * So these are gentle, well-formed sounds, not a treatment.
 */

/**
 * Middle of the 100-900 Hz range the published studies used (four of fourteen used
 * 400 Hz). Low enough to be soft for sleep, high enough for small earbuds to
 * reproduce; the old 108 Hz carrier was below what many of them play well.
 */
export const BEAT_CARRIER_HZ = 250;

/** Beat rate for each mode, near the middle of its EEG band. Beta and gamma are left out. */
export const BEAT_BANDS = { delta: 2, theta: 6, alpha: 10 } as const;

export type BeatBand = keyof typeof BEAT_BANDS;
export type BeatKind = 'binaural' | 'monaural';
export type BeatSoundscapeId = `${BeatKind}-${BeatBand}`;

export const BEAT_BAND_LIST = Object.keys(BEAT_BANDS) as BeatBand[];

/** The two tones for a band, centred on the carrier so the average pitch is the same in every mode. */
export function beatTones(band: BeatBand): { low: number; high: number; beat: number } {
  const beat = BEAT_BANDS[band];
  return { low: BEAT_CARRIER_HZ - beat / 2, high: BEAT_CARRIER_HZ + beat / 2, beat };
}

export function beatSoundscapeId(kind: BeatKind, band: BeatBand): BeatSoundscapeId {
  return `${kind}-${band}`;
}

export function parseBeatId(id: string): { kind: BeatKind; band: BeatBand } | null {
  const [kind, band] = id.split('-');
  if ((kind !== 'binaural' && kind !== 'monaural') || !(band in BEAT_BANDS)) return null;
  return { kind, band: band as BeatBand };
}
