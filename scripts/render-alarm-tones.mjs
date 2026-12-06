/**
 * Encodes the alarm tones in `alarm_tones/` for the app.
 *
 * Each source track is used at full length (leading silence removed), faded
 * at both ends so the loop point is not abrupt, loudness-matched, and
 * written twice: to Android's res/raw (the native alarm) and to public/audio
 * (the in-app alarm and the preview in the Sound tab).
 *
 * AAC/M4A because MediaPlayer decodes it on every Android version.
 *
 * Run: node scripts/render-alarm-tones.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const ffmpeg = require('ffmpeg-static');

/** Profile id -> source file. Ids must match ALARM_VOICINGS in src/utils/audioEngine.ts. */
const TONES = {
  'stone-path': 'The_Stone_Path_s_Breath.mp3',
  'world-awakes': 'Before_the_World_Awakes.mp3',
  'seven-oclock-light': 'Seven_O_Clock_Light.mp3',
  'shadow-softens': 'Where_the_Shadow_Softens.mp3',
  'sunday-at-four': 'Sunday_at_Four.mp3',
  'keys-breathe': 'Where_The_Keys_Breathe.mp3',
  'weight-of-wood': 'The_Weight_of_Wood.mp3',
  'world-wakes-v2': 'Before_the_World_Wakes_v2.mp3',
};

const rawDir = path.resolve('android/app/src/main/res/raw');
const webDir = path.resolve('public/audio');
fs.mkdirSync(rawDir, { recursive: true });
fs.mkdirSync(webDir, { recursive: true });

// Only the tones listed above ship.
for (const file of fs.readdirSync(rawDir)) {
  if (file.startsWith('alarm_')) fs.unlinkSync(path.join(rawDir, file));
}

for (const [id, source] of Object.entries(TONES)) {
  const input = path.resolve('alarm_tones', source);
  const rawPath = path.join(rawDir, `alarm_${id.replace(/-/g, '_')}.m4a`);
  const filter = [
    'silenceremove=start_periods=1:start_threshold=-45dB',
    'afade=t=in:d=1.5',
    // Fade the last 3 s without knowing the length: reverse, fade in, reverse back.
    'areverse',
    'afade=t=in:d=3',
    'areverse',
    'loudnorm=I=-16:TP=-1.5',
  ].join(',');

  const result = spawnSync(
    ffmpeg,
    ['-y', '-i', input, '-af', filter, '-ac', '1', '-ar', '48000', '-c:a', 'aac', '-b:a', '64k', '-movflags', '+faststart', rawPath],
    { stdio: 'ignore' }
  );
  if (result.status !== 0) {
    console.error(`ffmpeg failed for ${source}`);
    process.exitCode = 1;
    continue;
  }
  fs.copyFileSync(rawPath, path.join(webDir, `alarm-${id}.m4a`));
  console.log(`${id}: ${Math.round(fs.statSync(rawPath).size / 1024)} kB`);
}
