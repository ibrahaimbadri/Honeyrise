# Honeyrise

A cycle-aligned sleep alarm. You tell it when you need to wake up; it works
backwards from your **own** ultradian cycle length to suggest bedtimes, wakes you
at the end of a cycle instead of the middle of deep sleep, and learns your
personal numbers from your own nights.

It runs as a React + Vite app, packaged for Android with Capacitor.

---

## What is honest about this build

This matters more than the feature list:

- **No seeded data.** A fresh install has zero nights, zero calibration history
  and no demo hypnogram. Charts appear when you have actually recorded something.
- **No invented sensor readings.** If the microphone cannot resolve a breathing
  rate, the UI shows `—`, not a plausible-looking number. There is an explicitly
  labelled Demo mode for exploring the UI, and demo data can never drive the
  alarm.
- **Not a medical device.** Stage estimates come from acoustic and motion
  heuristics. The app says so in onboarding, in the report export and in the
  trends view.
- **Smart wake is a preference, not a promise.** The research on waking in light
  sleep is mixed (a direct lab test found no inertia benefit), so the UI does not
  claim one. See [docs/SLEEP_ALARM_RESEARCH.md](docs/SLEEP_ALARM_RESEARCH.md).

## Features

**Alarm (the part that must work)**

- Android `AlarmManager.setAlarmClock()` backstop with a native ringing service
  (`STREAM_ALARM` / `USAGE_ALARM`), so the alarm fires with the screen locked and
  the app closed.
- Absolute-deadline scheduling persisted to storage, with catch-up if a tick was
  skipped, and a "missed" notification instead of waking you hours late.
- Weekday repeat, configurable snooze count, gradually escalating volume, and a
  reliability checklist (exact-alarm permission, battery exemption, notification
  permission, DND access, alarm volume) with a 10-second real test alarm.
- **Additional alarms** (up to 6) beyond the primary wake time — a weekend time, a
  backup, or a second shift. Each has its own time, repeat days, name and on/off.
  Android always holds the earliest upcoming alarm from the whole list as the
  OS-level backstop, so the single verified native path stays intact.
- Smart wake window: may fire **earlier** inside the window; can never fire later,
  and only for the primary alarm.

**Sound**

- Ten soundscapes (brown/pink noise, rain, thunderstorm, fireplace, singing bowl,
  surf, wind, binaural delta, and a **recorded CC0 bowl bell**) plus your own
  audio file.
- Sleep-onset auto-fade over 180 s; or fixed 15/30/45/60-minute timers.
- Melodic alarm voices with their energy in 1.3–2.6 kHz — the band a phone
  speaker can actually reproduce — with staged escalation until dismissed, plus
  the recorded bowl as a struck alternative.

**Body-clock prompts**

- Optional wind-down alert 45 minutes before the recommended bedtime, and an
  optional morning-light prompt two minutes after waking. Both are local
  notifications; neither claims to treat anything.

**Sleep tracking**

- Breathing rate from the acoustic amplitude envelope (autocorrelation over a
  90 s window, with a confidence value), bed movement from the accelerometer, or
  both.
- One-minute hypnogram with hysteresis and dwell so stages do not flicker;
  awakenings are representable; missed epochs are back-filled from the wall clock.
- Morning check-in: five-trial PVT (false starts and lapses handled properly)
  plus a subjective score.

**Calibration**

- Latency: exponential moving average (α = 0.2) of measured sleep onset.
- Cycle length: starts at 90 minutes and only learns from nights where a watch
  recorded heart rate for at least 80% of your sleep. It is fitted from the gaps
  between REM periods, weighted by confidence, and can move either way between
  60 and 130 minutes. A phone alone cannot detect REM reliably, so phone-only
  nights, and nights without a usable fit, hold it **steady**. You can always
  set it yourself.
- Already have sleep in Health Connect? If your watch's app writes sleep
  stages with REM, connecting Health Connect learns your cycle length from up
  to 30 days of that history straight away, then from each new night once.

**Reader**

- Dark matte palette, paper-grain overlay, tap-to-turn pages, progressive dimming
  over 15 minutes.
- EPUB / TXT / Markdown import (EPUB is unzipped and its spine is followed).

**Stage refinement and health integration**

- **Cole–Kripke** sleep/wake scoring ([actigraphy.ts](src/services/actigraphy.ts))
  re-scores each night's awakenings from activity counts once the session ends.
  It never drives the live alarm.
- **Health Connect** write-back (opt-in): one `SleepSessionRecord` per finished
  night, with stage blocks, keyed by the session id so a retry replaces rather
  than duplicates.

**Data ownership**

- Everything stays in local storage. Export/import as JSON, or erase everything,
  from the Trends tab.

## Supported watches

A watch is optional. There are two ways in:

- **Direct Bluetooth** (live all night, every 5 s): watches that speak IDO's
  Bluetooth protocol (service `0x0AF0`), the one behind NoiseFit. Only watches
  advertising that service appear in the pairing list.
- **Health Connect** (any brand): if your watch's app syncs heart rate to Health
  Connect, connect Health Connect in the Trends tab. Each time you open the app,
  nights from the last 3 days that have no watch data are re-scored with that
  heart rate. Watch apps often sync hours after you wake, so the re-score may
  come later in the day. It needs at least one reading a minute; watches that
  measure every 10 minutes are too sparse to stage sleep.

| Watch | Status |
|---|---|
| Noise "Active GPS" | ✅ Tested (Bluetooth) |
| Other Noise / IDO-based watches | ❓ Untested over Bluetooth; likely to pair, may need per-model tweaks |
| Other brands (Pixel Watch, Galaxy Watch, Fitbit, Amazfit, …) | ❓ Health Connect only, untested |

**Tried another watch?** Open an issue with the model name, whether it showed
up in the pairing list, and whether heart rate and steps synced. Success or
failure both help.

Notes for contributors:
- The protocol is documented in [research/watch/PROTOCOL.md](research/watch/PROTOCOL.md);
  the driver is [src/services/idoWatch.ts](src/services/idoWatch.ts).
- Close NoiseFit (force-stop) before syncing: the watch talks to one app at a time.
- The app only requests *today's* tables, which the watch re-sends every time.
  History tables are served **once**: if this app takes them, NoiseFit never
  gets them. Keep it that way unless the user opts in.

## Run it

```bash
npm install
npm run dev        # http://localhost:3000
```

## Verify it

```bash
npm run lint       # tsc --noEmit (verbatimModuleSyntax + strict-ish config)
npm test           # node --test, no bundler needed
```

Each test file also runs on its own, e.g. `node src/utils/sleepMath.test.ts`.
Relative imports carry explicit `.ts` extensions so the suite runs under plain
Node type-stripping.

## Build for Android

```bash
npm run build          # node scripts/build.mjs -> dist/
npx cap sync android
cd android && ./gradlew assembleDebug
```

The APK lands at `android/app/build/outputs/apk/debug/app-debug.apk`.
`minSdkVersion` is **28** (Android 9), required by Health Connect; `targetSdk` is 36.

The native layer (`android/app/src/main/java/com/somnacycle/app/`) contains:

| File | Role |
| --- | --- |
| `SomnaAlarmScheduler` | `setAlarmClock` / `setAndAllowWhileIdle`, persists the trigger time |
| `SomnaAlarmReceiver` | fires the alarm, restores it after reboot / app update |
| `SomnaAlarmService` | `mediaPlayback` foreground service that actually rings and vibrates |
| `SomnaAlarmState` | hands a cold-start alarm launch to the WebView |
| `SomnaNotificationHelper` | notification channels and scheduled notifications |
| `SomnaNativeBridgePlugin` | the bridge used by `src/services/nativeBackgroundService.ts` |
| `SomnaForegroundService` | ongoing "tracking" notification + partial wake lock |
| `SomnaHealthConnectPlugin` | writes finished nights to Health Connect |

## Where things live

```
src/
  services/
    alarmService.ts          absolute-deadline scheduler + native backstop
    sensorEngine.ts          real acoustic/actimetry DSP, honest availability
    sleepStageEngine.ts      epoch state machine, dwell, wall-clock backfill
    calibrationService.ts    the only writer of calibration state
    storageService.ts        versioned persistence, quota handling, export/import
    insights.ts              sleep debt, consistency, cycle summaries
    nativeBackgroundService.ts  typed Capacitor bridge
    pvt.ts                   reaction-test scoring
    hapticEngine.ts          native vibration with amplitudes
  utils/
    sleepMath.ts             bedtime formula, cycle fitting, calibration maths
    sensorMath.ts            stage classification, EMAs, summaries
    audioEngine.ts           the single audio engine (soundscapes + alarm)
    bookParser.ts            TXT/MD/EPUB (ZIP + DecompressionStream) import
  components/                Planner, Reader, Sound, Calibrate, Trends, WakeGate
```

## What changed from the previous version

- Removed two parallel nightstand implementations, two audio engines, two
  calibration models and two bedtime calculators.
- Fixed a first-launch recursion in the storage layer (thousands of nested calls
  and redundant writes) and removed all seeded "demo" history.
- Fixed the alarm being missable (one-minute-wide deadline), the alarm stopping
  itself after its ramp, and sleep-sound volume being able to mute the alarm.
- Fixed UTC time showing on charts and reports, the frozen nightstand clock,
  broken EPUB import, and permissions being reported as granted when denied.
- Replaced `navigator.vibrate` with the native vibration API.

## Licence

Code: [MIT](LICENSE).

Bundled assets:
- `bowl-bell-e2.ogg`: [Bowl Bell — E2 by bassimat](https://freesound.org/people/bassimat/sounds/857882/), CC0 1.0.
- Alarm tones (`public/audio/alarm-*.m4a`, `android/app/src/main/res/raw/alarm_*.m4a`): generated with Google Gemini. Free to use and redistribute with this project.
- Fonts (DM Sans, JetBrains Mono, Literata): SIL Open Font License 1.1.

The sleep model is trained on the [PhysioNet Challenge 2018](https://physionet.org/content/challenge-2018/1.0.0/)
dataset (Open Data Commons Attribution v1.0). The data is not included; fetch it
with `research/sleep_model/fetch.py`.

`research/watch/PROTOCOL.md` documents the Bluetooth protocol of the Noise
"Active GPS" watch for interoperability. This project is not affiliated with or
endorsed by Noise or IDO.

See [docs/SLEEP_ALARM_RESEARCH.md](docs/SLEEP_ALARM_RESEARCH.md) before adding recorded audio.
