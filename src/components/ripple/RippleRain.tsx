import { RIPPLE_RAIN } from './rain-data';
import './ripple.css';

/**
 * Broken rain columns traced from the splash artboard.
 * Each column fades in on its own delay. Stroke ends fade via the
 * bounding-box gradient. Motion is opacity plus a few pixels of
 * translate, and it turns off under prefers-reduced-motion.
 * Add `ripple-static` on an ancestor to freeze every column visible
 * for still comparisons.
 */
export default function RippleRain() {
  return (
    <svg
      className="ripple-rain"
      viewBox="0 0 691 1536"
      preserveAspectRatio="xMidYMid slice"
      aria-hidden="true"
    >
      <defs>
        <linearGradient
          id="ripple-rain-fade"
          gradientUnits="objectBoundingBox"
          x1="0"
          y1="0"
          x2="0"
          y2="1"
        >
          <stop offset="0" stopColor="#d2d8de" stopOpacity="0" />
          <stop offset="0.18" stopColor="#d2d8de" stopOpacity="1" />
          <stop offset="0.82" stopColor="#d2d8de" stopOpacity="1" />
          <stop offset="1" stopColor="#d2d8de" stopOpacity="0" />
        </linearGradient>
      </defs>
      {RIPPLE_RAIN.map((col, i) => (
        <g
          key={col.x}
          className="ripple-rain-col"
          style={{
            animationDelay: `${(i * 0.37) % 8}s`,
            animationDuration: `${7.2 + (i % 4) * 0.85}s`,
          }}
        >
          {col.spans.map(([y, h]) => (
            <rect
              key={`${col.x}-${y}`}
              x={col.x - 0.5}
              y={y}
              width={1}
              height={h}
              fill="url(#ripple-rain-fade)"
            />
          ))}
        </g>
      ))}
    </svg>
  );
}
