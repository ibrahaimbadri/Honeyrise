import test from 'node:test';
import assert from 'node:assert/strict';
import {
  approximateCoordinates,
  describeSky,
  estimateNextSunrise,
  skyPhaseFor,
  solarPosition,
  type WeatherSnapshot,
} from './skyModel.ts';

const clear: WeatherSnapshot = {
  cloudCoverPercent: 0,
  precipitationMm: 0,
  weatherCode: 0,
  temperatureC: 12,
  fetchedAtIso: '2026-11-10T07:00:00.000Z',
};

const overcast: WeatherSnapshot = { ...clear, cloudCoverPercent: 95, weatherCode: 3 };
const raining: WeatherSnapshot = { ...clear, cloudCoverPercent: 90, precipitationMm: 2.4, weatherCode: 63 };

test('solar noon altitude matches the seasonal expectation at 52.5N', () => {
  // 21 June, solar noon in Berlin: altitude ~= 90 - 52.5 + 23.44 = 60.9 deg.
  const noon = solarPosition(new Date('2026-06-21T11:05:00.000Z'), 52.5, 13.4);
  assert.ok(Math.abs(noon.altitudeDeg - 60.9) < 2.5, `got ${noon.altitudeDeg}`);

  // 21 December: ~= 90 - 52.5 - 23.44 = 14.1 deg.
  const winter = solarPosition(new Date('2026-12-21T11:05:00.000Z'), 52.5, 13.4);
  assert.ok(Math.abs(winter.altitudeDeg - 14.1) < 2.5, `got ${winter.altitudeDeg}`);
});

test('the sun is below the horizon at local midnight', () => {
  const midnight = solarPosition(new Date('2026-06-21T23:30:00.000Z'), 52.5, 13.4);
  assert.ok(midnight.altitudeDeg < 0, `got ${midnight.altitudeDeg}`);
});

test('azimuth sits south at noon in the northern hemisphere', () => {
  const noon = solarPosition(new Date('2026-11-10T11:10:00.000Z'), 52.5, 13.4);
  assert.ok(Math.abs(noon.azimuthDeg - 180) < 25, `got ${noon.azimuthDeg}`);
});

test('phases are ordered by solar altitude', () => {
  assert.equal(skyPhaseFor(-25), 'night');
  assert.equal(skyPhaseFor(-14), 'astronomical');
  assert.equal(skyPhaseFor(-8), 'nautical');
  assert.equal(skyPhaseFor(-4), 'civil');
  assert.equal(skyPhaseFor(-1), 'civil');
  assert.equal(skyPhaseFor(8), 'golden');
  assert.equal(skyPhaseFor(40), 'day');
});

test('cloud cover dims the scene and desaturates it', () => {
  const solar = solarPosition(new Date('2026-11-10T08:30:00.000Z'), 52.5, 13.4);
  const bright = describeSky(solar, clear);
  const grey = describeSky(solar, overcast);

  assert.ok(bright.brightness > grey.brightness, 'cloud should reduce brightness');
  assert.equal(bright.overcast, false);
  assert.equal(grey.overcast, true);
  assert.match(grey.label, /Overcast|Cloudy/);
});

test('rain is dimmer still and carries a weather label', () => {
  const solar = solarPosition(new Date('2026-11-10T08:30:00.000Z'), 52.5, 13.4);
  const rain = describeSky(solar, raining);
  const grey = describeSky(solar, overcast);

  assert.ok(rain.brightness <= grey.brightness);
  assert.match(rain.label, /Rain|Drizzle|Showers/);
});

test('fog greys and dims the sky even when cloud cover looks low', () => {
  const solar = solarPosition(new Date('2026-11-10T08:30:00.000Z'), 52.5, 13.4);
  const fog: WeatherSnapshot = {
    cloudCoverPercent: 10,
    precipitationMm: 0,
    weatherCode: 45,
    temperatureC: 4,
    fetchedAtIso: '2026-11-10T07:00:00.000Z',
  };

  const appearance = describeSky(solar, fog);
  assert.match(appearance.label, /Fog/);
  assert.equal(appearance.overcast, true);
  assert.equal(appearance.showSun, false);
  assert.ok(appearance.brightness < describeSky(solar, clear).brightness);
});

test('a thunderstorm is the darkest daytime sky', () => {
  const solar = solarPosition(new Date('2026-11-10T11:00:00.000Z'), 52.5, 13.4);
  const storm: WeatherSnapshot = {
    cloudCoverPercent: 95,
    precipitationMm: 4,
    weatherCode: 95,
    temperatureC: 9,
    fetchedAtIso: '2026-11-10T10:00:00.000Z',
  };

  const appearance = describeSky(solar, storm);
  assert.match(appearance.label, /Thunderstorm/);
  assert.equal(appearance.showSun, false);
  assert.ok(appearance.brightness <= describeSky(solar, raining).brightness);
});

test('the sun disc is hidden below the horizon and in heavy cloud', () => {
  const nightSolar = solarPosition(new Date('2026-11-10T02:00:00.000Z'), 52.5, 13.4);
  assert.equal(describeSky(nightSolar, clear).showSun, false);

  const daySolar = solarPosition(new Date('2026-11-10T11:00:00.000Z'), 52.5, 13.4);
  assert.equal(describeSky(daySolar, clear).showSun, true);
  assert.equal(describeSky(daySolar, { ...clear, cloudCoverPercent: 98 }).showSun, false);
});

test('without weather data the scene still renders from the sun alone', () => {
  const solar = solarPosition(new Date('2026-11-10T06:45:00.000Z'), 52.5, 13.4);
  const appearance = describeSky(solar, null);
  assert.ok(appearance.background.startsWith('linear-gradient'));
  assert.equal(appearance.label.includes('·'), false);
});

test('timezone fallback yields a plausible longitude', () => {
  const berlin = approximateCoordinates(-60); // UTC+1
  assert.ok(Math.abs(berlin.longitude - 15) < 0.1);
  const newYork = approximateCoordinates(300); // UTC-5
  assert.ok(Math.abs(newYork.longitude - -75) < 0.1);
});

test('the next sunrise is in the future and lands in the morning', () => {
  const night = new Date('2026-11-10T03:00:00.000Z'); // 04:00 in Berlin
  const sunrise = estimateNextSunrise(night, 52.5, 13.4);

  assert.ok(sunrise instanceof Date);
  assert.ok((sunrise as Date).getTime() > night.getTime());
  const altitude = solarPosition(sunrise as Date, 52.5, 13.4).altitudeDeg;
  assert.ok(Math.abs(altitude - -0.833) < 0.2, `expected horizon altitude, got ${altitude}`);
});

test('a sunrise already passed returns the next day, not null', () => {
  const afterSunrise = new Date('2026-11-10T09:00:00.000Z'); // mid-morning
  const sunrise = estimateNextSunrise(afterSunrise, 52.5, 13.4);
  assert.ok(sunrise instanceof Date);
  assert.ok((sunrise as Date).getTime() > afterSunrise.getTime());
  assert.ok((sunrise as Date).getTime() - afterSunrise.getTime() > 12 * 3600_000);
});
