# Alarm sound design, sensing limits, and open-source options

This document records the evidence behind the alarm/audio design and lists
licence-clean material you can add later. It exists so future changes do not
silently re-introduce the earlier problems (108 Hz "warm pad" alarms that a phone
speaker cannot reproduce, and volume ramps that stop after 30 seconds).

---

## 1. What the evidence actually supports

| Claim | Verdict | Source |
| --- | --- | --- |
| Energy in **1.3–2.6 kHz** wakes people more effectively through small speakers | **Supported** — the stimuli that worked sat at 1318.5–2637 Hz; the authors note lower frequencies "do not perform as effectively … due to the limited frequency range these device types can produce" | [McFarlane et al. 2020, *Clocks & Sleep* 2(2):208–224](https://pmc.ncbi.nlm.nih.gov/articles/PMC7445849/) |
| A **melodic** alarm beats a metronomic beep | **Supported, single small study** (N=20, within-subject): fewer PVT lapses (p=.016, d=0.93), fewer false starts (p=.001, d=1.52); a rhythmic-but-melodyless alarm gave no benefit | same paper |
| A **30-minute smart-wake window** reduces sleep inertia | **Not supported.** A direct lab test of a light/temperature/sound awakening triggered on detected light sleep found **no overall effect** on any PVT metric, sleepiness or mood | [Campanella et al. 2024, *Clocks & Sleep* 6(1):183–199](https://pmc.ncbi.nlm.nih.gov/articles/PMC10969141/) |
| Gradual volume ramps reduce inertia | **Not established.** No study isolates ramp shape from onset type; the ramp is defensible as *comfort/startle avoidance*, not as an efficacy claim | Campanella et al. 2024 (2-minute ramp, sound component not isolable) |
| Loudness is the main lever | **No.** 75 dB pink noise and 60 dB self-selected music both helped; spectral content and melody matter more | reviewed in McFarlane et al. 2020 |
| A phone microphone can stage sleep | **Weak.** Contactless acoustics are not polysomnography; actigraphy is also weak at stage discrimination. Ship it as an estimate | McFarlane et al. 2020 discussion; Campanella et al. 2024 |

### Design consequences implemented in `src/utils/audioEngine.ts`

- Every alarm voicing carries a warm body at 390–600 Hz **plus harmonics that
  land in 1.3–2.6 kHz** (`ALARM_HARMONICS = [1, 2, 3, 4.4]`), with the upper
  partials weighted **up**, not down.
- Alarms are **melodic**: a pentatonic motif (`ALARM_VOICINGS[*].motif`) played
  at roughly 105 BPM and repeated, not a two-second clip looped.
- **Staged escalation** that never self-terminates:
  - 0–90 s: sparse single bells
  - 90–180 s: full motif enters
  - 180–420 s: faster motif, brighter partials
  - > 420 s: continuous motif at full gain until dismissed
- The alarm has its **own gain bus** straight to the destination. Sleep-sound
  volume cannot mute it, and the master gain cannot either.
- Android uses `USAGE_ALARM` + `STREAM_ALARM` in `SomnaAlarmService`, so "Allow
  alarms" in Do Not Disturb still lets it through.

The UI copy was changed to match: it no longer claims that waking in light sleep
is proven to reduce grogginess.

---

## 2. Adding real recorded audio

The app is mostly **synthesised** — only one recording is bundled so far.

### Bundled recording

| Asset | Source | Licence | Processing |
| --- | --- | --- | --- |
| `public/audio/bowl-bell-e2.ogg` | [Bowl Bell — E2 by bassimat](https://freesound.org/people/bassimat/sounds/857882/) | **CC0 1.0** (verified on the page) | First 12 s of the 49.75 s 24-bit/48 kHz stereo original, downmixed to mono, 1.5 s fade-out, Opus 64 kbps → 115 kB |

Used as an alarm tone (one strike per escalation cycle, decay overlapping) and as
a soundscape (a strike every 22 s). CC0 requires no attribution; the credit above
is a courtesy.

### Adding more

Use only the sources below and record their credits here.

**Format guidance for mobile:** mono, 44.1 kHz, **Opus 64 kbps in Ogg** for
Android/WebView (≈240 kB per 30 s). iOS/WebKit cannot decode Ogg Opus — ship
AAC/M4A for an iOS build. Do not downsample below 24 kHz: you need the
1.3–2.6 kHz band intact. Twelve assets at Opus 64 kbps ≈ 2.9 MB.

### CC0 (no attribution legally required; a courtesy credit is good practice)

| Sound | Link | Licence | Notes |
| --- | --- | --- | --- |
| Singing bowl, long, no reverb (hollandm) | https://freesound.org/people/hollandm/sounds/573805/ | CC0 1.0 (verified on page) | 2:07, WAV 44.1 kHz stereo, 21.4 MB. Best single bed for a volume ramp |
| singing-bowls1.aif (alienistcog) | https://freesound.org/people/alienistcog/sounds/125163/ | CC0 (found under Freesound's CC0 filter) | Thin, high, sustained glass bowl |
| singing-bowls3.aif (alienistcog) | https://freesound.org/people/alienistcog/sounds/125164/ | CC0 | Lower, thicker glass bowl |
| Singing Bowl Male Frequency (steffcaffrey) | https://freesound.org/people/steffcaffrey/sounds/449951/ | CC0 | Low tone — layer under a 1.3 kHz+ lead, never the carrier |
| Tibetan Bowl Bell Samples (CAMPANA pack, 32 sounds) | https://freesound.org/search/?q=singing+bowl&f=license%3A%22Creative+Commons+0%22+pack_grouping%3A%2245833_Tibetan+Bowl+Bell+Samples+from+CAMPANA%22 | CC0 (whole pack) | Struck/gonged one-shots — ideal for the sparse first stage |
| Rain – Rpg (colorsCrimsonTears) | https://freesound.org/people/colorsCrimsonTears/sounds/609027/ | CC0 | 10–60 s loop-friendly rain |
| Desert ambient (hanifgunawan13) | https://freesound.org/people/hanifgunawan13/sounds/253876/ | CC0 | Brown-noise bed, loop-tagged |
| Seamless Loop – Dusty Modular Resonator 01/02/03 (kkenny101) | https://freesound.org/people/kkenny101/sounds/859541/ | CC0 | Explicitly seamless drones |

Freesound requires a free account to download, so these are a manual step. Keep
the sound IDs in this file when you use one.

### Sources to avoid or treat carefully

| Source | Reality | Ship it? |
| --- | --- | --- |
| [BBC Sound Effects (RemArc)](https://www.avosound.com/en/licensing/remarc-license) | Non-commercial, personal or research use only; commercial use needs permission and possibly a fee | **No** |
| [Pixabay audio](https://pixabay.com/service/license-summary/) | Free, no attribution, but not CC0 — you may not redistribute content "on a Standalone basis … where no creative effort has been applied" | Careful: a raw file in an APK is arguably standalone redistribution |
| [ZapSplat free tier](https://www.zapsplat.com/license-type/standard-license/) | Commercial use requires attribution; never redistribute standalone | Acceptable with credits, but a subscription dependency |
| Google Sound Library | Licence text could not be verified (documentation is being sunset) | Do not use unread |
| OpenGameArt / Wikimedia / archive.org | Per-asset licences, including CC-BY-SA and mislabelled NC uploads | Verify each file |

---

## 3. Open-source tools worth using (and what to avoid)

| Purpose | Project | Licence | Verdict |
| --- | --- | --- | --- |
| Sleep/wake from actigraphy (Cole–Kripke, Sadeh reference implementations) | [GGIR](https://cran.r-project.org/package=GGIR) | Apache-2.0 (reported) | **Port the arithmetic** — about 40 lines, licence-clean. The algorithms are public |
| Sleep staging model (wrist accelerometer) | [OxWearables/asleep](https://github.com/OxWearables/asleep) | Ambiguous: PyPI metadata says MIT *and* "Academic Use Licence", and there is no LICENSE file in the repo | Prototype only; **do not ship the weights** without written permission |
| Embedded sleep staging | [AmbiqAI/sleepkit](https://github.com/AmbiqAI/sleepkit) | Code BSD-3-Clause; models licensed per release, the staged model is CC BY-NC-SA 4.0 | **Non-commercial only** — useful as an architecture reference |
| Wrist/PSG staging in Python | [YASA](https://github.com/raphaelvallat/yasa) | BSD-3-Clause (reported) | Read/port only; needs PSG, not a phone |
| Actigraphy toolkit | pyActigraphy | GPL-3.0 (reported) | Copyleft — do not link |
| Pitch/autocorrelation DSP | [pitchy](https://github.com/ianprime0509/pitchy) | MIT (reported) | Small and usable, but breathing is not pitched — our own envelope autocorrelation is in `sensorEngine.ts` |
| Audio feature extraction | aubio.js / aubio wasm | **GPL-3.0** | **Avoid** in a closed-source app |
| EPUB unzip | [fflate](https://github.com/101arrowz/fflate) | MIT | Good, but this build needs no dependency: `bookParser.ts` inflates with the platform `DecompressionStream('deflate-raw')` |
| EPUB rendering | [foliate-js](https://github.com/johnfactotum/foliate-js) | MIT | Best option if you later want real reflowable rendering instead of extracted text |
| Local TTS | [Kokoro-82M](https://huggingface.co/hexgrad/Kokoro-82M) | Apache-2.0 | Commercially safe; 80–330 MB depending on quantisation, so download on first use |
| Local TTS engine | [Piper (`piper1-gpl`)](https://github.com/OHF-Voice/piper1-gpl) | Engine GPL-3.0; voices licensed individually (see its `COMMERCIAL_USE.md`) | Avoid the GPL engine unless you ship GPL |
| Alarm-clock reliability reference | [Alarmio](https://github.com/fennifith/Alarmio) | Apache-2.0 | Read its manifest: `SET_ALARM`, `WAKE_LOCK`, `RECEIVE_BOOT_COMPLETED`, `REQUEST_IGNORE_BATTERY_OPTIMIZATIONS` |
| Health platform write-back | [Health Connect sleep sessions](https://developer.android.com/health-and-fitness/health-connect/experiences/sleep) | Platform API | **Implemented** in `SomnaHealthConnectPlugin`: one `SleepSessionRecord` per finished night with stage blocks and `clientRecordId` de-duplication. Needs `health.WRITE_SLEEP`, minSdk 28, and an opt-in toggle. |

### What this app already does instead of most of the above

- Actigraphy, breathing-rate estimation, stage heuristics and the calibration
  model are all implemented locally in `src/services/` with no third-party code.
- Sleep/wake refinement uses a **Cole–Kripke port** ([actigraphy.ts](../src/services/actigraphy.ts)),
  applied retrospectively when the accelerometer contributed to a night. The
  activity-count mapping is documented as an approximation, so it refines stage
  labels but never makes a live safety decision.
- Health Connect write-back is implemented natively, opt-in, and deduplicated by
  session id.
- Text-to-speech narration was **removed rather than shipped**: Android WebView's
  `speechSynthesis` is either unavailable or falls back to the device's older
  formant voice, which sounded robotic. A future version can use a neural engine
  (Kokoro) or the native `TextToSpeech` API with a downloaded natural voice, but
  only if the output is good enough to use in bed.

---

## 4. Known limits

1. Breathing-rate estimation from a phone microphone is a **trend**, not a
   measurement. Ambient noise, fans and speaker bleed dominate the envelope.
2. Stage estimation is heuristic. It is not polysomnography and cannot detect
   apnoea.
3. Android may still delay or drop a wake-up if the OEM battery manager kills
   the app and the exact-alarm permission is denied. The in-app reliability check
   exists precisely because this cannot be solved in JavaScript.
4. Smart wake is a comfort feature. The evidence above does **not** show that it
   reduces sleep inertia.
