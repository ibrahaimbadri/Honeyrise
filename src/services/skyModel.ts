/**
 * Real-sky model.
 *
 * The sunrise screen should look like the sky outside at this moment: the sun's
 * altitude and azimuth are computed from the date, time and coordinates (NOAA
 * solar position equations), then cloud cover and precipitation from the local
 * weather are folded in. No network is required for the sun — only for weather,
 * and the screen still works without it.
 */

export interface SolarPosition {
  /** Degrees above the horizon; negative means below. */
  altitudeDeg: number;
  /** Degrees clockwise from north. */
  azimuthDeg: number;
  declinationDeg: number;
  /** Local solar noon, as a Date on the same day. */
  solarNoon: Date;
}

const RAD = Math.PI / 180;
const DEG = 180 / Math.PI;

function toJulianDay(date: Date): number {
  return date.getTime() / 86_400_000 + 2440587.5;
}

/**
 * NOAA solar position. Accurate to well under a degree, which is all a sky
 * palette needs.
 */
export function solarPosition(date: Date, latitude: number, longitude: number): SolarPosition {
  const jd = toJulianDay(date);
  const jc = (jd - 2451545) / 36525;

  const meanLongitude = (280.46646 + jc * (36000.76983 + jc * 0.0003032)) % 360;
  const meanAnomaly = 357.52911 + jc * (35999.05029 - 0.0001537 * jc);
  const eccentricity = 0.016708634 - jc * (0.000042037 + 0.0000001267 * jc);

  const equationOfCentre =
    Math.sin(meanAnomaly * RAD) * (1.914602 - jc * (0.004817 + 0.000014 * jc)) +
    Math.sin(2 * meanAnomaly * RAD) * (0.019993 - 0.000101 * jc) +
    Math.sin(3 * meanAnomaly * RAD) * 0.000289;

  const trueLongitude = meanLongitude + equationOfCentre;
  const apparentLongitude =
    trueLongitude - 0.00569 - 0.00478 * Math.sin((125.04 - 1934.136 * jc) * RAD);

  const meanObliquity =
    23 + (26 + (21.448 - jc * (46.815 + jc * (0.00059 - jc * 0.001813))) / 60) / 60;
  const obliquityCorrection =
    meanObliquity + 0.00256 * Math.cos((125.04 - 1934.136 * jc) * RAD);

  const declination =
    Math.asin(Math.sin(obliquityCorrection * RAD) * Math.sin(apparentLongitude * RAD)) * DEG;

  const y = Math.tan((obliquityCorrection * RAD) / 2) ** 2;
  const equationOfTime =
    4 *
    DEG *
    (y * Math.sin(2 * meanLongitude * RAD) -
      2 * eccentricity * Math.sin(meanAnomaly * RAD) +
      4 * eccentricity * y * Math.sin(meanAnomaly * RAD) * Math.cos(2 * meanLongitude * RAD) -
      0.5 * y * y * Math.sin(4 * meanLongitude * RAD) -
      1.25 * eccentricity * eccentricity * Math.sin(2 * meanAnomaly * RAD));

  const utcMinutes = date.getUTCHours() * 60 + date.getUTCMinutes() + date.getUTCSeconds() / 60;
  const trueSolarMinutes = utcMinutes + equationOfTime + 4 * longitude;
  const hourAngle = (trueSolarMinutes / 4 - 180 + 540) % 360 - 180;

  const latitudeRad = latitude * RAD;
  const declinationRad = declination * RAD;
  const hourAngleRad = hourAngle * RAD;

  const sinAltitude =
    Math.sin(latitudeRad) * Math.sin(declinationRad) +
    Math.cos(latitudeRad) * Math.cos(declinationRad) * Math.cos(hourAngleRad);
  const altitude = Math.asin(Math.max(-1, Math.min(1, sinAltitude))) * DEG;

  const azimuth =
    (Math.atan2(
      Math.sin(hourAngleRad),
      Math.cos(hourAngleRad) * Math.sin(latitudeRad) - Math.tan(declinationRad) * Math.cos(latitudeRad)
    ) *
      DEG +
      180 +
      360) %
    360;

  const solarNoonMinutes = 720 - 4 * longitude - equationOfTime;
  const solarNoon = new Date(date);
  solarNoon.setUTCHours(0, 0, 0, 0);
  solarNoon.setUTCMinutes(Math.round(solarNoonMinutes));

  return {
    altitudeDeg: Number(altitude.toFixed(2)),
    azimuthDeg: Number(azimuth.toFixed(2)),
    declinationDeg: Number(declination.toFixed(2)),
    solarNoon,
  };
}

export type SkyPhase = 'night' | 'astronomical' | 'nautical' | 'civil' | 'golden' | 'day';

export interface SkyAppearance {
  phase: SkyPhase;
  /** Human label, e.g. "Civil twilight" or "Overcast morning". */
  label: string;
  /** CSS background for the sky, top to bottom. */
  background: string;
  /** Sky brightness 0..1, used to fade the scene in. */
  brightness: number;
  /** Whether the sun disc should be visible. */
  showSun: boolean;
  /** Glow colour near the horizon. */
  glow: string;
  /** True when the sky is grey rather than blue/amber. */
  overcast: boolean;
}

export interface WeatherSnapshot {
  cloudCoverPercent: number;
  precipitationMm: number;
  weatherCode: number;
  temperatureC: number | null;
  fetchedAtIso: string;
}

export function skyPhaseFor(altitudeDeg: number): SkyPhase {
  if (altitudeDeg < -18) return 'night';
  if (altitudeDeg < -12) return 'astronomical';
  if (altitudeDeg < -6) return 'nautical';
  if (altitudeDeg < -0.833) return 'civil';
  if (altitudeDeg < 10) return 'golden';
  return 'day';
}

const PHASE_LABELS: Record<SkyPhase, string> = {
  night: 'Night',
  astronomical: 'Astronomical twilight',
  nautical: 'Nautical twilight',
  civil: 'Civil twilight',
  golden: 'Golden hour',
  day: 'Daylight',
};

function weatherLabel(code: number, cloudCover: number): string {
  if (code >= 95) return 'Thunderstorm';
  if (code >= 80) return 'Showers';
  if (code >= 71 && code <= 77) return 'Snow';
  if (code >= 61) return 'Rain';
  if (code >= 51) return 'Drizzle';
  if (code >= 45 && code <= 48) return 'Fog';
  if (cloudCover >= 85) return 'Overcast';
  if (cloudCover >= 50) return 'Cloudy';
  if (cloudCover >= 20) return 'Partly cloudy';
  return 'Clear';
}

/**
 * Builds the look of the sky for a given moment.
 *
 * Cloud cover does most of the work of making the screen feel truthful: a rainy
 * morning is dim and desaturated, a clear one has a hard sun and warm horizon.
 */
export function describeSky(
  solar: SolarPosition,
  weather: WeatherSnapshot | null,
  now: Date = new Date()
): SkyAppearance {
  const phase = skyPhaseFor(solar.altitudeDeg);
  const cloud = Math.max(0, Math.min(100, weather?.cloudCoverPercent ?? 0));
  const precipitation = Math.max(0, weather?.precipitationMm ?? 0);
  const code = weather?.weatherCode ?? 0;

  const isFog = code === 45 || code === 48;
  const isSnow = code >= 71 && code <= 77;
  const isStorm = code >= 95;

  const overcast = cloud >= 70 || precipitation > 0.1 || isFog || isStorm;

  // Brightness: sunlight above the horizon, heavily damped by cloud and rain.
  const sunFactor = Math.max(0, Math.min(1, (solar.altitudeDeg + 6) / 30));
  const cloudFactor = 1 - (cloud / 100) * 0.65;
  const rainFactor = 1 - Math.min(0.35, precipitation * 0.15);
  // Fog scatters light: a bright grey haze, not a dark sky, but the sun is gone.
  const fogFactor = isFog ? 0.62 : 1;
  const snowFactor = isSnow ? 0.82 : 1;
  const stormFactor = isStorm ? 0.5 : 1;

  const brightness = Number(
    Math.max(
      0.03,
      Math.min(1, sunFactor * cloudFactor * rainFactor * fogFactor * snowFactor * stormFactor)
    ).toFixed(2)
  );

  // Fog and storms grey the sky even when cloud_cover is reported low.
  let greyness = Math.min(1, cloud / 110 + Math.min(0.3, precipitation * 0.1));
  if (isFog) greyness = Math.max(greyness, 0.78);
  if (isSnow) greyness = Math.max(greyness, 0.45);
  if (isStorm) greyness = Math.max(greyness, 0.8);

  const palettes: Record<SkyPhase, { top: [number, number, number]; bottom: [number, number, number]; glow: string }> = {
    night: { top: [8, 10, 24], bottom: [18, 22, 44], glow: 'rgba(150, 170, 220, 0.16)' },
    astronomical: { top: [10, 13, 32], bottom: [34, 30, 58], glow: 'rgba(170, 150, 210, 0.2)' },
    nautical: { top: [18, 22, 48], bottom: [72, 52, 78], glow: 'rgba(220, 150, 170, 0.26)' },
    civil: { top: [32, 38, 70], bottom: [150, 92, 78], glow: 'rgba(255, 160, 110, 0.3)' },
    golden: { top: [58, 68, 110], bottom: [236, 150, 96], glow: 'rgba(255, 190, 120, 0.42)' },
    day: { top: [74, 126, 190], bottom: [176, 206, 232], glow: 'rgba(255, 236, 190, 0.32)' },
  };

  const palette = palettes[phase];

  const mixToGrey = (channel: number) => Math.round(channel + (118 - channel) * greyness);
  const dim = (channel: number) => Math.round(channel * (0.55 + 0.45 * brightness));

  const top = palette.top.map((channel) => dim(mixToGrey(channel)));
  const bottom = palette.bottom.map((channel) => dim(mixToGrey(channel)));

  const background = `linear-gradient(180deg, rgb(${top.join(',')}) 0%, rgb(${bottom.join(',')}) 100%)`;
  const condition = weather ? weatherLabel(weather.weatherCode, cloud) : null;

  const label = condition
    ? `${condition} · ${PHASE_LABELS[phase]}`
    : PHASE_LABELS[phase];

  return {
    phase,
    label,
    background,
    brightness,
    showSun: solar.altitudeDeg > -1.5 && cloud < 92 && !isFog && !isStorm,
    glow: palette.glow,
    overcast,
  };
}

/**
 * Next time the sun's upper limb clears the horizon (altitude -0.833 deg).
 * Scans forward in 5-minute steps then bisects, which is accurate to a few
 * seconds and cheap enough to run when the screen opens.
 */
export function estimateNextSunrise(
  from: Date,
  latitude: number,
  longitude: number,
  maxHours = 30
): Date | null {
  const stepMs = 5 * 60 * 1000;
  const horizon = -0.833;
  let previousAltitude = solarPosition(from, latitude, longitude).altitudeDeg;
  const end = from.getTime() + maxHours * 3600_000;

  for (let timestamp = from.getTime() + stepMs; timestamp <= end; timestamp += stepMs) {
    const altitude = solarPosition(new Date(timestamp), latitude, longitude).altitudeDeg;
    if (previousAltitude < horizon && altitude >= horizon) {
      let low = timestamp - stepMs;
      let high = timestamp;
      for (let iteration = 0; iteration < 8; iteration++) {
        const middle = Math.floor((low + high) / 2);
        const middleAltitude = solarPosition(new Date(middle), latitude, longitude).altitudeDeg;
        if (middleAltitude >= horizon) high = middle;
        else low = middle;
      }
      return new Date(high);
    }
    previousAltitude = altitude;
  }

  return null;
}

/** Rough coordinates from the device timezone, used when location is unknown. */export function approximateCoordinates(timezoneOffsetMinutes: number): { latitude: number; longitude: number } {
  const longitude = -timezoneOffsetMinutes / 4;
  // Latitude cannot be derived from a timezone; use a temperate default and be
  // transparent about the approximation in the UI.
  return {
    latitude: 52.5,
    longitude: Number(Math.max(-180, Math.min(180, longitude)).toFixed(2)),
  };
}
