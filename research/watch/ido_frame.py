"""Build IDO v3 health-sync frames (Noise Active GPS). Verified against frames NoiseFit sent on 2026-11-22.

Frame: 33 | DA AD DA AD 01 | len u16 | cmd u16 | seq u16 | body | crc16
  len  = byte count from DA..end of body (excludes leading 0x33 and the crc)
  crc  = CRC-16/CCITT-FALSE over everything after 0x33, little-endian
Health sync: cmd 0x0004, body = op (00 start / 01 stop), type, is_today, offset u16
  types: 1 spo2, 2 stress, 3 heart rate, 4 activity, 5 gps, 6 swim, 7 sleep, 8 daily steps (15-min buckets)
"""
import struct

HEALTH = {"spo2": 1, "stress": 2, "hr": 3, "activity": 4, "gps": 5, "swim": 6, "sleep": 7, "steps": 8}


def crc16(data, c=0xFFFF):
    for b in data:
        c ^= b << 8
        for _ in range(8):
            c = ((c << 1) ^ 0x1021 if c & 0x8000 else c << 1) & 0xFFFF
    return c


def frame(cmd, seq, body):
    inner = b"\xDA\xAD\xDA\xAD\x01" + struct.pack("<HHH", 11 + len(body), cmd, seq) + body
    return b"\x33" + inner + struct.pack("<H", crc16(inner))


def health(seq, kind, stop=False, today=False, offset=0):
    return frame(0x0004, seq, struct.pack("<BBBH", int(stop), HEALTH[kind], int(today), offset))


if __name__ == "__main__":  # captured from NoiseFit
    assert health(0x0B, "activity", stop=True).hex(" ") == "33 da ad da ad 01 10 00 04 00 0b 00 01 04 00 00 00 53 d2"
    assert health(0x12, "steps", today=True, offset=0x58).hex(" ") == "33 da ad da ad 01 10 00 04 00 12 00 00 08 01 58 00 a1 9b"
    assert health(0x06, "spo2", today=True).hex(" ") == "33 da ad da ad 01 10 00 04 00 06 00 00 01 01 00 00 7d 19"
    print("frames ok")
