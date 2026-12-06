/**
 * Direct Bluetooth link to an IDO watch (Noise Active GPS). Android only.
 *
 * Only one app should talk to the watch at a time: force-stop NoiseFit first.
 * Only "today" tables are requested; the watch re-sends those in full every time, so this never
 * consumes history that NoiseFit has not fetched yet.
 * Every reply is logged with a "[watch]" prefix so it can be read with `adb logcat`.
 */
import { BleClient } from '@capacitor-community/bluetooth-le';
import {
  FrameAssembler, IDO_NOTIFY, IDO_SERVICE, IDO_WRITE, LIVE_REQUEST,
  healthRequest, hrModeRequest, nextHeartRate, parseHealthReply, parseHeartRate, parseHrModeReply, parseLive, parseStepDay, toHex,
} from './idoWatch.ts';
import type { HealthKind, HealthReply, HeartRateSample, HeartRateTable, LiveData, StepDay } from './idoWatch.ts';

const DEVICE_KEY = 'honeyrise.watch.deviceId';
const REPLY_TIMEOUT_MS = 10_000;
const log = (...a: unknown[]) => console.log('[watch]', ...a);

export interface WatchSyncResult {
  deviceName: string;
  steps: StepDay | null;
  heartRate: HeartRateSample[];
  live: LiveData | null;
  /** Raw head | items per kind, kept while the formats are still being confirmed. */
  raw: Partial<Record<HealthKind | 'live', string>>;
}

export function forgetWatch(): void {
  try { localStorage.removeItem(DEVICE_KEY); } catch { /* storage blocked: nothing to forget */ }
}

async function pickDevice(onStatus: (s: string) => void, allowPicker: boolean): Promise<{ id: string; name: string }> {
  await BleClient.initialize({ androidNeverForLocation: true });
  let id: string | null = null;
  try { id = localStorage.getItem(DEVICE_KEY); } catch { /* ask below */ }
  if (id) return { id, name: 'watch' };
  if (!allowPicker) throw new Error('no watch paired yet');
  onStatus('Pick your watch');
  const device = await BleClient.requestDevice({ services: [IDO_SERVICE] });
  try { localStorage.setItem(DEVICE_KEY, device.deviceId); } catch { /* ask again next time */ }
  return { id: device.deviceId, name: device.name ?? 'watch' };
}

export type WatchLink = Awaited<ReturnType<typeof openLink>>;

/** One open connection. `read()` pulls live data plus today's steps and heart rate. */
export async function openLink(onStatus: (s: string) => void, onDrop: () => void, allowPicker = true) {
  const { id, name } = await pickDevice(onStatus, allowPicker);
  const asm = new FrameAssembler();
  const waiting = new Map<number, (frame: Uint8Array) => void>();
  let liveWaiter: ((p: Uint8Array) => void) | null = null;
  let lastPacketAt = 0;

  const onPacket = (v: DataView) => {
    const packet = new Uint8Array(v.buffer, v.byteOffset, v.byteLength).slice();
    lastPacketAt = Date.now();
    if (packet[0] === 0x02 && packet[1] === 0xa0) return liveWaiter?.(packet);
    const frame = asm.push(packet);
    if (!frame || frame.length < 11) return;
    const seq = frame[9] | (frame[10] << 8);
    log('rx', seq, toHex(frame));
    waiting.get(seq)?.(frame);
  };

  const write = (bytes: Uint8Array) => BleClient.write(id, IDO_SERVICE, IDO_WRITE, new DataView(bytes.buffer));
  // Times out only after REPLY_TIMEOUT_MS of silence: a big table on a slow link can take 15+ s but keeps packets coming
  // (2026-11-23: the same 6.8 KB heart-rate table took 0.9 s on one connection and ~16 s on the next).
  const withTimeout = <T>(what: string, run: (done: (v: T) => void, fail: (e: unknown) => void) => void, cleanup: () => void) =>
    new Promise<T>((resolve, reject) => {
      const startedAt = Date.now();
      let timer: ReturnType<typeof setTimeout>;
      const arm = (ms: number) => {
        timer = setTimeout(() => {
          const quietFor = Date.now() - Math.max(startedAt, lastPacketAt);
          if (quietFor < REPLY_TIMEOUT_MS) return arm(REPLY_TIMEOUT_MS - quietFor); // still receiving: keep waiting
          cleanup();
          reject(new Error(`watch did not answer (${what})`));
        }, ms);
      };
      arm(REPLY_TIMEOUT_MS);
      run((v) => { clearTimeout(timer); cleanup(); resolve(v); }, (e) => { clearTimeout(timer); cleanup(); reject(e); });
    });

  let seq = 0x100 + Math.floor(Math.random() * 0x100);
  const send = (what: string, build: (s: number) => Uint8Array) => {
    const s = seq++;
    return withTimeout<Uint8Array>(what, (done, fail) => {
      waiting.set(s, done);
      write(build(s)).catch(fail);
    }, () => waiting.delete(s));
  };
  const ask = async (kind: HealthKind, stop: boolean, offset = 0): Promise<HealthReply> => {
    const reply = parseHealthReply(await send(kind, (s) => healthRequest(s, kind, { stop, today: true, offset })));
    if (!reply) throw new Error(`unreadable reply (${kind})`);
    return reply;
  };
  /** 'realtime' = the watch measures every `intervalSec` (NoiseFit's "Real time monitoring" is 5 s); 'auto' = NoiseFit's default. */
  const setHeartRateMode = async (mode: 'auto' | 'realtime', intervalSec = 5) => {
    const r = parseHrModeReply(await send('heart-rate mode', (s) => hrModeRequest(s, mode, undefined, intervalSec)));
    log('hr mode', mode, intervalSec, JSON.stringify(r));
    return r;
  };
  const askLive = () => withTimeout<Uint8Array>('live', (done, fail) => {
    liveWaiter = done;
    write(LIVE_REQUEST).catch(fail);
  }, () => { liveWaiter = null; });

  onStatus('Connecting…');
  await BleClient.connect(id, () => { log('disconnected'); onDrop(); });
  for (const c of IDO_NOTIFY) await BleClient.startNotifications(id, IDO_SERVICE, c, onPacket);
  log('connected', id);
  onStatus(`Connected to ${name}`);

  const read = async (): Promise<WatchSyncResult> => {
    const result: WatchSyncResult = { deviceName: name, steps: null, heartRate: [], live: null, raw: {} };
    try {
      const p = await askLive();
      result.raw.live = toHex(p);
      result.live = parseLive(p);
    } catch (e) {
      log('live failed', String(e)); // not fatal: stored tables still work without it
    }
    for (const kind of ['steps', 'hr'] as const) {
      const reply = await ask(kind, false);
      result.raw[kind] = toHex(reply.head) + ' | ' + toHex(reply.items);
      if (kind === 'steps') result.steps = parseStepDay(reply);
      if (kind === 'hr') result.heartRate = parseHeartRate(reply)?.samples ?? [];
      await ask(kind, true);
    }
    log('read', JSON.stringify({ live: result.live, rawLive: result.raw.live, steps: result.steps?.totalSteps, hrCount: result.heartRate.length, hrLast: result.heartRate.slice(-4) }));
    return result;
  };

  const readLive = async () => parseLive(await askLive());

  /** Only the heart-rate items stored since `from` (all of today's when omitted or when the day rolled over). */
  const readHeartRate = async (from?: HeartRateTable): Promise<HeartRateTable | null> => {
    const fetch = async (offset: number) => {
      const reply = await ask('hr', false, offset);
      await ask('hr', true);
      return reply;
    };
    const { table, restart } = nextHeartRate(await fetch(from?.items ?? 0), from);
    // After midnight the watch starts a new table; the old offset means nothing there, so fetch it whole.
    if (restart) return parseHeartRate(await fetch(0));
    return table;
  };

  return { name, read, readLive, readHeartRate, setHeartRateMode, close: () => BleClient.disconnect(id).catch(() => {}) };
}

export async function syncWatch(onStatus: (s: string) => void = () => {}): Promise<WatchSyncResult> {
  const link = await openLink(onStatus, () => onStatus('Disconnected from the watch'));
  try {
    const result = await link.read();
    onStatus('Synced');
    return result;
  } finally {
    await link.close();
  }
}
