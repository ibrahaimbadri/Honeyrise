# Project Specification: Contactless Smart Sleep-Cycle Alarm & Sleep-Aid App

## 1. Executive Summary & Core Product Vision
This project is a **wearable-free, cross-platform sleep optimization application** (Web/PWA + iOS/Android) designed to eliminate **sleep inertia** (morning grogginess caused by waking during deep slow-wave sleep). 

While popular advice assumes a static $90\text{-minute}$ sleep cycle, clinical polysomnography shows that human ultradian sleep cycles vary between $70\text{ minutes}$ and $120\text{ minutes}$ across individuals and fluctuate throughout the night. Furthermore, many users dislike wearing smartwatches to bed. This application solves both problems through:
1. **Contactless Nightstand & Mattress Sensing:** Using active ultrasonic sonar, passive on-device acoustic analysis, and optional mattress actigraphy.
2. **Personal Cycle Calibration:** Combining automatic sleep-onset detection with a 15-second morning alertness check to mathematically converge on each user's true cycle duration and optimal total sleep time.
3. **Reverse Bedtime Calculator:** Calculating exact bedtimes and wind-down windows from a target wake time (e.g., $6:30\text{ AM}$).
4. **Adaptive Sleep Soundscapes & Cortisol-Safe Wake Alarms:** Procedural audio generation that fades out upon sleep onset and ramps up logarithmically during a light-sleep wake window.
5. **Dark Matte E-Ink Pre-Sleep Reader:** A melatonin-safe, zero-glare reading environment engineered to reduce stress and induce sleepiness faster than traditional relaxation exercises.

---

## 2. Core Feature Specifications

### 2.1 Contactless Sleep Tracking & Stage Detection (Zero Wearables)
All sensor processing must run **100% locally on-device** to guarantee privacy (no raw audio is ever recorded to disk or transmitted to a server).

* **Mode A: Active Ultrasonic Sonar (Nightstand Mode)**
  * **Mechanism:** Emit an inaudible continuous-wave or frequency-modulated continuous-wave (FMCW) ultrasonic signal between $18\text{ kHz}$ and $22\text{ kHz}$ from the smartphone speaker at a safe low volume ($\le 50\text{ dB}$).
  * **Signal Processing:** Capture the reflected acoustic waves via the microphone and apply a Fast Fourier Transform (FFT) / phase-shift analysis to measure chest wall displacement ($12\text{–}20\text{ breaths per minute}$) and gross body movements within a $0.5\text{ m}$ to $1.5\text{ m}$ radius.
* **Mode B: Passive Acoustic Analysis (Nightstand Mode)**
  * **Mechanism:** Analyze $1\text{-second}$ to $5\text{-second}$ rolling audio buffers using a lightweight on-device audio spectrogram classifier.
  * **Stage Classification Heuristics:**
    * **Wake / Sleep Latency:** Irregular movement, high-frequency rustling, ambient interaction.
    * **Light Sleep (N1/N2):** Mild periodic sheet rustling, moderate breathing variability.
    * **Deep Slow-Wave Sleep (N3):** Highly rhythmic, slow, low-variance respiration; complete absence of physical tossing.
    * **REM Sleep:** Irregular respiration rate paired with muscle atonia (absence of large body movements).
* **Mode C: Mattress Actigraphy (Fallback / Battery-Saver Mode)**
  * **Mechanism:** Sample the device's tri-axial accelerometer ($a_x, a_y, a_z$) at $25\text{–}50\text{ Hz}$ when placed on the corner of the mattress.
  * **Metric:** Compute rolling vector magnitude variance:
    $$\sigma^2_a = \frac{1}{W} \sum_{i=1}^{W} \left( \sqrt{a_{x,i}^2 + a_{y,i}^2 + a_{z,i}^2} - \bar{a} \right)^2$$

---

### 2.2 Personal Cycle Calibration & Reverse Bedtime Calculator

#### Reverse Bedtime Formula
For a user targeting a specific wake time $T_{\text{wake}}$ (e.g., $6:30\text{ AM}$), the recommended bedtime $T_{\text{bed}}$ for $N \in \{4, 5, 6\}$ complete cycles is calculated as:

$$T_{\text{bed}}(N) = T_{\text{wake}} - (N \times C_{\text{personal}}) - L_{\text{onset}}$$

* **Default Parameters (Cold Start):**
  * Personal cycle length: $C_{\text{personal}} = 90\text{ minutes}$
  * Sleep onset latency: $L_{\text{onset}} = 15\text{ minutes}$
* **Dynamic Example ($6:30\text{ AM}$ Target):**
  * Once calibrated to $C_{\text{personal}} = 88\text{ min}$ and $L_{\text{onset}} = 14\text{ min}$:
    * $5\text{ Cycles}$ ($7\text{ hr } 20\text{ min}$ sleep): Bedtime = $10:56\text{ PM}$
    * $4\text{ Cycles}$ ($5\text{ hr } 52\text{ min}$ sleep): Bedtime = $12:24\text{ AM}$
* **Wind-Down Alert:** Push notification triggered at $T_{\text{bed}}(N_{\text{optimal}}) - 45\text{ minutes}$ prompting the user to dim lights and open the Dark Matte E-Ink Reader.

#### Iterative Calibration Loop (14–21 Day Convergence)
1. **Automatic Sleep Onset ($t_{\text{onset}}$):** Recorded when acoustic/sonar tracking detects $10\text{ consecutive minutes}$ of steady N1/N2 respiration without gross movement.
   $$L_{\text{measured}} = t_{\text{onset}} - t_{\text{bed}}$$
2. **Morning Alertness Check:** Upon dismissing the alarm at $t_{\text{wake}}$, the user completes:
   * A $1\text{–}5$ subjective alertness rating ($S_{\text{alert}}$).
   * An optional $15\text{-second}$ Psychomotor Vigilance Task (PVT reaction-time tap test, measuring mean reaction latency $\bar{R}_{\text{ms}}$).
3. **Parameter Update Rule:** Update $L_{\text{onset}}$ via an Exponential Moving Average ($\alpha = 0.2$):
   $$L_{\text{onset}}^{(k+1)} = (1 - \alpha) L_{\text{onset}}^{(k)} + \alpha L_{\text{measured}}^{(k)}$$
   Estimate $C_{\text{personal}}$ by fitting observed inter-trough movement/respiration cycles from the overnight hypnogram weighted by sessions where $S_{\text{alert}} \ge 4$ and $\bar{R}_{\text{ms}}$ is in the user's top quartile.

---

### 2.3 Adaptive Sleep Soundscapes & Cortisol-Safe Wake Window

#### Adaptive Sleep-Aid Audio
* **Procedural Synthesis:** Generate loop-free Pink Noise ($-3\text{ dB/octave}$ power spectral density), Brown Noise ($-6\text{ dB/octave}$), and filtered binaural rain using Web Audio API `AudioWorklet` nodes.
* **Auto-Fade on Sleep Onset:** Once $t_{\text{onset}}$ is detected by the sensor pipeline, automatically ramp master gain $G(t)$ to $0$ over $180\text{ seconds}$:
  $$G(t) = G_0 \cdot \left(1 - \frac{t - t_{\text{onset}}}{180}\right) \quad \text{for } t \in [t_{\text{onset}}, t_{\text{onset}} + 180]$$

#### Smart Wake Window & Progressive Alarm
* **Dynamic Wake Window:** Opens at $[T_{\text{wake}} - W, T_{\text{wake}}]$ where $W \in [20, 30]\text{ minutes}$.
* **Trigger Condition:** Immediately trigger the alarm inside the window when the classifier detects a transition from Deep/REM into Light Sleep. If no transition occurs, trigger at $T_{\text{wake}}$ sharp.
* **Cortisol-Safe Logarithmic Ramp:** Avoid jarring square-wave beeps. Synthesize warm harmonic tones centered between $400\text{ Hz}$ and $800\text{ Hz}$ (Tibetan singing bowls, soft marimba, filtered dawn birdsong) with a $3\text{-to-}5\text{-minute}$ exponential volume curve that matches human logarithmic loudness perception:
  $$V(t) = V_{\text{min}} \cdot \left(\frac{V_{\text{max}}}{V_{\text{min}}}\right)^{\frac{t}{T_{\text{ramp}}}}$$

---

### 2.4 Pre-Sleep "Dark Matte E-Ink" Reader

#### Scientific Foundation
* **Oxford University Study (2002):** Engaging, low-stress mental imagery helps subjects fall asleep $20\text{ minutes}$ faster than monotonous "counting sheep," which fails to occupy working memory against anxious thoughts.
* **University of Sussex Study (2009):** Reading for $6\text{ minutes}$ reduces stress levels by $68\%$, lowering heart rate and muscle tension faster than music ($61\%$) or tea ($54\%$).
* **Harvard Medical School Study (2015):** Standard backlit screens emit short-wavelength blue/green light ($450\text{–}495\text{ nm}$) that suppresses melatonin by $55\%$. Because true E-Ink displays are reflective rather than emissive, simulating a bright white E-Ink page on an OLED phone would act as a bright room lamp. Therefore, the app implements an **Inverted Dark Matte E-Ink Shader**.

#### Visual & UX Shader Specifications
* **Color Palette (OLED Melatonin-Safe):**
  * Background Canvas: Ultra-Dark Espresso (`#0D0B09`) — keeps $>90\%$ of OLED subpixels near zero emission while preventing high-contrast black-smearing during eye movement.
  * Foreground Ink: Muted Warm Sand (`#A69680`) — eliminates blue wavelengths while avoiding the visual strain of pure monochromatic red text.
* **Matte Paper-Grain Overlay & Subpixel Diffusion:**
  * Render a full-screen fixed SVG overlay with `<feTurbulence type="fractalNoise" baseFrequency="0.85" numOctaves="3" />` at `opacity: 0.04` and `mix-blend-mode: overlay`.
  * Apply subtle ink feathering (`text-shadow: 0 0 0.35px rgba(166, 150, 128, 0.45); -webkit-font-smoothing: antialiased;`) to mimic ink absorption into matte paper fibers.
* **Typography & Interaction:**
  * Font Family: High-legibility book serifs (`Literata` or `Bookerly`), `font-size: 1.15rem`, `line-height: 1.75`, `letter-spacing: 0.015em`.
  * Discrete Pagination: Strictly **tap-to-turn pages** with zero animation flash; disable vertical scrolling to eliminate dopamine-driven "doom-scrolling" reflexes.
* **Progressive Contrast Fade (Eyelid Cue):**
  * Over a configurable $15\text{-minute}$ reading session, linearly step down the text opacity $\alpha_{\text{text}}$ from $1.0$ to $0.35$:
    $$\alpha_{\text{text}}(t) = \max\left(0.35, \; 1.0 - 0.65 \cdot \frac{t}{900}\right)$$
* **Content & Optional Audio Sync:**
  * Curated low-dopamine public-domain nature essays (e.g., John Muir, Gilbert White), gentle historical vignettes, and "Cognitive Shuffle" random gentle word/imagery streams.
  * Optional synchronized local Text-to-Speech (TTS) narrator so the user can close their eyes while the story continues and auto-fades upon sleep detection.

#### Reference CSS Implementation for the Dark Matte E-Ink Shader
```css
:root {
  --eink-bg: #0D0B09;
  --eink-ink: #A69680;
  --eink-ink-opacity: 1.0; /* Dynamically stepped down to 0.35 over 15 mins */
}

.dark-matte-eink-canvas {
  background-color: var(--eink-bg);
  color: color-mix(in srgb, var(--eink-ink) calc(var(--eink-ink-opacity) * 100%), transparent);
  font-family: 'Literata', 'Bookerly', Georgia, serif;
  font-size: 1.15rem;
  line-height: 1.75;
  letter-spacing: 0.015em;
  text-shadow: 0 0 0.35px rgba(166, 150, 128, 0.4);
  -webkit-font-smoothing: antialiased;
  user-select: none;
  overflow: hidden;
  position: relative;
}
```

---

## 3. Cross-Platform Technical Architecture

1. **Shared Web / PWA Core:**
   * **Framework:** React + TypeScript + Vite + Tailwind CSS.
   * **Audio Engine:** Web Audio API (`AudioContext`, `OscillatorNode`, `GainNode`, `BiquadFilterNode`, `AudioWorklet` for real-time noise synthesis and ultrasonic FFT sonar).
   * **On-Device ML Runtime:** `@huggingface/transformers` (Transformers.js with WebGPU / WASM ONNX runtime) or TensorFlow Lite Web for local audio classification.
   * **Storage:** `IndexedDB` (via Dexie.js) for storing nightly hypnograms, calibration history, and offline e-books.
2. **Native Mobile Wrapper (iOS & Android):**
   * **Bridge:** Capacitor (recommended for seamless Web Audio + DOM shader reuse) or React Native.
   * **Overnight Persistence:**
     * **iOS:** Configure `AVAudioSession` with category `.playAndRecord` and options `[.mixWithOthers, .defaultToSpeaker]` plus `UIBackgroundModes: ["audio"]` so iOS keeps the microphone and alarm scheduler alive all night.
     * **Android:** Run an explicit `ForegroundService` with `foregroundServiceType="microphone|mediaPlayback"`, acquire a `PARTIAL_WAKE_LOCK`, and schedule fallback hardware wake triggers via `AlarmManager.setAlarmClock()` (`USE_EXACT_ALARM`).

---

## 4. Open-Source Repositories & Hugging Face Ecosystem

The development agent should leverage the following verified open-source projects, models, and datasets rather than building ML classifiers or pagination engines from scratch.

### 4.1 Hugging Face Models & Datasets

| Resource ID | Type | Purpose in Project |
| :--- | :--- | :--- |
| **`Xenova/ast-finetuned-audioset-10-10-0.4593`** | Model (ONNX / Transformers.js) | Quantized browser/mobile-ready Audio Spectrogram Transformer (`model_q4.onnx` is $\sim 60\text{ MB}$). Classifies AudioSet classes including *Breathing*, *Snoring*, *Cough*, *Gasp*, and *Rustling* directly in JavaScript/TypeScript. |
| **`MIT/ast-finetuned-audioset-10-10-0.4593`** | Model (PyTorch / Safetensors) | Base PyTorch Audio Spectrogram Transformer for server-side fine-tuning or custom TFLite/CoreML export. |
| **`google/hear`** | Model (Health Acoustics) | Google's Health Acoustic Representations foundation model trained specifically on respiratory sounds (breathing, coughing, snorting) for high-accuracy nocturnal breathing state embeddings. |
| **`THU-PI-Sensing/DreamCatcher`** | Dataset | Nocturnal sleep audio classification dataset containing labeled inhalation/exhalation cycles, snoring, and sleep acoustic events. |
| **`maxF6YsK/non_speech_human_sounds`** | Dataset | Curated dataset of non-speech human sounds (*Breathing*, *Snoring*, *Yawning*, *Coughing*) ideal for training a lightweight $1\text{–}5\text{ MB}$ custom edge classifier. |
| **`onnx-community/Kokoro-82M-v1.0-ONNX`** | Model (TTS / ONNX) | Ultra-lightweight ($82\text{M}$ parameter) natural-sounding Text-to-Speech model that runs locally via ONNX/Transformers.js for the synchronized bedtime reader narrator. |

### 4.2 Open-Source GitHub Repositories

* **Audio & Sensor Sleep Tracking:**
  * **[`natgluons/ChronoSense`](https://github.com/natgluons/ChronoSense):** Open-source wearable-free sleep optimizer using nighttime audio spectrogram/MFCC analysis, chronotype profiling, adaptive wake/bedtime recommendations, and brown-noise playback feedback.
  * **[`AmbiqAI/sleepkit`](https://github.com/AmbiqAI/sleepkit):** Edge AI sleep-monitoring toolkit providing reference models and pipelines for real-time sleep bout detection, multi-stage sleep classification, and sleep apnea detection on low-power devices.
  * **[`OxWearables/asleep`](https://github.com/OxWearables/asleep):** Self-supervised machine learning sleep stage and total sleep duration classifier trained on $>1,000\text{ nights}$ of polysomnography + tri-axial accelerometer data (`x, y, z`), adaptable for the Mattress Actigraphy mode.
  * **[`ZubairShafi-dev/SnoreApp_`](https://github.com/ZubairShafi-dev/SnoreApp_):** Reference Android implementation using an on-device TensorFlow Lite (TFLite) audio model for continuous overnight background listening, snoring/breathing separation, and morning analytics.
  * **[`edgeimpulse/expert-projects` (Snoring Detection)](https://github.com/edgeimpulse/expert-projects/blob/main/audio-projects/snoring-detection-on-smartphone.md):** End-to-end reference pipeline for $1\text{-second}$ window nocturnal audio classification on mobile devices.
* **E-Book Pagination & Web Audio Synthesis:**
  * **[`johnfactotum/foliate-js`](https://github.com/johnfactotum/foliate-js):** Modern, modular, zero-dependency JavaScript e-book renderer supporting EPUB/MOBI with clean CSS custom property injection—ideal for applying the **Dark Matte E-Ink Shader** and discrete tap-to-turn pagination.
  * **[`Tonejs/Tone.js`](https://github.com/Tonejs/Tone.js):** Web Audio framework providing `Tone.Noise("pink" | "brown")`, `Tone.Filter`, and polyphonic harmonic synthesizers for the logarithmic progressive alarm and auto-fading sleep soundscapes.

---

## 5. Phased Implementation Roadmap for Coding Agent

### Phase 1: Interactive Web/PWA Core (Immediate Deliverable)
1. Scaffold a **React + TypeScript + Tailwind CSS** application.
2. Implement the **Reverse Bedtime Calculator UI** with target wake time input, personal cycle length slider ($70\text{–}120\text{ min}$), sleep latency input, and $4/5/6$ cycle cards with wind-down notifications.
3. Build the **Web Audio API Engine** featuring:
   * Procedural Pink/Brown noise generator with a configurable sleep-onset fade timer.
   * Cortisol-safe progressive alarm synthesizer ($400\text{–}800\text{ Hz}$ singing bowl / marimba harmonics with logarithmic volume ramp).
4. Build the **Dark Matte E-Ink Reader** view with the `#0D0B09` / `#A69680` palette, SVG fractal paper-grain overlay, tap-to-turn pagination, pre-loaded low-dopamine essays, and the $15\text{-minute}$ progressive contrast fade timer.
5. Build the **Morning Alertness & Calibration Modal** ($1\text{–}5$ rating + $15\text{-second}$ PVT reaction-time tap test) that updates `localStorage` / `IndexedDB` calibration parameters ($C_{\text{personal}}$, $L_{\text{onset}}$).

### Phase 2: Local Sensor Pipeline & Edge AI Integration
1. Integrate `@huggingface/transformers` with `Xenova/ast-finetuned-audioset-10-10-0.4593` (quantized `q4` ONNX) inside a Web Worker to classify $5\text{-second}$ microphone buffers locally into *Breathing*, *Snoring*, *Movement/Rustling*, and *Silence*.
2. Implement the **Ultrasonic Sonar Module** using an `OscillatorNode` at $19.5\text{ kHz}$ paired with an `AnalyserNode` (`fftSize = 4096`) to detect Doppler frequency shifts around the $19.5\text{ kHz}$ carrier bin for contactless respiration rate tracking.
3. Connect the real-time sleep-stage state machine to automatically trigger:
   * Soundscape $3\text{-minute}$ fade-out at $t_{\text{onset}}$.
   * Smart wake alarm inside the $[T_{\text{wake}} - 30\text{ min}, T_{\text{wake}}]$ light-sleep window.

### Phase 3: Native iOS & Android Packaging
1. Wrap the application using **Capacitor**.
2. Add native background audio session lock (iOS) and foreground microphone service + exact alarm scheduling (Android) to guarantee $100\%$ overnight reliability with the screen locked.