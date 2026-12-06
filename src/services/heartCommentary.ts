/**
 * A few plain-language notes on last night's heart rate, each tied to the research behind it.
 * Observations and possible reasons, never a diagnosis: wrist heart rate plus a phone is not a sleep lab.
 */
import type { WatchNightSummary } from '../utils/sensorMath.ts';

export const SOURCES = {
  trinder2001: { label: 'Trinder et al. 2001, J Sleep Res: autonomic activity across sleep stages', url: 'https://pubmed.ncbi.nlm.nih.gov/11903855/' },
  boudreau2013: { label: 'Boudreau et al. 2013, Sleep: heart rate by sleep stage and circadian time', url: 'https://pmc.ncbi.nlm.nih.gov/articles/PMC3825442' },
  chouchou2014: { label: 'Chouchou & Desseilles 2014: heart rate variability and the sleeping brain', url: 'https://pmc.ncbi.nlm.nih.gov/articles/PMC4263095/' },
  benDov2007: { label: 'Ben-Dov et al. 2007, Arch Intern Med: blunted heart-rate dip during sleep and mortality', url: 'https://pubmed.ncbi.nlm.nih.gov/17954807/' },
  pietila2018: { label: 'Pietilä et al. 2018, JMIR Ment Health: alcohol and heart rate in the first hours of sleep', url: 'https://pmc.ncbi.nlm.nih.gov/articles/PMC5878366' },
  leota2025: { label: 'Leota et al. 2025, Nat Commun: evening exercise and nocturnal heart rate', url: 'https://ideas.repec.org/a/nat/natcom/v16y2025i1d10.1038_s41467-025-58271-x.html' },
  bedroomTemp: { label: 'Bedroom temperature and sleeping heart rate in older adults (BMC Medicine)', url: 'https://www.ncbi.nlm.nih.gov/pmc/articles/PMC12751657/' },
  quer2020: { label: 'Quer et al. 2020, PLOS ONE: resting heart rate differs between people, steady within a person', url: 'https://pubmed.ncbi.nlm.nih.gov/32023264/' },
  radin2020: { label: 'Radin et al. 2020, Lancet Digit Health: raised resting heart rate and illness', url: 'https://doaj.org/article/0b19ae2d635a4893af58fc85285cdef4' },
  cvhr: { label: 'Heart-rate surges at arousals and cyclic variation with breathing pauses', url: 'https://pmc.ncbi.nlm.nih.gov/articles/PMC6932147' },
} as const;
export type SourceId = keyof typeof SOURCES;

export interface HeartComment {
  tone: 'good' | 'neutral' | 'watch';
  text: string;
  sources: SourceId[];
}

// Thresholds (bpm / percent). Chosen to flag clear changes only; a 1-2 bpm wobble is normal night to night.
const BASELINE_NIGHTS = 3;
const ABOVE_USUAL = 5;
const BELOW_USUAL = 3;
const GOOD_DROP_PCT = 10;
const SMALL_DROP_PCT = 5;
const LATE_RISE = 5;
const LATE_EASE = 3;
const SURGES_PER_HOUR = 2;
const NOT_WORN_MIN = 15;

const median = (v: number[]) => {
  const s = [...v].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : Math.round((s[m - 1] + s[m]) / 2);
};

/** @param history earlier nights' watch summaries (this night excluded). */
export function heartCommentary(w: WatchNightSummary, history: WatchNightSummary[]): HeartComment[] {
  const out: HeartComment[] = [];
  const low = w.sleepingLowBpm;

  // 1. Compared with your own normal: the only fair comparison (people's normal differs by up to 70 bpm).
  const past = history.flatMap((h) => (typeof h.sleepingLowBpm === 'number' ? [h.sleepingLowBpm] : []));
  if (low !== null && past.length >= BASELINE_NIGHTS) {
    const usual = median(past);
    if (low - usual >= ABOVE_USUAL) {
      out.push({
        tone: 'watch',
        text: `Your lowest sleeping heart rate was ${low} bpm, ${low - usual} above your usual ${usual}. Alcohol, hard exercise late in the day, a warm bedroom or a cold coming on can all do this. If it stays up for several nights and you feel unwell, take note.`,
        sources: ['quer2020', 'radin2020', 'pietila2018', 'leota2025', 'bedroomTemp'],
      });
    } else if (usual - low >= BELOW_USUAL) {
      out.push({ tone: 'good', text: `Your lowest sleeping heart rate was ${low} bpm, below your usual ${usual}: a sign of good overnight recovery.`, sources: ['quer2020'] });
    } else {
      out.push({ tone: 'neutral', text: `Your lowest sleeping heart rate was ${low} bpm, in your normal range (usual ${usual}).`, sources: ['quer2020'] });
    }
  } else if (low !== null) {
    const more = BASELINE_NIGHTS - past.length;
    out.push({
      tone: 'neutral',
      text: `Your lowest sleeping heart rate was ${low} bpm. Normal levels differ a lot between people, so after ${more} more night${more === 1 ? '' : 's'} with the watch Honeyrise will compare you with yourself.`,
      sources: ['quer2020'],
    });
  }

  // 2. Settling from bedtime: heart rate normally falls as sleep deepens (parasympathetic shift in NREM).
  if (low !== null && w.settleBpm) {
    const drop = Math.round(((w.settleBpm - low) / w.settleBpm) * 100);
    if (drop >= GOOD_DROP_PCT) {
      out.push({ tone: 'good', text: `It fell ${drop}% from bedtime (${w.settleBpm} to ${low} bpm), the normal settling into deep sleep.`, sources: ['trinder2001', 'boudreau2013'] });
    } else if (drop < SMALL_DROP_PCT) {
      out.push({
        tone: 'watch',
        text: `It barely dropped from bedtime (${w.settleBpm} to ${low} bpm). Alcohol, a late meal or workout, a warm room or stress keep it up. One night means little; a small drop night after night is linked with poorer heart health.`,
        sources: ['pietila2018', 'leota2025', 'bedroomTemp', 'benDov2007'],
      });
    }
  }

  // 3. First half vs second half: REM is longer in later cycles and raises and roughens heart rate.
  if (w.firstHalfBpm && w.secondHalfBpm) {
    const d = w.secondHalfBpm - w.firstHalfBpm;
    if (d >= LATE_RISE) {
      out.push({
        tone: 'neutral',
        text: `Heart rate ran higher in the second half of the night (${w.firstHalfBpm} to ${w.secondHalfBpm} bpm). Later cycles hold more REM sleep, when heart rate rises and turns irregular, so some rise is normal; a steady climb can also come from a warm room or your body fighting something off.`,
        sources: ['trinder2001', 'chouchou2014', 'bedroomTemp', 'radin2020'],
      });
    } else if (-d >= LATE_EASE) {
      out.push({ tone: 'good', text: `Heart rate kept easing through the night (${w.firstHalfBpm} to ${w.secondHalfBpm} bpm).`, sources: ['boudreau2013'] });
    }
  }

  // 4. Surges: arousals raise heart rate sharply; frequent cyclic surges can come from breathing pauses.
  if (w.surges !== undefined && w.sleepMinutesWithHr) {
    const perHour = w.surges / (w.sleepMinutesWithHr / 60);
    if (perHour >= SURGES_PER_HOUR) {
      out.push({
        tone: 'watch',
        text: `${w.surges} heart-rate surges (${perHour.toFixed(1)} an hour) broke up your sleep. A few are normal; if they happen often and you snore or wake up gasping, ask a doctor about breathing pauses in sleep.`,
        sources: ['cvhr'],
      });
    } else if (w.surges === 0) {
      out.push({ tone: 'good', text: 'No heart-rate surges: your sleep looked unbroken.', sources: ['cvhr'] });
    }
  }

  if (w.notWornMinutes >= NOT_WORN_MIN) {
    out.push({ tone: 'neutral', text: `The watch was off your wrist for ${w.notWornMinutes} min; that part of the night is scored from the phone only.`, sources: [] });
  }
  return out;
}
