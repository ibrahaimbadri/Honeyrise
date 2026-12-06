/**
 * Location + weather for the sky simulation.
 *
 * Nothing here is required for the app to work: without a fix or without
 * network, the sky falls back to the sun's true position at an approximated
 * location, and says so.
 */

import type { WeatherSnapshot } from './skyModel.ts';
import { approximateCoordinates } from './skyModel.ts';

export interface GeoPoint {
  latitude: number;
  longitude: number;
  source: 'gps' | 'saved' | 'timezone';
  label: string;
}

const GEO_CACHE_KEY = 'somna_geo_v1';
const WEATHER_CACHE_KEY = 'somna_weather_v1';
const WEATHER_TTL_MS = 15 * 60 * 1000;
const WEATHER_STALE_MS = 6 * 60 * 60 * 1000;

function readJson<T>(key: string): T | null {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

function writeJson(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* non-critical */
  }
}

interface CachedGeo {
  latitude: number;
  longitude: number;
  savedAtIso: string;
}

interface CachedWeather {
  latitude: number;
  longitude: number;
  snapshot: WeatherSnapshot;
}

/** Coordinates supplied by the user's settings win; then GPS; then timezone. */
export async function resolveLocation(settings: {
  latitude: number | null;
  longitude: number | null;
}): Promise<GeoPoint> {
  if (typeof settings.latitude === 'number' && typeof settings.longitude === 'number') {
    return {
      latitude: settings.latitude,
      longitude: settings.longitude,
      source: 'saved',
      label: `${settings.latitude.toFixed(2)}, ${settings.longitude.toFixed(2)}`,
    };
  }

  const cached = readJson<CachedGeo>(GEO_CACHE_KEY);
  if (cached && Date.now() - new Date(cached.savedAtIso).getTime() < 7 * 24 * 3600_000) {
    return {
      latitude: cached.latitude,
      longitude: cached.longitude,
      source: 'saved',
      label: 'saved location',
    };
  }

  const gps = await requestGps(6000).catch(() => null);
  if (gps) {
    writeJson(GEO_CACHE_KEY, { ...gps, savedAtIso: new Date().toISOString() } satisfies CachedGeo);
    return { ...gps, source: 'gps', label: 'current location' };
  }

  const approx = approximateCoordinates(new Date().getTimezoneOffset());
  return {
    ...approx,
    source: 'timezone',
    label: 'timezone estimate',
  };
}

function requestGps(timeoutMs: number): Promise<{ latitude: number; longitude: number }> {
  return new Promise((resolve, reject) => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      reject(new Error('Geolocation unavailable'));
      return;
    }
    let settled = false;
    const timer = window.setTimeout(() => {
      if (settled) return;
      settled = true;
      reject(new Error('Geolocation timed out'));
    }, timeoutMs);

    navigator.geolocation.getCurrentPosition(
      (position) => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timer);
        resolve({
          latitude: Number(position.coords.latitude.toFixed(4)),
          longitude: Number(position.coords.longitude.toFixed(4)),
        });
      },
      (error) => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timer);
        reject(error);
      },
      { enableHighAccuracy: false, timeout: timeoutMs, maximumAge: 30 * 60 * 1000 }
    );
  });
}

/** Coordinates are rounded to ~1 km before leaving the device for weather. */
const WEATHER_PRECISION_DEG = 2;

/** One-off GPS request, exposed so the UI can offer an explicit "locate" action. */
export async function getCurrentCoordinates(): Promise<{ latitude: number; longitude: number }> {
  return requestGps(8000);
}

/**
 * Current weather from Open-Meteo (no API key, no account). Cached for 15
 * minutes; stale data is returned for up to 6 hours if the network is down.
 */
export async function getWeather(point: GeoPoint): Promise<WeatherSnapshot | null> {
  const cached = readJson<CachedWeather>(WEATHER_CACHE_KEY);
  const samePlace =
    cached &&
    Math.abs(cached.latitude - point.latitude) < 0.05 &&
    Math.abs(cached.longitude - point.longitude) < 0.05;

  if (samePlace) {
    const age = Date.now() - new Date(cached.snapshot.fetchedAtIso).getTime();
    if (age < WEATHER_TTL_MS) return cached.snapshot;
  }

  const requestLatitude = Number(point.latitude.toFixed(WEATHER_PRECISION_DEG));
  const requestLongitude = Number(point.longitude.toFixed(WEATHER_PRECISION_DEG));

  const url =
    'https://api.open-meteo.com/v1/forecast' +
    `?latitude=${requestLatitude}&longitude=${requestLongitude}` +
    '&current=cloud_cover,precipitation,weather_code,temperature_2m&timezone=auto';

  try {
    const response = await fetch(url, { headers: { accept: 'application/json' } });
    if (!response.ok) throw new Error(`Weather HTTP ${response.status}`);
    const payload = (await response.json()) as {
      current?: {
        cloud_cover?: number;
        precipitation?: number;
        weather_code?: number;
        temperature_2m?: number;
      };
    };
    const current = payload.current;
    if (!current) throw new Error('Weather payload missing current');

    const snapshot: WeatherSnapshot = {
      cloudCoverPercent: Math.max(0, Math.min(100, Number(current.cloud_cover ?? 0))),
      precipitationMm: Math.max(0, Number(current.precipitation ?? 0)),
      weatherCode: Number(current.weather_code ?? 0),
      temperatureC:
        typeof current.temperature_2m === 'number' ? Number(current.temperature_2m.toFixed(1)) : null,
      fetchedAtIso: new Date().toISOString(),
    };

    writeJson(WEATHER_CACHE_KEY, {
      latitude: point.latitude,
      longitude: point.longitude,
      snapshot,
    } satisfies CachedWeather);

    return snapshot;
  } catch {
    if (samePlace) {
      const age = Date.now() - new Date(cached.snapshot.fetchedAtIso).getTime();
      if (age < WEATHER_STALE_MS) return cached.snapshot;
    }
    return null;
  }
}
