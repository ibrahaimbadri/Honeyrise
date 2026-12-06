# Noise "Active GPS" (IDO) Bluetooth protocol: command reference

Compiled 2026-11-22 from: our own captures of NoiseFit (`com.ido.noise`, built on IDO's `libVeryFitMulti.so`),
Honeyrise tests on this watch, and public reverse-engineering of other IDO watches.

Confidence marks:
- ✅ **verified on this watch** (captured from NoiseFit and/or sent by Honeyrise with the expected reply)
- 📄 **documented for other IDO watches** (same protocol family; needs a test here)
- 🔎 **exists in NoiseFit's IDO library** (name only, from `VBUS_EVT_*` strings; no bytes yet)
- ❌ **tried here, not supported**

## Link

| | |
|---|---|
| Service | `0x0AF0` (advertised; name "Active GPS") |
| Write | `0x0AF6` (commands and short v3 frames); `0x0AF1` bulk write (not needed so far) |
| Notify | `0x0AF7` (replies) and `0x0AF2` (bulk replies); subscribe to both ✅ |
| Auth | none; `encrypt` not supported by this watch ✅ |
| MTU | watch uses 132-byte packets ✅ (Android plugin requests 512) |
| One client at a time | NoiseFit must be force-stopped ✅ |

## Two frame formats

**Legacy:** `[cmd, key, payload…]` zero-padded to 20 bytes, written to `0AF6`; reply starts with the same `cmd key`.

**v3** ✅:
```
33 | DA AD DA AD 01 | len u16 | cmd u16 | seq u16 | payload | crc16
```
- `len` = bytes after the leading `33`, excluding the CRC; CRC-16/CCITT-FALSE over the same bytes, little-endian ✅
- Multi-packet replies: every continuation packet starts with `33` (strip it); stop once `len` bytes are collected ✅
- Multi-packet replies carry no usable CRC at the end (our reassembly ignores it) ✅

## Health data sync (v3 cmd `0x04`) ✅

Request (19 bytes): `33 DA AD DA AD 01 10 00 04 00 [seq] [op] [type] [today] [offset u16] [crc]`
- `op`: `00` start, `01` stop (send stop after each start, same type and `today`)
- `today`: `01` = today's table, re-sent in full every time and safe for NoiseFit ✅; `00` = **history, served once**
  (once Honeyrise takes it, NoiseFit never gets it) 📄
- `offset`: items already received; the watch sends only newer items ✅. The head time in an offset reply is the time of
  the last item already delivered ✅. **A reply with no new items has an all-zero head** (no date); treat it as "nothing new" ✅

Reply payload: `op type 00 00 00 | items u16 | head_size u16 | data_size u16 | 00 00 00 | head | data` ✅

| Type | Data | Head | Item | Status |
|---|---|---|---|---|
| `01` | SpO2 (day) | year u16, month, day, start min u32 | (gap **minutes** u8, % u8) | 📄 |
| `02` | Stress (day, called "pressure") | same as SpO2 | (gap minutes u8, score 0–100 u8) | 📄; NoiseFit decode matches ✅ |
| `03` | Heart rate (day) | year u16, month, day, first time **seconds** u32, … 5 HR zones | (gap **seconds** u8, bpm u8); `ff 00` = filler for long gaps | ✅ |
| `04` | Workouts | 76-byte head | HR every ~5 s during a workout | 📄 |
| `05` | GPS | | | empty here |
| `06` | Swim | | | empty here |
| `07` | **Sleep (watch's own scoring)** | fall-asleep y/m/d h:m, get-up y/m/d h:m, total, awake, light, REM, deep minutes | (stage u8, duration u8); stages `1` awake, `2` light, `3` deep, `4` REM | 📄; NoiseFit logs `sleep item, stage, duration` 🔎; history type, so **served once** |
| `08` | Steps (day) | version, year u16, month, day, start u16, minutes per item, total steps u16 … | 10 bytes: mode u8, steps u16, active u8, active kcal u16, distance m u16, rest kcal u16 (15-min buckets) | ✅ 90/90 buckets |

Also v3 cmd `0x05` (sync sizes/offsets for all types) ✅ seen from NoiseFit, but not required.

## Heart-rate measuring mode (v3 cmd `0x09`) ✅

Payload (12 bytes): `time u32 (unix s) | mode u8 | range_on u8 | start h m | end h m | interval u16 (seconds)`

| Setting | Mode | Interval | Status |
|---|---|---|---|
| NoiseFit "Automatic measurement" | `BB` (watch reports `CC`, 300 s) | 0 | ✅, but it **did not take readings** here |
| NoiseFit "Real time monitoring" | `CC` | 5 s | ✅, a reading every ~5 s |
| 60 s | `CC` | 60 | ✅ accepted and confirmed by the watch; 2026-11-22 test gave only 3 readings in 6 min (39–76 s apart, first after ~3 min), so it needs a longer test |
| Other intervals | `CC` | 180, 300, 600, 900, 1800 s, or 255 = smart | 📄 on another IDO watch |
| Off | `AA` | | 📄 |

Watch reply includes the active mode and interval ✅. No per-beat notifications; readings are stored and fetched ✅.

## Live data (legacy `02 A0`) ✅

Reply (19 bytes): `02 A0 | steps u32 | kcal u32 | distance m u32 | active min u32 | bpm u8`
- `bpm` is 0 unless real-time monitoring is on ✅

## Other legacy commands

| Bytes | What | Status |
|---|---|---|
| `02 01` | Device info: id u16, firmware, mode, battery status, battery %, paired, rebooted | ✅ seen; 📄 layout |
| `02 04` | MAC address | ✅ |
| `02 05` | **Battery**: type, voltage mV u16, status (0 normal / 1 charging / 2 full), level % | 📄; useful to watch battery overnight |
| `02 02` / `02 07` | Function tables (capability list) | ✅ (NoiseFit logs them as JSON) |
| `03 01` | Set time: year u16, month, day, h, m, s, weekday | 📄 |
| `03 10` | User info (height, weight, birth) | ✅ seen |
| `03 43` | Calorie/distance goals | ✅ seen |
| `03 44` | SpO2 all-day schedule | 📄; this watch reports all-day SpO2 **not supported** |
| `03 45` | Stress continuous: on/off, window, reminder, interval (10/20/30 min) | 📄 |
| `03 52` | Real-time accelerometer stream | ❌ the watch ignores it (1 unrelated packet in 30 s); function table says `support_six_axis_sensor: false` |
| `03 53` | **Vibration motor**: on u8, duration ms u16 | 📄 + 🔎 `SET_START_MOTOT`; candidate for a silent wrist alarm |
| `03 26` | Find my phone | 📄 |
| `03 28` | Raise-to-wake | 📄 |
| `03 29` | Do not disturb | 📄 |
| `06 04 00` / `06 04 01` | Find device: start / stop (watch vibrates) | 📄 |
| `07 xx` | Events from the watch (music, photo, find phone, SOS) | 📄 |
| `AA xx` | Factory **test mode** (`AA 02` reboots the watch) | avoid |
| `03 27`, `F0 xx` | Factory reset / reboot / shutdown | avoid |

## In NoiseFit's library, not mapped yet 🔎

- `SWITCH_APP_START / ING / PAUSE / RESTORE / END`, `SWITCH_APP_GET_HR_INTERVAL`: **workouts started from the phone**. The watch streams
  live data while one runs (function table: `v3_activity_exchange_data: true`). A possible second way to get continuous heart rate.
- `SET_SLEEP_PERIOD`: sleep schedule
- `SET_BREATHE_TRAIN`: breathing exercise
- `SET_SPO2`, `SET_PRESSURE`, `SET_STRESS_CAL`: SpO2 / stress settings
- `SET_HR_SENSOR_PARAM`, `SET_GSENSOR_PARAM`: raw sensor tuning. Don't touch.
- `BLE_TO_APP_SENSOR_DATA_NOTICE`: sensor event from the watch (likely the target of `03 52`, which this watch ignores)

To learn the bytes for any of these: use the feature in NoiseFit, then run `python research/watch/noisefit_log.py` or grep logcat for `send =>`.

## Sources

- Captures: NoiseFit logcat on this phone (IDO SDK prints every TX/RX and decoded JSON)
- [pedromaresteves/id208-reader](https://github.com/pedromaresteves/id208-reader) (`docs/PROTOCOL.md`): v3 sync, SpO2/stress/HR/sleep layouts
- [d3nd3/toobur-veryfit-research](https://github.com/d3nd3/toobur-veryfit-research) (`A200-PROTOCOL.md`): full legacy key table, cmd `09` intervals, stress/SpO2 settings
- [orangebrush/angelfit](https://github.com/orangebrush/angelfit) (`Protocol_c/protocol.h`): IDO's 2016 SDK command/key IDs and structs
- [IDO SDK GitBook](https://idoosmart.github.io/IDOGitBook/en/): HR mode types, sleep stage codes
- [xssfox/idowatch](https://github.com/xssfox/idowatch) and [write-up](https://sprocketfox.io/xssfox/2025/02/09/ido/): first public notes on the 0AF0 service
- [DocteurWu/Montre](https://github.com/DocteurWu/Montre): ID205L legacy commands
