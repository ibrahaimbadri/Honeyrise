import React, { useEffect, useRef, useState } from 'react';
import { ArrowRight, CloudRain, MapPin, Sunrise } from 'lucide-react';
import { useSleepEngine } from '../context/SleepEngineContext.tsx';
import {
  describeSky,
  estimateNextSunrise,
  solarPosition,
} from '../services/skyModel.ts';
import type { SkyAppearance, WeatherSnapshot } from '../services/skyModel.ts';
import { getWeather, resolveLocation } from '../services/environment.ts';
import type { GeoPoint } from '../services/environment.ts';
import { setScreenBrightness } from '../services/nativeBackgroundService.ts';

interface SunriseViewProps {
  isOpen: boolean;
  onClose: () => void;
  label?: string;
}

function normaliseHeading(degrees: number): number {
  return ((degrees % 360) + 360) % 360;
}

function angleDelta(a: number, b: number): number {
  return ((b - a + 540) % 360) - 180;
}

const DAWN_SECONDS = 45;

/**
 * A window onto the sky outside — and, when it is still dark out, an honest
 * simulated dawn instead of a black screen.
 *
 * The motion is written straight to CSS custom properties inside a rAF loop, so
 * a 60 fps parallax never re-renders React. React only re-renders when the sky
 * data itself changes (minutes, weather, location).
 */
export const SunriseView: React.FC<SunriseViewProps> = ({ isOpen, onClose, label }) => {
  const { settings } = useSleepEngine();

  const [now, setNow] = useState(() => new Date());
  const [location, setLocation] = useState<GeoPoint | null>(null);
  const [weather, setWeather] = useState<WeatherSnapshot | null>(null);
  const [appearance, setAppearance] = useState<SkyAppearance | null>(null);
  const [weatherTried, setWeatherTried] = useState(false);
  const [sunriseAt, setSunriseAt] = useState<Date | null>(null);
  const [dawnMode, setDawnMode] = useState(false);
  const [weatherCode, setWeatherCode] = useState<number | null>(null);
  const [raining, setRaining] = useState(false);
  const [temperature, setTemperature] = useState<number | null>(null);

  const sceneRef = useRef<HTMLDivElement | null>(null);
  const sunRef = useRef<HTMLDivElement | null>(null);
  const dawnOverlayRef = useRef<HTMLDivElement | null>(null);
  const cloudRef = useRef<HTMLDivElement | null>(null);
  const hillsRef = useRef<HTMLDivElement | null>(null);

  const headingRef = useRef<number | null>(null);
  const targetTilt = useRef({ x: 0, y: 0 });
  const currentTilt = useRef({ x: 0, y: 0 });
  const solarRef = useRef({ altitudeDeg: -30, azimuthDeg: 90 });
  const dawnRef = useRef(0);
  const dawnModeRef = useRef(false);
  const rafRef = useRef<number | null>(null);

  /* ------------------------------ clock ------------------------------ */

  useEffect(() => {
    if (!isOpen) return;
    setNow(new Date());
    const timer = window.setInterval(() => setNow(new Date()), 60_000);
    return () => window.clearInterval(timer);
  }, [isOpen]);

  /* ---------------------------- brightness --------------------------- */

  useEffect(() => {
    if (!isOpen) return;
    if (settings.skyBrightnessBoost) void setScreenBrightness(1);
    return () => {
      void setScreenBrightness(-1);
    };
  }, [isOpen, settings.skyBrightnessBoost]);

  /* ---------------------------- location ----------------------------- */

  useEffect(() => {
    if (!isOpen) return;
    let disposed = false;

    void (async () => {
      const point = await resolveLocation({
        latitude: settings.latitude,
        longitude: settings.longitude,
      });
      if (disposed) return;
      setLocation(point);
      // Sunrise is a once-a-day fact for this location; compute it once.
      setSunriseAt(estimateNextSunrise(new Date(), point.latitude, point.longitude));

      if (!settings.weatherEnabled) {
        setWeatherTried(true);
        return;
      }
      const snapshot = await getWeather(point);
      if (disposed) return;
      setWeatherTried(true);
      setWeather(snapshot);
      setWeatherCode(snapshot?.weatherCode ?? null);
      setRaining((snapshot?.precipitationMm ?? 0) > 0.1);
      setTemperature(snapshot?.temperatureC ?? null);

      const solar = solarPosition(new Date(), point.latitude, point.longitude);
      setAppearance(describeSky(solar, snapshot, new Date()));
    })();

    return () => {
      disposed = true;
    };
  }, [isOpen, settings.latitude, settings.longitude, settings.weatherEnabled]);

  /* ------------------------------ sky -------------------------------- */

  useEffect(() => {
    if (!isOpen || !location) return;

    const solar = solarPosition(now, location.latitude, location.longitude);
    solarRef.current = { altitudeDeg: solar.altitudeDeg, azimuthDeg: solar.azimuthDeg };

    const isDark = solar.altitudeDeg < 2;
    const simulateDawn = settings.skyDawnFallback && isDark;

    dawnModeRef.current = simulateDawn;
    setDawnMode(simulateDawn);

    // Only recompute the appearance when the real sky is on screen; in dawn
    // mode the palette is the simulated one.
    if (!simulateDawn) {
      setAppearance(describeSky(solar, weather, now));
    }
  }, [isOpen, location, now, weather, settings.skyDawnFallback]);

  /* -------------------------- orientation ---------------------------- */

  useEffect(() => {
    if (!isOpen) return;
    let disposed = false;

    const handleOrientation = (event: DeviceOrientationEvent) => {
      const compass = (event as DeviceOrientationEvent & { webkitCompassHeading?: number })
        .webkitCompassHeading;
      const rawHeading =
        typeof compass === 'number' && Number.isFinite(compass)
          ? compass
          : typeof event.alpha === 'number'
          ? 360 - event.alpha
          : null;

      if (rawHeading !== null) headingRef.current = normaliseHeading(rawHeading);

      const beta = event.beta ?? 45;
      const gamma = event.gamma ?? 0;
      targetTilt.current = {
        x: Math.max(-1, Math.min(1, gamma / 35)) * 26,
        y: Math.max(-1, Math.min(1, (beta - 45) / 35)) * 16,
      };
    };

    let lastFrame = 0;
    const loop = (timestamp: number) => {
      if (disposed) return;
      const delta = Math.min(120, timestamp - (lastFrame || timestamp));
      lastFrame = timestamp;

      // Frame-rate independent easing: smooth at 60 fps and at 30 fps.
      const alpha = 1 - Math.exp(-delta / 110);
      currentTilt.current.x += (targetTilt.current.x - currentTilt.current.x) * alpha;
      currentTilt.current.y += (targetTilt.current.y - currentTilt.current.y) * alpha;

      if (dawnModeRef.current && dawnRef.current < 1) {
        dawnRef.current = Math.min(1, dawnRef.current + delta / (DAWN_SECONDS * 1000));
      } else if (!dawnModeRef.current) {
        dawnRef.current = 1;
      }

      const solar = solarRef.current;
      const referenceHeading = headingRef.current ?? solar.azimuthDeg;
      const deltaAzimuth = angleDelta(referenceHeading, solar.azimuthDeg);
      // Where the sun sits horizontally: centre when you face it.
      const sunX = 50 + (deltaAzimuth / 90) * 44;

      const dawn = dawnRef.current;
      const sunY = dawnModeRef.current
        ? 78 - dawn * 34
        : 68 - (Math.max(-12, Math.min(70, solar.altitudeDeg)) / 45) * 46;

      const scene = sceneRef.current;
      if (scene) {
        scene.style.setProperty('--tx', currentTilt.current.x.toFixed(2));
        scene.style.setProperty('--ty', currentTilt.current.y.toFixed(2));
        scene.style.setProperty('--sun-x', Math.max(6, Math.min(94, sunX)).toFixed(2));
        scene.style.setProperty('--sun-y', Math.max(8, Math.min(84, sunY)).toFixed(2));
        scene.style.setProperty('--dawn', dawnModeRef.current ? dawn.toFixed(3) : '0.12');
        scene.style.setProperty('--sun-opacity', dawnModeRef.current ? dawn.toFixed(2) : '1');
      }

      rafRef.current = window.requestAnimationFrame(loop);
    };

    const needsPermission =
      typeof DeviceOrientationEvent !== 'undefined' &&
      typeof (DeviceOrientationEvent as unknown as { requestPermission?: () => Promise<string> })
        .requestPermission === 'function';

    const start = () => {
      window.addEventListener('deviceorientation', handleOrientation, true);
      rafRef.current = window.requestAnimationFrame(loop);
    };

    if (needsPermission) {
      (
        DeviceOrientationEvent as unknown as { requestPermission?: () => Promise<string> }
      )
        .requestPermission?.()
        .then((permission) => {
          if (permission === 'granted') start();
        })
        .catch(() => undefined);
    } else {
      start();
    }

    return () => {
      disposed = true;
      window.removeEventListener('deviceorientation', handleOrientation, true);
      if (rafRef.current !== null) window.cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    };
  }, [isOpen]);

  if (!isOpen) return null;

  const ConditionIcon = raining || (weatherCode !== null && weatherCode >= 61) ? CloudRain : Sunrise;
  const conditionLabel = dawnMode ? 'Simulated dawn' : appearance?.label ?? 'Reading the sky…';

  return (
    <div
      ref={sceneRef}
      className="fixed inset-0 z-[75] overflow-hidden select-none"
      style={{
        background: dawnMode
          ? 'linear-gradient(180deg, #0b1024 0%, #26304a 55%, #6b5646 100%)'
          : appearance?.background ?? '#0b1020',
        // Custom properties consumed by the layers below.
        ['--tx' as string]: 0,
        ['--ty' as string]: 0,
        ['--sun-x' as string]: 50,
        ['--sun-y' as string]: 60,
        ['--dawn' as string]: 0,
        ['--sun-opacity' as string]: 1,
      }}
      role="dialog"
      aria-label={dawnMode ? 'Simulated dawn' : 'Current sky'}
    >
      {/* Warm dawn wash, also used to lift the real sky toward "light in the room" */}
      <div
        ref={dawnOverlayRef}
        className="absolute inset-0 pointer-events-none"
        style={{
          background:
            'radial-gradient(120% 80% at 50% 92%, rgba(255, 214, 160, 0.95) 0%, rgba(255, 178, 104, 0.72) 26%, rgba(255, 150, 90, 0.28) 52%, rgba(255, 150, 90, 0) 78%)',
          opacity: 'calc(var(--dawn) * 0.9)',
          transform: 'translate3d(calc(var(--tx) * 0.12px), calc(var(--ty) * 0.1px), 0)',
        }}
      />

      {/* Horizon glow tinted by the live sky */}
      <div
        className="absolute inset-0 pointer-events-none"
        style={{
          background: `radial-gradient(circle at calc(var(--sun-x) * 1%) calc(var(--sun-y) * 1%),
            ${appearance?.glow ?? 'rgba(255,180,110,0.25)'} 0%,
            rgba(255, 180, 110, 0.08) 26%,
            rgba(0, 0, 0, 0) 55%)`,
          transform: 'translate3d(calc(var(--tx) * 0.2px), calc(var(--ty) * 0.2px), 0)',
          opacity: dawnMode ? 1 : 1,
        }}
      />

      {/* Sun disc */}
      <div
        ref={sunRef}
        className="absolute rounded-full pointer-events-none"
        style={{
          left: 'calc(var(--sun-x) * 1%)',
          top: 'calc(var(--sun-y) * 1%)',
          width: 'clamp(88px, 30vw, 132px)',
          height: 'clamp(88px, 30vw, 132px)',
          transform: 'translate(-50%, -50%)',
          opacity: dawnMode ? 'var(--sun-opacity)' : appearance?.showSun ? 1 : 0,
          background:
            'radial-gradient(circle, rgba(255, 252, 240, 1) 0%, rgba(255, 226, 170, 0.95) 52%, rgba(255, 180, 110, 0) 74%)',
          boxShadow: '0 0 120px 40px rgba(255, 205, 140, 0.55)',
          willChange: 'left, top, opacity',
        }}
      />

      {/* Cloud veil */}
      <div
        ref={cloudRef}
        className="absolute inset-0 pointer-events-none"
        style={{
          opacity: appearance?.overcast ? 0.5 : 0.14,
          transform: 'translate3d(calc(var(--tx) * 0.32px), calc(var(--ty) * 0.22px), 0)',
          background: appearance?.overcast
            ? 'linear-gradient(180deg, rgba(206,210,214,0.55) 0%, rgba(170,176,182,0.35) 45%, rgba(120,124,130,0.2) 100%)'
            : 'linear-gradient(180deg, rgba(255,255,255,0.08) 0%, rgba(255,255,255,0.02) 60%, rgba(0,0,0,0) 100%)',
          willChange: 'transform',
        }}
      />

      {/* Rain, only when it is really raining */}
      {raining && (
        <div
          className="absolute inset-0 pointer-events-none opacity-20"
          style={{
            backgroundImage:
              'repeating-linear-gradient(102deg, rgba(220,235,255,0.5) 0px, rgba(220,235,255,0.5) 1px, transparent 1px, transparent 9px)',
            backgroundSize: '120% 220%',
            animation: 'somna-rain 0.9s linear infinite',
          }}
        />
      )}

      {/* Hills */}
      <div
        ref={hillsRef}
        className="absolute inset-x-0 bottom-0 pointer-events-none"
        style={{
          transform: 'translate3d(calc(var(--tx) * 0.8px), calc(var(--ty) * 0.5px), 0)',
          willChange: 'transform',
        }}
      >
        <svg viewBox="0 0 400 120" preserveAspectRatio="none" className="w-full h-[24vh]">
          <path d="M0 78 C 60 54, 120 92, 190 72 C 250 54, 300 84, 400 64 L400 120 L0 120 Z" fill="#1d1614" opacity="0.9" />
          <path d="M0 96 C 70 80, 140 106, 210 92 C 280 76, 330 100, 400 90 L400 120 L0 120 Z" fill="#120d0c" />
        </svg>
      </div>

      {/* Content */}
      <div className="relative z-10 h-full flex flex-col justify-between p-5 pt-[max(20px,env(safe-area-inset-top))] pb-[max(20px,env(safe-area-inset-bottom))]">
        <div className="text-center">
          <p className="font-mono-tabular text-4xl font-light text-[#fff8ee] drop-shadow-lg">
            {now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
          </p>
          <p className="mt-1 text-[11px] uppercase tracking-[0.2em] text-[#fff0d8] drop-shadow">
            {label ? `${label} · ` : ''}
            {conditionLabel}
          </p>
          <p className="mt-0.5 text-[10px] font-mono-tabular text-[#ffe8cc]/80">
            {sunriseAt
              ? `Sunrise ${sunriseAt.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`
              : 'Sun position from your coordinates'}
            {temperature !== null ? ` · ${temperature.toFixed(0)}°C` : ''}
          </p>
        </div>

        <div className="space-y-3 text-center">
          <p className="text-[12px] text-[#fffaf2] max-w-[320px] mx-auto leading-relaxed drop-shadow">
            {dawnMode
              ? 'It is still dark outside. This is a simulated dawn — the sun has not come up yet.'
              : 'This is the sky above you right now. Turn slowly — the sun is where it really is.'}
          </p>

          <p className="flex items-center justify-center gap-1.5 text-[9px] font-mono-tabular text-[#ffe8cc]/70">
            <ConditionIcon className="w-3 h-3" aria-hidden="true" />
            {location
              ? `${location.label} · ${location.latitude.toFixed(1)}, ${location.longitude.toFixed(1)}`
              : 'locating…'}
          </p>

          {weatherTried && settings.weatherEnabled && weather === null && (
            <p className="text-[9px] text-[#ffe8cc]/50">
              Weather unavailable — showing the sun’s real position for your location.
            </p>
          )}

          <button
            type="button"
            onClick={onClose}
            className="min-h-[50px] px-7 rounded-full bg-[#fff8ee] text-[#26170f] text-sm font-semibold inline-flex items-center gap-2 shadow-xl"
          >
            <MapPin className="w-4 h-4" aria-hidden="true" />
            Start the day
            <ArrowRight className="w-4 h-4" aria-hidden="true" />
          </button>

          <p className="text-[9px] text-[#ffe8cc]/50 leading-snug max-w-[320px] mx-auto">
            The screen is at full brightness, but a phone is still far dimmer than daylight. Morning
            daylight remains the strongest signal for your body clock.
          </p>
        </div>
      </div>
    </div>
  );
};
