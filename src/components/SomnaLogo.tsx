import React from 'react';

interface SomnaLogoProps {
  className?: string;
  size?: number;
}

/** Crescent and star. Generated together with the launcher icon so they stay identical. */
export const SomnaLogo: React.FC<SomnaLogoProps> = ({ className = 'w-6 h-6', size }) => (
  <svg
    viewBox="22 27 56 56"
    xmlns="http://www.w3.org/2000/svg"
    className={className}
    style={size ? { width: size, height: size } : undefined}
    role="img"
    aria-label="Honeyrise"
  >
    <defs>
      <linearGradient id="somnaMoon" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0%" stopColor="#F2B36B" />
        <stop offset="100%" stopColor="#E0893F" />
      </linearGradient>
    </defs>
    <path d="M72.36,63.72 L71.31,66.04 L70.03,68.23 L68.51,70.27 L66.80,72.14 L64.89,73.82 L62.82,75.29 L60.60,76.53 L58.26,77.53 L55.83,78.28 L53.34,78.77 L50.81,78.99 L48.27,78.94 L45.75,78.62 L43.27,78.04 L40.87,77.20 L38.58,76.11 L36.41,74.78 L34.39,73.23 L32.55,71.48 L30.91,69.55 L29.48,67.45 L28.28,65.21 L27.32,62.85 L26.62,60.41 L26.18,57.91 L26.00,55.37 L26.10,52.83 L26.46,50.32 L27.09,47.85 L27.97,45.47 L29.10,43.20 L30.47,41.05 L32.05,39.07 L33.84,37.26 L35.80,35.65 L37.93,34.26 L40.19,33.10 L42.56,32.18 L45.02,31.52 L47.53,31.13 L46.35,32.17 L45.25,33.30 L44.24,34.51 L43.33,35.80 L42.52,37.15 L41.82,38.56 L41.23,40.01 L40.75,41.51 L40.38,43.05 L40.14,44.60 L40.02,46.17 L40.01,47.75 L40.13,49.32 L40.37,50.87 L40.73,52.41 L41.20,53.91 L41.79,55.37 L42.48,56.78 L43.29,58.14 L44.19,59.42 L45.20,60.64 L46.29,61.77 L47.46,62.82 L48.72,63.77 L50.04,64.63 L51.42,65.38 L52.86,66.02 L54.34,66.55 L55.86,66.97 L57.41,67.27 L58.97,67.44 L60.55,67.50 L62.12,67.44 L63.68,67.25 L65.23,66.95 L66.75,66.53 L68.23,65.99 L69.66,65.34 L71.04,64.58 Z" fill="url(#somnaMoon)" />
    <circle cx="68.0" cy="40.0" r="3.4" fill="#F4E3C8" />
  </svg>
);
