import React, { useEffect, useRef, useState } from 'react';
import {
  BellRing,
  Check,
  CloudLightning,
  CloudRain,
  Eye,
  FileAudio,
  Flame,
  Play,
  ShieldCheck,
  Sparkles,
  Square,
  Upload,
  Vibrate,
  Volume2,
  Waves,
} from 'lucide-react';
import { useSleepEngine } from '../context/SleepEngineContext.tsx';
import { somnaAudio } from '../utils/audioEngine.ts';
import type { AlarmProfileId, SoundscapeId, SoundscapeTimerOption } from '../utils/audioEngine.ts';
import { somnaHaptics } from '../services/hapticEngine.ts';
import type { AlarmOutputMode } from '../services/hapticEngine.ts';
import { formatClockDuration } from '../utils/sleepMath.ts';
import { BrainwaveBeats } from './BrainwaveBeats.tsx';

interface SoundscapeMeta {
  id: SoundscapeId;
  title: string;
  spec: string;
  description: string;
  icon: React.ComponentType<{ className?: string }>;
}

const SOUNDSCAPES: SoundscapeMeta[] = [
  {
    id: 'brown-noise',
    title: 'Warm brown noise',
    spec: '−6 dB/octave · 420 Hz low-pass',
    description: 'Deep, low masking that takes the edge off environmental transients.',
    icon: Waves,
  },
  {
    id: 'pink-rain',
    title: 'Soft pink rain',
    spec: '−3 dB/octave · 920 Hz filter',
    description: 'Octave-balanced rain timbre matched to cochlear sensitivity.',
    icon: CloudRain,
  },
  {
    id: 'gentle-rain',
    title: 'Rain on a window',
    spec: 'Pink bed · stochastic droplets · 1.4 kHz',
    description: 'Soft rainfall with sparse droplet transients on glass.',
    icon: CloudRain,
  },
  {
    id: 'thunderstorm',
    title: 'Distant thunderstorm',
    spec: '90 Hz rumble swell every 19 s',
    description: 'Rolling sub-bass thunder under a continuous rain bed.',
    icon: CloudLightning,
  },
  {
    id: 'fireplace',
    title: 'Crackling hearth',
    spec: 'Brown bed · 480 Hz · Poisson crackles',
    description: 'Warm ember rumble with random wood pops.',
    icon: Flame,
  },
  {
    id: 'tibetan-singing-bowl',
    title: 'Tibetan singing bowl',
    spec: '216 / 324 / 432 / 648 Hz · slow drift',
    description: 'Hand-hammered bowl partials with a felt strike every 14 s.',
    icon: Sparkles,
  },
  {
    id: 'bowl-bell-e2',
    title: 'Bowl bell · E2 (recorded)',
    spec: 'CC0 recording · 12 s strike · 22 s gap',
    description: 'A real struck bowl in E2, left to decay naturally between strikes.',
    icon: Sparkles,
  },
  {
    id: 'ocean-surf',
    title: 'Ocean surf',    spec: '0.11 Hz filter sweep · 180–650 Hz',
    description: 'Procedural wave surges with a natural tidal period.',
    icon: Waves,
  },
  {
    id: 'night-wind',
    title: 'Night wind',
    spec: '0.07 Hz band-pass drift · 240 Hz',
    description: 'Soft air draughts with slow, organic movement.',
    icon: Waves,
  },
  {
    id: 'binaural-drone',
    title: 'Binaural delta drone',
    spec: '108 Hz left / 110.5 Hz right · 2.5 Hz beat',
    description:
      'The original sound. Stereo beat; headphones required to actually perceive the delta beat. Its carrier is lower than the Brainwave beats above, which use 250 Hz.',
    icon: Sparkles,
  },
];

const ALARM_PROFILES: Array<{ id: AlarmProfileId; title: string; spec: string; description: string }> = [
  {
    id: 'stone-path',
    title: 'The Stone Path\'s Breath',
    spec: 'Recorded · full track, looped',
    description: 'The steadiest level and the gentlest onsets of the set. Default.',
  },
  {
    id: 'world-awakes',
    title: 'Before the World Awakes',
    spec: 'Recorded · full track, looped',
    description: 'Starts from near silence and builds slowly.',
  },
  {
    id: 'seven-oclock-light',
    title: 'Seven O\'Clock Light',
    spec: 'Recorded · full track, looped',
    description: 'Even level with soft onsets.',
  },
  {
    id: 'shadow-softens',
    title: 'Where the Shadow Softens',
    spec: 'Recorded · full track, looped',
    description: 'A slow fade-in, then a steady level.',
  },
  {
    id: 'sunday-at-four',
    title: 'Sunday at Four',
    spec: 'Recorded · full track, looped',
    description: 'A little more rise and fall than the others.',
  },
  {
    id: 'keys-breathe',
    title: 'Where the Keys Breathe',
    spec: 'Recorded · full track, looped',
    description: 'Lower and warmer; may sound quieter on a phone speaker.',
  },
  {
    id: 'weight-of-wood',
    title: 'The Weight of Wood',
    spec: 'Recorded · full track, looped',
    description: 'Lower and warmer; may sound quieter on a phone speaker.',
  },
  {
    id: 'world-wakes-v2',
    title: 'Before the World Wakes II',
    spec: 'Recorded · full track, looped',
    description: 'Lower and warmer; may sound quieter on a phone speaker.',
  },
];

const TIMER_OPTIONS: Array<{ id: SoundscapeTimerOption; label: string; sub: string }> = [
  { id: 'smart-auto-fade', label: 'Until sleep', sub: '180 s fade at onset' },
  { id: 15, label: '15 min', sub: 'fixed timer' },
  { id: 30, label: '30 min', sub: 'fixed timer' },
  { id: 45, label: '45 min', sub: 'fixed timer' },
  { id: 60, label: '60 min', sub: 'fixed timer' },
  { id: 'continuous', label: 'Continuous', sub: 'until stopped' },
];

export const AcousticStudioView: React.FC = () => {
  const {
    settings,
    updateSettings,
    activeSoundscape,
    toggleSoundscape,
    customTrackName,
    loadCustomSoundscapeFile,
    soundscapeRemainingSec,
    setSoundscapeTimerOption,
    selectedAlarmProfile,
    setSelectedAlarmProfile,
    alarmOutputMode,
    setAlarmOutputMode,
    updateAudioVolume,
    notify,
  } = useSleepEngine();

  const [auditioning, setAuditioning] = useState<AlarmProfileId | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const [previewProgress, setPreviewProgress] = useState(0);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [isUploading, setIsUploading] = useState(false);
  const [hapticStatus, setHapticStatus] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const previewTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      somnaAudio.stopAlarm();
      somnaHaptics.stop();
      if (previewTimerRef.current !== null) window.clearInterval(previewTimerRef.current);
    };
  }, []);

  const handleAudition = (profile: AlarmProfileId) => {
    if (auditioning === profile) {
      somnaAudio.stopAudition();
      setAuditioning(null);
      return;
    }
    somnaAudio.auditionAlarmProfile(profile, () => setAuditioning(null));
    setAuditioning(profile);
  };

  const stopPreview = () => {
    somnaAudio.stopAlarm();
    somnaHaptics.stop();
    if (previewTimerRef.current !== null) {
      window.clearInterval(previewTimerRef.current);
      previewTimerRef.current = null;
    }
    setPreviewing(false);
    setPreviewProgress(0);
  };

  const handlePreviewRamp = () => {
    if (previewing) {
      stopPreview();
      return;
    }
    setPreviewing(true);
    setPreviewProgress(0);

    if (alarmOutputMode !== 'haptic-silent') {
      somnaAudio.startAlarm(selectedAlarmProfile, {
        rampSeconds: 20,
        onTick: (elapsed) => setPreviewProgress(Math.min(100, Math.round((elapsed / 20) * 100))),
      });
    }
    if (alarmOutputMode !== 'audio-only') {
      somnaHaptics.startProgressiveVibration(() => previewProgress);
    }

    // A preview must never keep ringing: hard stop after 20 s.
    const started = Date.now();
    previewTimerRef.current = window.setInterval(() => {
      const elapsed = (Date.now() - started) / 1000;
      setPreviewProgress(Math.min(100, Math.round((elapsed / 20) * 100)));
      if (elapsed >= 20) stopPreview();
    }, 250);
  };

  const handleFile = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    try {
      setIsUploading(true);
      setUploadError(null);
      await loadCustomSoundscapeFile(file);
    } catch (error) {
      setUploadError(error instanceof Error ? error.message : 'Could not decode that audio file.');
    } finally {
      setIsUploading(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const outputModes: Array<{ id: AlarmOutputMode; label: string; sub: string }> = [
    { id: 'audio-haptic', label: 'Sound + vibration', sub: 'most reliable' },
    { id: 'haptic-silent', label: 'Vibration only', sub: 'silent, for shared beds' },
    { id: 'audio-only', label: 'Sound only', sub: 'no motor' },
  ];

  return (
    <div className="space-y-4 pb-6">
      {/* Soundscape timer */}
      <section className="bg-[#161310] border border-[#26211C] rounded-2xl p-4 space-y-3">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <ShieldCheck className="w-4 h-4 text-[#6B8E63]" aria-hidden="true" />
            <h2 className="text-xs font-medium text-[#A69680]">Sleep sound timer</h2>
          </div>
          {activeSoundscape && (
            <span className="text-[11px] font-mono-tabular text-[#6B8E63]">
              {soundscapeRemainingSec !== null
                ? `fades in ${formatClockDuration(soundscapeRemainingSec)}`
                : settings.fadeOutOnSleep
                ? 'auto-fade at onset'
                : 'continuous'}
            </span>
          )}
        </div>

        <div className="grid grid-cols-3 gap-1.5" role="radiogroup" aria-label="Soundscape duration">
          {TIMER_OPTIONS.map((option) => {
            const active = settings.soundscapeTimerOption === option.id;
            return (
              <button
                key={String(option.id)}
                type="button"
                role="radio"
                aria-checked={active}
                onClick={() => setSoundscapeTimerOption(option.id)}
                className={`p-2 rounded-xl border text-left ${
                  active
                    ? 'bg-[#0D0B09] border-[#D97736]'
                    : 'bg-[#0D0B09]/60 border-[#26211C]'
                }`}
              >
                <div className={`text-[11px] font-semibold ${active ? 'text-[#D97736]' : 'text-[#A69680]'}`}>
                  {option.label}
                </div>
                <div className="text-[9px] font-mono-tabular text-[#8C5A3C] mt-0.5">{option.sub}</div>
              </button>
            );
          })}
        </div>

        <button
          type="button"
          role="switch"
          aria-checked={settings.fadeOutOnSleep}
          onClick={() => updateSettings({ fadeOutOnSleep: !settings.fadeOutOnSleep })}
          className="w-full min-h-[40px] rounded-xl border border-[#26211C] bg-[#0D0B09] flex items-center justify-between px-3"
        >
          <span className="text-[11px] text-[#A69680]">Fade out when sleep onset is detected</span>
          <span
            className={`text-[10px] font-mono-tabular px-2 py-0.5 rounded ${
              settings.fadeOutOnSleep ? 'bg-[#6B8E63]/20 text-[#6B8E63]' : 'text-[#6E6254]'
            }`}
          >
            {settings.fadeOutOnSleep ? 'on' : 'off'}
          </span>
        </button>
      </section>

      {/* Soundscapes */}
      <section aria-label="Soundscapes" className="bg-[#161310] border border-[#26211C] rounded-2xl p-4">
        <div className="flex items-center justify-between mb-2">
          <div className="flex items-center gap-2">
            <Waves className="w-4 h-4 text-[#D97736]" aria-hidden="true" />
            <h2 className="text-xs font-medium text-[#A69680]">Soundscapes</h2>
          </div>
          <span className="text-[10px] font-mono-tabular text-[#6E6254]">synthesised, no files</span>
        </div>

        <div className="space-y-2">
          {SOUNDSCAPES.map((item) => {
            const playing = activeSoundscape === item.id;
            const Icon = item.icon;
            return (
              <div
                key={item.id}
                className={`rounded-xl p-3 border ${playing ? 'bg-[#0D0B09] border-[#D97736]' : 'bg-[#0D0B09]/70 border-[#26211C]'}`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5 text-xs font-semibold text-[#A69680]">
                      <Icon className="w-3.5 h-3.5 text-[#D97736] shrink-0" />
                      <span className="truncate">{item.title}</span>
                    </div>
                    <div className="text-[10px] font-mono-tabular text-[#8C5A3C] mt-0.5 truncate">{item.spec}</div>
                    <p className="text-[11px] text-[#6E6254] leading-snug mt-1">{item.description}</p>
                  </div>
                  <button
                    type="button"
                    onClick={() => toggleSoundscape(item.id)}
                    aria-label={playing ? `Stop ${item.title}` : `Play ${item.title}`}
                    className={`min-h-[40px] px-3 rounded-xl text-[11px] font-semibold flex items-center gap-1.5 shrink-0 ${
                      playing ? 'bg-[#D97736] text-[#070605]' : 'bg-[#161310] border border-[#26211C] text-[#A69680]'
                    }`}
                  >
                    {playing ? <Square className="w-3 h-3 fill-current" /> : <Play className="w-3 h-3 fill-current" />}
                    {playing ? 'Stop' : 'Play'}
                  </button>
                </div>
              </div>
            );
          })}
        </div>

        <div className="mt-3 pt-3 border-t border-[#26211C] space-y-2">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <FileAudio className="w-3.5 h-3.5 text-[#8C5A3C]" />
              <span className="text-[11px] text-[#A69680]">Your own audio</span>
            </div>
            <label
              htmlFor="custom-audio"
              className="min-h-[38px] px-3 rounded-xl bg-[#0D0B09] border border-[#26211C] text-[11px] font-mono-tabular flex items-center gap-1.5 cursor-pointer"
            >
              <Upload className="w-3 h-3 text-[#D97736]" />
              {isUploading ? 'Decoding…' : 'Import'}
            </label>
            <input
              id="custom-audio"
              ref={fileInputRef}
              type="file"
              accept="audio/*"
              className="sr-only"
              onChange={handleFile}
            />
          </div>

          {customTrackName && (
            <div className="rounded-xl bg-[#0D0B09] border border-[#26211C] p-2.5 flex items-center justify-between gap-2">
              <span className="text-[11px] text-[#A69680] truncate">{customTrackName}</span>
              <button
                type="button"
                onClick={() => toggleSoundscape('custom-audio')}
                className={`min-h-[32px] px-2.5 rounded-lg text-[11px] ${
                  activeSoundscape === 'custom-audio'
                    ? 'bg-[#D97736] text-[#070605]'
                    : 'bg-[#161310] border border-[#26211C] text-[#A69680]'
                }`}
              >
                {activeSoundscape === 'custom-audio' ? 'Stop' : 'Play'}
              </button>
            </div>
          )}

          {uploadError && <p className="text-[11px] text-[#B4543C]">{uploadError}</p>}
        </div>

        <div className="mt-3 pt-3 border-t border-[#26211C] flex items-center gap-3">
          <Volume2 className="w-4 h-4 text-[#8C5A3C] shrink-0" />
          <label htmlFor="soundscape-volume" className="text-[11px] text-[#6E6254] shrink-0">
            Volume
          </label>
          <input
            id="soundscape-volume"
            type="range"
            min={0}
            max={1}
            step={0.01}
            value={settings.soundscapeVolume}
            onChange={(event) => updateAudioVolume(Number(event.target.value))}
            className="w-full circadian-slider"
          />
          <span className="text-[11px] font-mono-tabular text-[#A69680] w-9 text-right shrink-0">
            {Math.round(settings.soundscapeVolume * 100)}%
          </span>
        </div>
        <p className="mt-1 text-[10px] text-[#6E6254]">
          This fader only affects sleep sounds. The wake alarm has its own bus and is never muted by it.
        </p>
      </section>

      <BrainwaveBeats />

      {/* Alarm output */}
      <section aria-label="Alarm output" className="bg-[#161310] border border-[#26211C] rounded-2xl p-4 space-y-3">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Vibrate className="w-4 h-4 text-[#D97736]" aria-hidden="true" />
            <h2 className="text-xs font-medium text-[#A69680]">How should it wake you?</h2>
          </div>
          <span className="text-[10px] font-mono-tabular text-[#6B8E63]">accessibility</span>
        </div>

        <div className="space-y-1.5" role="radiogroup" aria-label="Alarm output mode">
          {outputModes.map((mode) => {
            const active = alarmOutputMode === mode.id;
            return (
              <button
                key={mode.id}
                type="button"
                role="radio"
                aria-checked={active}
                onClick={() => setAlarmOutputMode(mode.id)}
                className={`w-full min-h-[44px] rounded-xl border px-3 flex items-center justify-between ${
                  active ? 'border-[#D97736] bg-[#D97736]/10' : 'border-[#26211C] bg-[#0D0B09]'
                }`}
              >
                <span className={`text-[11px] font-medium ${active ? 'text-[#D97736]' : 'text-[#A69680]'}`}>
                  {mode.label}
                </span>
                <span className="text-[10px] font-mono-tabular text-[#6E6254]">{mode.sub}</span>
              </button>
            );
          })}
        </div>

        <div className="rounded-xl border border-[#26211C] bg-[#0D0B09] p-3 flex items-center justify-between gap-2">
          <div className="min-w-0">
            <div className="flex items-center gap-1.5 text-[11px] text-[#A69680]">
              <Eye className="w-3.5 h-3.5 text-[#D97736]" />
              <span>Visual beacon</span>
            </div>
            <p className="text-[10px] text-[#6E6254] leading-snug">
              Amber 0.5 Hz screen pulse while the alarm rings — for deaf users and phone-down nights.
            </p>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={settings.deafVisualBeaconEnabled}
            onClick={() => updateSettings({ deafVisualBeaconEnabled: !settings.deafVisualBeaconEnabled })}
            className={`min-h-[34px] px-2.5 rounded-lg text-[10px] font-mono-tabular shrink-0 ${
              settings.deafVisualBeaconEnabled ? 'bg-[#D97736] text-[#070605]' : 'bg-[#161310] border border-[#26211C] text-[#6E6254]'
            }`}
          >
            {settings.deafVisualBeaconEnabled ? 'On' : 'Off'}
          </button>
        </div>

        <div>
          <span className="text-[11px] text-[#6E6254]">Vibration strength</span>
          <div className="mt-1 grid grid-cols-3 gap-1.5" role="radiogroup" aria-label="Vibration strength">
            {(['gentle', 'standard', 'strong'] as const).map((strength) => (
              <button
                key={strength}
                type="button"
                role="radio"
                aria-checked={settings.hapticStrength === strength}
                onClick={() => {
                  updateSettings({ hapticStrength: strength });
                  somnaHaptics.setStrength(strength);
                  void somnaHaptics.triggerPattern('PREVIEW');
                }}
                className={`min-h-[38px] rounded-lg border text-[11px] capitalize ${
                  settings.hapticStrength === strength
                    ? 'border-[#D97736] bg-[#D97736]/10 text-[#D97736]'
                    : 'border-[#26211C] bg-[#0D0B09] text-[#6E6254]'
                }`}
              >
                {strength}
              </button>
            ))}
          </div>
          <button
            type="button"
            onClick={async () => {
              const ok = await somnaHaptics.preview(() => setHapticStatus(null));
              setHapticStatus(ok ? 'Pattern sent to the vibration motor.' : 'No vibration motor available.');
              window.setTimeout(() => setHapticStatus(null), 3000);
            }}
            className="mt-2 w-full min-h-[40px] rounded-xl border border-[#26211C] bg-[#0D0B09] text-[11px] text-[#A69680] flex items-center justify-center gap-1.5"
          >
            <Vibrate className="w-3.5 h-3.5 text-[#D97736]" /> Test vibration
          </button>
          {hapticStatus && <p className="mt-1 text-[10px] font-mono-tabular text-[#6B8E63]">{hapticStatus}</p>}
        </div>
      </section>

      {/* Alarm tones */}
      <section aria-label="Alarm tones" className="bg-[#161310] border border-[#26211C] rounded-2xl p-4 space-y-3">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <BellRing className="w-4 h-4 text-[#D97736]" aria-hidden="true" />
            <h2 className="text-xs font-medium text-[#A69680]">Alarm tones</h2>
          </div>
          <span className="text-[10px] font-mono-tabular text-[#6E6254]">1.3–2.6 kHz lead</span>
        </div>

        <p className="text-[11px] text-[#6E6254] leading-relaxed">
          Published alarm research finds melodic alarms wake people more effectively than a beep, and that
          low-frequency energy is poorly reproduced by small phone speakers. The synthesised tones keep
          their energy in the 1.3–2.6 kHz band; the recorded bowl is the exception and carries itself
          through its own upper partials.
        </p>

        <div className="space-y-2" role="radiogroup" aria-label="Alarm tone">
          {ALARM_PROFILES.map((profile) => {
            const active = selectedAlarmProfile === profile.id;
            return (
              <div
                key={profile.id}
                className={`rounded-xl border p-3 ${active ? 'border-[#D97736] bg-[#D97736]/5' : 'border-[#26211C] bg-[#0D0B09]'}`}
              >
                <div className="flex items-start justify-between gap-2">
                  <button
                    type="button"
                    role="radio"
                    aria-checked={active}
                    onClick={() => setSelectedAlarmProfile(profile.id)}
                    className="text-left min-w-0 flex-1"
                  >
                    <div className="flex items-center gap-1.5 text-[11px] font-semibold text-[#A69680]">
                      {active && <Check className="w-3 h-3 text-[#6B8E63]" />}
                      <span className="truncate">{profile.title}</span>
                    </div>
                    <div className="text-[10px] font-mono-tabular text-[#8C5A3C] mt-0.5">{profile.spec}</div>
                    <p className="text-[11px] text-[#6E6254] leading-snug mt-1">{profile.description}</p>
                  </button>

                  <button
                    type="button"
                    onClick={() => handleAudition(profile.id)}
                    className="min-h-[32px] px-2.5 rounded-lg bg-[#161310] border border-[#26211C] text-[10px] text-[#A69680] shrink-0"
                  >
                    {auditioning === profile.id ? 'Stop' : 'Preview'}
                  </button>
                </div>
              </div>
            );
          })}
        </div>

        <div className="rounded-xl border border-[#26211C] bg-[#0D0B09] p-3">
          <div className="flex items-center justify-between text-[11px] font-mono-tabular mb-1.5">
            <span className="text-[#6E6254]">
              {previewing ? `escalation preview · ${previewProgress}%` : '20-second ramp preview'}
            </span>
            <span className="text-[#D97736]">{previewProgress}%</span>
          </div>
          <div className="w-full h-2 bg-[#161310] rounded-full overflow-hidden">
            <div
              style={{ transform: `scaleX(${Math.max(0.02, previewProgress / 100)})` }}
              className="h-full w-full origin-left bg-[#D97736] transition-transform duration-150"
            />
          </div>
          <button
            type="button"
            onClick={handlePreviewRamp}
            className={`mt-2 w-full min-h-[46px] rounded-xl text-xs font-semibold flex items-center justify-center gap-2 ${
              previewing ? 'bg-[#8C5A3C] text-[#070605]' : 'bg-[#D97736] text-[#070605]'
            }`}
          >
            {previewing ? <Square className="w-3.5 h-3.5 fill-current" /> : <Play className="w-3.5 h-3.5 fill-current" />}
            {previewing ? 'Stop preview' : 'Preview the real escalation'}
          </button>
          <p className="mt-1.5 text-[10px] text-[#6E6254] leading-snug">
            The real alarm keeps escalating and only stops when you complete the morning check-in.
          </p>
        </div>
      </section>
    </div>
  );
};
