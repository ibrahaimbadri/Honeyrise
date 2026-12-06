/**
 * IDO watch protocol (Noise "Active GPS" and other NoiseFit/VeryFit watches), pure byte handling.
 *
 * Decoded from NoiseFit's own logcat on 2026-11-22 (see research/watch/). Every notification starts with
 * 0x33; the first one of a reply carries the frame header:
 *   33 | DA AD DA AD 01 | len u16 | cmd u16 | seq u16 | body... | crc16 (single-packet frames only)
 * len counts the bytes after each packet's leading 0x33. CRC is CRC-16/CCITT-FALSE, little-endian.
 */

export const IDO_SERVICE = '00000af0-0000-1000-8000-00805f9b34fb';
export const IDO_WRITE = '00000af6-0000-1000-8000-00805f9b34fb';
export const IDO_NOTIFY = ['00000af7-0000-1000-8000-00805f9b34fb', '00000af2-0000-1000-8000-00805f9b34fb'];

export const HEALTH_TYPE = { spo2: 1, stress: 2, hr: 3, activity: 4, gps: 5, swim: 6, sleep: 7, steps: 8 } as const;
export type HealthKind = keyof typeof HEALTH_TYPE;

const MAGIC = [0xda, 0xad, 0xda, 0xad, 0x01];
const CMD_HEALTH = 0x0004;

export function crc16(data: Uint8Array): number {
  let c = 0xffff;
  for (const b of data) {
    c ^= b << 8;
    for (let i = 0; i < 8; i++) c = c & 0x8000 ? ((c << 1) ^ 0x1021) & 0xffff : (c << 1) & 0xffff;
  }
  return c;
}

export function buildFrame(cmd: number, seq: number, body: number[]): Uint8Array {
  const len = 11 + body.length;
  const inner = Uint8Array.from([...MAGIC, len & 0xff, len >> 8, cmd & 0xff, cmd >> 8, seq & 0xff, (seq >> 8) & 0xff, ...body]);
  const crc = crc16(inner);
  return Uint8Array.from([0x33, ...inner, crc & 0xff, crc >> 8]);
}

/** Start (or stop) a health-data transfer. `today` asks for today's table, which the watch re-sends in full. */
export function healthRequest(seq: number, kind: HealthKind, opts: { stop?: boolean; today?: boolean; offset?: number } = {}): Uint8Array {
  const offset = opts.offset ?? 0;
  return buildFrame(CMD_HEALTH, seq, [opts.stop ? 1 : 0, HEALTH_TYPE[kind], opts.today ? 1 : 0, offset & 0xff, offset >> 8]);
}

/** Collects notifications into whole frames. push() returns a finished frame (without per-packet 0x33s) or null. */
export class FrameAssembler {
  private buf: number[] = [];
  private need = 0;

  push(packet: Uint8Array): Uint8Array | null {
    if (packet.length < 2 || packet[0] !== 0x33) return null;
    const isStart = MAGIC.every((b, i) => packet[1 + i] === b);
    if (isStart) {
      this.buf = [];
      this.need = packet[6] | (packet[7] << 8);
    } else if (!this.need) {
      return null; // stray continuation
    }
    for (let i = 1; i < packet.length; i++) this.buf.push(packet[i]);
    if (this.buf.length < this.need) return null;
    const out = Uint8Array.from(this.buf);
    this.buf = [];
    this.need = 0;
    return out;
  }
}

export interface HealthReply {
  cmd: number;
  seq: number;
  stop: boolean;
  type: number;
  itemCount: number;
  head: Uint8Array;
  items: Uint8Array;
}

/** Splits a reassembled frame (as returned by FrameAssembler) into header, per-type head and items. */
export function parseHealthReply(f: Uint8Array): HealthReply | null {
  if (f.length < 25) return null;
  const u16 = (o: number) => f[o] | (f[o + 1] << 8);
  const headSize = u16(18);
  const dataSize = u16(20);
  const headStart = 25; // magic(5) len cmd seq(6) op type today(3) offset count head data sizes(8) reserved(3)
  return {
    cmd: u16(7),
    seq: u16(9),
    stop: f[11] === 1,
    type: f[12],
    itemCount: u16(16),
    head: f.slice(headStart, headStart + headSize),
    items: f.slice(headStart + headSize, headStart + headSize + dataSize),
  };
}

export interface StepDay {
  date: string; // YYYY-MM-DD, watch-local
  minutesPerItem: number;
  totalSteps: number;
  /** One bucket per `minutesPerItem`, starting at local midnight. */
  buckets: Array<{ steps: number; distanceM: number; activeKcal: number; restKcal: number }>;
}

/** Type 8 ("sport" in the SDK): today's activity in fixed buckets. Layout verified against NoiseFit's JSON, 90/90 items. */
export function parseStepDay(r: HealthReply): StepDay | null {
  if (r.type !== HEALTH_TYPE.steps || r.stop || r.head.length < 11) return null;
  const h = r.head;
  const pad = (n: number) => String(n).padStart(2, '0');
  const buckets = [];
  for (let o = 0; o + 10 <= r.items.length; o += 10) {
    const v = new DataView(r.items.buffer, r.items.byteOffset + o, 10);
    // mode u8, steps u16, active_time u8, activity kcal u16, distance m u16, rest kcal u16
    buckets.push({ steps: v.getUint16(1, true), activeKcal: v.getUint16(4, true), distanceM: v.getUint16(6, true), restKcal: v.getUint16(8, true) });
  }
  return {
    date: `${h[1] | (h[2] << 8)}-${pad(h[3])}-${pad(h[4])}`,
    minutesPerItem: h[7],
    totalSteps: h[8] | (h[9] << 8),
    buckets,
  };
}

export interface HeartRateSample {
  /** Seconds since local midnight. */
  second: number;
  bpm: number;
}

/**
 * Type 3: today's stored heart rate. Head carries the first sample's time (u32 seconds since midnight) and
 * the HR zone thresholds; each item is (gap u8, bpm u8). Verified on 3 readings against NoiseFit and the watch's monitor.
 */
export interface HeartRateTable {
  /** Watch-local day the table belongs to, YYYY-MM-DD. */
  date: string;
  samples: HeartRateSample[];
  /** Items consumed so far (filler included): the offset for the next incremental request. */
  items: number;
  /** Time of the last item, needed to continue the gap chain from that offset. */
  endSecond: number;
}

/**
 * Type 3: today's stored heart rate. Head carries the first sample's time (u32 seconds since midnight) and
 * the HR zone thresholds; each item is (gap u8, bpm u8). Verified on 3 readings against NoiseFit and the watch's monitor.
 * Pass `from` (the previous table) when the request used offset = from.items, to continue its gap chain.
 */
export function parseHeartRate(r: HealthReply, from?: HeartRateTable): HeartRateTable | null {
  if (r.type !== HEALTH_TYPE.hr || r.stop || r.head.length < 9) return null;
  const h = r.head;
  // head: year u16, month, day, first-sample time u32 (unlike steps, no leading version byte)
  const pad = (n: number) => String(n).padStart(2, '0');
  const date = `${h[0] | (h[1] << 8)}-${pad(h[2])}-${pad(h[3])}`;
  const continuing = from && from.date === date;
  let second = continuing ? from.endSecond : (h[4] | (h[5] << 8) | (h[6] << 16)) + h[7] * 0x1000000;
  const samples: HeartRateSample[] = [];
  for (let o = 0; o + 2 <= r.items.length; o += 2) {
    second += r.items[o]; // gap in seconds since the previous item; (ff, 00) items only bridge gaps over 255 s
    if (r.items[o + 1]) samples.push({ second, bpm: r.items[o + 1] });
  }
  return { date, samples, items: (continuing ? from.items : 0) + r.items.length / 2, endSecond: second };
}

/**
 * Applies an offset reply to the previous table. `restart` = the day rolled over, so the caller must fetch from offset 0.
 * A reply with no new items has an all-zero head (no date): that means "nothing new", not a new day.
 */
export function nextHeartRate(r: HealthReply, from?: HeartRateTable): { table: HeartRateTable | null; restart: boolean } {
  if (from && r.itemCount === 0) return { table: { ...from, samples: [] }, restart: false };
  const table = parseHeartRate(r, from);
  return { table, restart: Boolean(table && from && table.date !== from.date) };
}

/**
 * Heart-rate measuring mode (cmd 0x0009), all day 00:00-23:59. Captured from NoiseFit's two options:
 * "Automatic measurement" sends mode 0xBB (watch stores 0xCC / 300 s); "Real time monitoring" sends 0xCC / 5 s.
 * Body: updateTime u32 (unix s), mode, hasTimeRange, start h:m, end h:m, interval u16 (s).
 */
export function hrModeRequest(
  seq: number,
  mode: 'auto' | 'realtime',
  unixSeconds = Math.floor(Date.now() / 1000),
  /** Seconds between readings in 'realtime' (0xCC) mode. 5 is NoiseFit's; 60/180/300/600/900/1800 are documented for other IDO watches. */
  intervalSec = 5,
): Uint8Array {
  const t = unixSeconds >>> 0;
  const interval = mode === 'realtime' ? intervalSec : 0;
  return buildFrame(0x0009, seq, [t & 0xff, (t >> 8) & 0xff, (t >> 16) & 0xff, t >>> 24, mode === 'realtime' ? 0xcc : 0xbb, 1, 0, 0, 23, 59, interval & 0xff, interval >> 8]);
}

/** The watch's answer to hrModeRequest (frame without 0x33): measuring interval in seconds. */
export function parseHrModeReply(f: Uint8Array): { mode: number; intervalSec: number } | null {
  if (f.length < 23 || f[7] !== 0x09) return null;
  return { mode: f[15], intervalSec: f[21] | (f[22] << 8) };
}

/** Legacy commands are [cmd, key, data...] zero-padded to 20 bytes, written to 0AF6, answered on 0AF7. */
export const legacyFrame = (bytes: number[]) => Uint8Array.from([...bytes, ...new Array(20 - bytes.length).fill(0)]);

/** "Get live data" (02 A0). The watch advertises realtimeData = true. */
export const LIVE_REQUEST = legacyFrame([0x02, 0xa0]);


export interface LiveData { steps: number; kcal: number; distanceM: number; activeMin: number; bpm: number }

/** ponytail: layout from the IDO ID205L write-up, not yet confirmed on this watch; raw bytes are logged alongside. */
export function parseLive(p: Uint8Array): LiveData | null {
  if (p.length < 19 || p[0] !== 0x02 || p[1] !== 0xa0) return null;
  const v = new DataView(p.buffer, p.byteOffset, p.byteLength);
  return { steps: v.getUint32(2, true), kcal: v.getUint32(6, true), distanceM: v.getUint32(10, true), activeMin: v.getUint32(14, true), bpm: p[18] };
}

export const toHex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join(' ');
