import test from 'node:test';
import assert from 'node:assert/strict';

class MemoryStorage {
  private map = new Map<string, string>();
  getItem(key: string) {
    return this.map.has(key) ? (this.map.get(key) as string) : null;
  }
  setItem(key: string, value: string) {
    this.map.set(key, value);
  }
  removeItem(key: string) {
    this.map.delete(key);
  }
  clear() {
    this.map.clear();
  }
  get length() {
    return this.map.size;
  }
}

const storage = new MemoryStorage();
Object.defineProperty(globalThis, 'localStorage', {
  value: storage,
  configurable: true,
  writable: true,
});

const {
  DEFAULT_SETTINGS,
  getAlarmState,
  getCalibrationHistory,
  getSessions,
  getSettings,
  importAllData,
  exportAllData,
  saveAlarmState,
  saveCalibrationHistory,
  saveSession,
  saveSettings,
  clearAllData,
} = await import('./storageService.ts');
const { summarizeSleepSession } = await import('../utils/sensorMath.ts');

function makeSession(id: string, startTime = Date.now() - 3_600_000) {
  return summarizeSleepSession(id, startTime, startTime + 8 * 3_600_000, '06:30', [
    {
      timestamp: startTime,
      relativeMinute: 0,
      stage: 'Light Sleep',
      respirationBpm: 15,
      movementIntensity: 0.02,
      snoreActive: false,
      breathConfidence: 0.5,
    },
  ]);
}

test('a fresh install has empty history and defaults (no seeded fake nights)', () => {
  storage.clear();
  assert.deepEqual(getSessions(), []);
  assert.deepEqual(getCalibrationHistory(), []);
  assert.equal(getSettings().personalCycleMinutes, DEFAULT_SETTINGS.personalCycleMinutes);
  assert.equal(getSettings().hasCompletedOnboarding, false);
});

test('settings round-trip and are sanitised on read', () => {
  storage.clear();
  const result = saveSettings({ personalCycleMinutes: 92.5, wakeTime24: '07:15', snoozeMinutes: 200 });
  assert.equal(result.ok, true);

  const loaded = getSettings();
  assert.equal(loaded.personalCycleMinutes, 92.5);
  assert.equal(loaded.wakeTime24, '07:15');
  assert.equal(loaded.snoozeMinutes, 30); // clamped
});

test('sessions are stored newest-first and de-duplicated by id', () => {
  storage.clear();
  const older = makeSession('night-1', Date.now() - 48 * 3_600_000);
  const newer = makeSession('night-2', Date.now() - 12 * 3_600_000);

  saveSession(older);
  saveSession(newer);
  saveSession(newer); // replacement, not a duplicate

  const sessions = getSessions();
  assert.equal(sessions.length, 2);
  assert.equal(sessions[0].id, 'night-2');
});

test('a reader never writes: repeated getSessions calls leave storage untouched', () => {
  storage.clear();
  getSessions();
  getSessions();
  getSessions();
  assert.equal(storage.getItem('somna_sessions_v2'), null);
});

test('legacy v1 settings are migrated once', () => {
  storage.clear();
  storage.setItem(
    'somna_user_settings_v1',
    JSON.stringify({ personalCycleMinutes: 87, wakeTime24: '05:45', audioVolume: 0.3 })
  );

  const migrated = getSettings();
  assert.equal(migrated.personalCycleMinutes, 87);
  assert.equal(migrated.wakeTime24, '05:45');
  assert.ok(storage.getItem('somna_settings_v2'), 'migrated settings should be persisted');
});

test('quota failures are reported instead of swallowed', () => {
  storage.clear();
  const original = storage.setItem.bind(storage);
  storage.setItem = (key: string, value: string) => {
    if (key === 'somna_sessions_v2') {
      const error = new Error('QuotaExceededError');
      throw error;
    }
    original(key, value);
  };

  const result = saveSession(makeSession('night-quota'));
  storage.setItem = original;

  assert.equal(result.ok, false);
  if (!result.ok) assert.match(result.error, /storage/i);
});

test('alarm state persists so a cold start can recover it', () => {
  storage.clear();
  saveAlarmState({
    armed: true,
    deadlineAt: 1_800_000_000_000,
    armedAt: 1_700_000_000_000,
    firedAt: 0,
    snoozesUsed: 1,
    snoozedUntil: 0,
    lastResult: 'none',
    armedAlarmId: 'alarm-weekend',
    armedAlarmLabel: 'Weekend',
    oneOffAt: 0,
    oneOffLabel: '',
    skipBefore: 0,
  });

  const state = getAlarmState();
  assert.equal(state.armed, true);
  assert.equal(state.deadlineAt, 1_800_000_000_000);
  assert.equal(state.snoozesUsed, 1);
  assert.equal(state.armedAlarmId, 'alarm-weekend');
  assert.equal(state.armedAlarmLabel, 'Weekend');
});

test('extra alarms are sanitised, de-duplicated and capped', () => {
  storage.clear();
  saveSettings({
    extraAlarms: [
      { id: 'weekend', label: '  Weekend  ', time24: '08:30', weekdays: [0, 6], enabled: true },
      { id: 'weekend', label: 'Duplicate id', time24: '09:00', weekdays: [], enabled: false },
      { id: 'bad', label: 'Bad time', time24: '99:99', weekdays: [], enabled: true },
      { id: 'weekday-backup', label: '', time24: '07:10', weekdays: [1, 2], enabled: false },
    ],
  });

  const alarms = getSettings().extraAlarms;
  // The invalid time is dropped; the duplicate id is renamed, not lost.
  assert.equal(alarms.length, 3);
  assert.equal(alarms[0].label, 'Weekend');
  assert.deepEqual(alarms[0].weekdays, [0, 6]);
  assert.notEqual(alarms[1].id, alarms[0].id);
  assert.equal(alarms[2].label, 'Alarm');
  assert.equal(alarms[2].enabled, false);
});

test('extra alarms cannot exceed the cap', () => {
  storage.clear();
  const many = Array.from({ length: 12 }, (_, index) => ({
    id: `alarm-${index}`,
    label: `Alarm ${index}`,
    time24: '07:00',
    weekdays: [],
    enabled: true,
  }));
  saveSettings({ extraAlarms: many });
  assert.equal(getSettings().extraAlarms.length, 6);
});

test('export/import round-trips settings, nights and calibration', () => {
  storage.clear();
  saveSettings({ personalCycleMinutes: 91 });
  saveSession(makeSession('night-export'));
  saveCalibrationHistory([
    {
      night: 1,
      dateLabel: 'Nov 10',
      estimatedCycleMinutes: 91,
      estimatedLatencyMinutes: 14,
      alertnessScore: 4,
      pvtMedianMs: 240,
      pvtLapses: 0,
      stageAtWake: 'Light Sleep',
      inertia: 'Minimal Inertia',
    },
  ]);

  const bundle = exportAllData();
  assert.equal(bundle.sessions.length, 1);

  clearAllData();
  assert.deepEqual(getSessions(), []);

  const restored = importAllData(JSON.stringify(bundle));
  assert.equal(restored.ok, true);
  assert.equal(getSessions().length, 1);
  assert.equal(getCalibrationHistory().length, 1);
  assert.equal(getSettings().personalCycleMinutes, 91);
});

test('importing something that is not a Honeyrise export fails cleanly', () => {
  const result = importAllData('{"hello":"world"}');
  assert.equal(result.ok, false);
});
