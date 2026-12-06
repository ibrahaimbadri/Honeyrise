import React, { useState } from 'react';
import {
  AlarmClock,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  Moon,
  ShieldAlert,
  Sparkles,
  SunDim,
  Waves,
  X,
} from 'lucide-react';
import { useSleepEngine } from '../context/SleepEngineContext.tsx';
import { SomnaLogo } from './SomnaLogo.tsx';

interface GuideStep {
  title: string;
  badge: string;
  icon: React.ComponentType<{ className?: string }>;
  intro: string;
  bullets: Array<{ heading: string; detail: string }>;
  footnote: string;
}

const STEPS: GuideStep[] = [
  {
    title: 'What this app does',
    badge: 'Cycle-aligned alarm',
    icon: Sparkles,
    intro:
      'Honeyrise plans bedtimes in whole sleep cycles and rings a little early if you stir near your wake time, so you are less likely to be pulled out of your deepest sleep.',
    bullets: [
      {
        heading: 'Honest by design',
        detail:
          'It starts with an empty history. There is no demo hypnogram pretending to be your data, and no “clinical” claim it cannot support.',
      },
      {
        heading: 'Local only',
        detail:
          'Your nights never leave the phone. No account, no upload, no third-party analytics. Export or erase everything from the Trends tab.',
      },
      {
        heading: 'Not a medical device',
        detail:
          'It tells awake, light sleep and quiet sleep apart from sound and movement. That is an estimate, not a sleep-lab measurement, and it cannot diagnose a sleep disorder.',
      },
    ],
    footnote: 'You can reopen this guide any time from the ? button in the header.',
  },
  {
    title: 'Set the alarm first',
    badge: 'The part that must work',
    icon: AlarmClock,
    intro:
      'The alarm is scheduled with Android’s own alarm manager, not a browser timer, so it still fires when the screen is locked or the app is closed.',
    bullets: [
      {
        heading: 'Run the reliability check',
        detail:
          'The Planner shows four checks: exact alarm permission, battery-optimisation exemption, notifications, and Do Not Disturb access. Fix any that are red.',
      },
      {
        heading: 'Test it with the screen off',
        detail:
          'Tap “Fire a test alarm in 10 seconds”, then lock the phone. This is the only test that proves the alarm works the way you will actually use it.',
      },
      {
        heading: 'Repeat days and naps',
        detail:
          'Choose which weekdays repeat. Nap mode sets a one-off 20- or 90-minute alarm without disturbing the weekday schedule.',
      },
    ],
    footnote: 'OEM battery managers (Xiaomi, Samsung, Huawei) are the most common cause of missed alarms.',
  },
  {
    title: 'Then start the night',
    badge: 'Sensing',
    icon: Moon,
    intro:
      'Tap Start night when you put the phone down, face-up and within about half a metre of your pillow.',
    bullets: [
      {
        heading: 'Breathing from acoustics',
        detail:
          'The microphone measures your breathing rate from the slow rise and fall of sound energy. If it cannot get a clean signal it shows “—” rather than inventing a number.',
      },
      {
        heading: 'Bed motion from the accelerometer',
        detail:
          'If you would rather not use the microphone, choose “Bed motion” mode: it detects movement and still wakes you inside your window.',
      },
      {
        heading: 'Smart wake window',
        detail:
          'Inside the 20- or 30-minute window the alarm may start early when you surface into light sleep. Research has NOT shown this reduces morning grogginess, so treat it as a comfort preference, not a guarantee.',
      },
    ],
    footnote: 'Demo mode exists for exploring the UI — it is clearly labelled and never drives the alarm.',
  },
  {
    title: 'Falling asleep',
    badge: 'Sound and reading',
    icon: Waves,
    intro:
      'Nine procedural soundscapes plus your own audio, and a dark reader built to be boring in the best way.',
    bullets: [
      {
        heading: 'Sounds that end themselves',
        detail:
          'The default timer fades the soundscape out over 180 seconds once sleep onset is detected, or you can pick a fixed 15–60 minute timer.',
      },
      {
        heading: 'Alarm tones you can hear',
        detail:
          'Every alarm tone is melodic with its energy in the 1.3–2.6 kHz band, because small phone speakers cannot reproduce the low “warm pad” frequencies that sound good on headphones.',
      },
      {
        heading: 'Reader',
        detail:
          'Import EPUB or plain text, tap left or right to turn pages, and the text dims progressively over 15 minutes. Narration can read to you and releases at a sentence boundary if you fall asleep.',
      },
    ],
    footnote: 'The reader dims to a floor of 35% rather than black, so you can always find the controls.',
  },
  {
    title: 'In the morning',
    badge: 'Calibration',
    icon: Clock,
    intro:
      'Dismissing the alarm requires a short reaction test. That is deliberate — it measures real sleep inertia instead of asking how you feel while half asleep.',
    bullets: [
      {
        heading: 'Five trials, honest scoring',
        detail:
          'Early taps count as false starts, responses over 500 ms count as lapses, and the median is reported. Three trials cannot support a 300 ms decision, which is why the old gate was changed.',
      },
      {
        heading: 'What gets updated',
        detail:
          'Measured sleep-onset time is averaged into your latency. Cycle length only changes on nights a watch recorded heart rate and the night contains enough clean cycles to fit a period; otherwise it is held steady.',
      },
      {
        heading: 'Snooze limits',
        detail:
          'You get a configurable number of snoozes. After that the alarm keeps ringing until the check-in is complete.',
      },
    ],
    footnote:
      'If you wake up groggy most mornings despite 7–9 hours in bed, talk to a clinician. This app cannot detect apnoea.',
  },
];

export const OnboardingHelpModal: React.FC = () => {
  const { isHelpTourOpen, closeHelpTour, acceptDisclaimer, settings } = useSleepEngine();
  const [index, setIndex] = useState(0);
  const [accepted, setAccepted] = useState(settings.disclaimerAccepted);

  if (!isHelpTourOpen) return null;

  const step = STEPS[index];
  const StepIcon = step.icon;
  const isLast = index === STEPS.length - 1;

  const finish = () => {
    if (!accepted) return;
    acceptDisclaimer();
    closeHelpTour();
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Honeyrise guide"
      className="fixed inset-0 z-[65] bg-[#070605]/92 backdrop-blur-md flex items-center justify-center p-4 select-none"
    >
      <div className="w-full max-w-[420px] bg-[#0D0B09] border border-[#26211C] rounded-3xl p-4 shadow-2xl flex flex-col max-h-[92vh] overflow-y-auto">
        <div className="flex items-center justify-between gap-3 pb-2.5 border-b border-[#26211C]">
          <div className="flex items-center gap-2">
            <SomnaLogo className="w-5 h-5" />
            <span className="text-xs font-semibold text-[#A69680]">Guide</span>
          </div>
          <button
            type="button"
            onClick={closeHelpTour}
            aria-label="Close guide"
            className="min-h-[34px] min-w-[34px] rounded-xl bg-[#161310] border border-[#26211C] text-[#6E6254] flex items-center justify-center"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex items-center justify-center gap-1.5 py-2.5" aria-label={`Step ${index + 1} of ${STEPS.length}`}>
          {STEPS.map((entry, stepIndex) => (
            <button
              key={entry.title}
              type="button"
              onClick={() => setIndex(stepIndex)}
              aria-label={entry.title}
              className={`h-1.5 rounded-full transition-all ${
                stepIndex === index ? 'w-6 bg-[#D97736]' : 'w-2 bg-[#26211C]'
              }`}
            />
          ))}
        </div>

        <div className="space-y-3">
          <div className="flex items-center justify-between">
            <span className="text-[10px] font-mono-tabular px-2 py-0.5 rounded-full bg-[#D97736]/15 text-[#D97736] border border-[#D97736]/30">
              {step.badge}
            </span>
            <span className="text-[10px] font-mono-tabular text-[#6E6254]">
              {index + 1} / {STEPS.length}
            </span>
          </div>

          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-xl bg-[#161310] border border-[#26211C] flex items-center justify-center text-[#D97736] shrink-0">
              <StepIcon className="w-4 h-4" />
            </div>
            <h2 className="text-base font-bold text-[#A69680]">{step.title}</h2>
          </div>

          <p className="text-[11px] text-[#6E6254] leading-relaxed">{step.intro}</p>

          <div className="space-y-2">
            {step.bullets.map((bullet) => (
              <div key={bullet.heading} className="p-2.5 bg-[#161310] border border-[#26211C] rounded-xl">
                <div className="text-[11px] font-semibold text-[#A69680] flex items-center gap-1.5">
                  <CheckCircle2 className="w-3 h-3 text-[#6B8E63] shrink-0" />
                  {bullet.heading}
                </div>
                <p className="text-[10px] text-[#6E6254] leading-relaxed pl-4 mt-1">{bullet.detail}</p>
              </div>
            ))}
          </div>

          <div className="p-2.5 bg-[#070605] border border-[#6B8E63]/30 rounded-xl flex items-start gap-2">
            <SunDim className="w-3.5 h-3.5 text-[#6B8E63] shrink-0 mt-0.5" />
            <p className="text-[10px] text-[#A69680] leading-snug">{step.footnote}</p>
          </div>

          {isLast && (
            <label className="flex items-start gap-2 p-2.5 rounded-xl border border-[#D97736]/40 bg-[#D97736]/5">
              <input
                type="checkbox"
                checked={accepted}
                onChange={(event) => setAccepted(event.target.checked)}
                className="mt-0.5 w-4 h-4 accent-[#D97736] shrink-0"
              />
              <span className="text-[10px] text-[#A69680] leading-snug flex items-start gap-1.5">
                <ShieldAlert className="w-3.5 h-3.5 text-[#D97736] shrink-0 mt-0.5" />
                I understand Honeyrise is a consumer sleep-alignment tool, not a medical device, and that its
                stage estimates are heuristic.
              </span>
            </label>
          )}
        </div>

        <div className="pt-3 mt-3 border-t border-[#26211C] flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={() => setIndex((value) => Math.max(0, value - 1))}
            disabled={index === 0}
            className={`min-h-[42px] px-3 rounded-xl border border-[#26211C] text-[11px] flex items-center gap-1.5 ${
              index === 0 ? 'opacity-30 text-[#6E6254]' : 'text-[#A69680]'
            }`}
          >
            <ChevronLeft className="w-3.5 h-3.5" /> Back
          </button>

          <button
            type="button"
            onClick={isLast ? finish : () => setIndex((value) => value + 1)}
            disabled={isLast && !accepted}
            className={`flex-1 min-h-[42px] px-4 rounded-xl bg-[#D97736] text-[#070605] font-semibold text-[11px] flex items-center justify-center gap-2 ${
              isLast && !accepted ? 'opacity-40' : ''
            }`}
          >
            {isLast ? 'Start using Honeyrise' : 'Next'}
            {!isLast && <ChevronRight className="w-3.5 h-3.5" />}
          </button>
        </div>
      </div>
    </div>
  );
};
