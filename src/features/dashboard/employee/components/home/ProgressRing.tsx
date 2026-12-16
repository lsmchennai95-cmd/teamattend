import { useId, type ReactNode } from 'react';

export function ProgressRing({
  progress,
  children,
}: {
  progress: number;
  children: ReactNode;
}) {
  const uid = useId().replace(/:/g, '');
  const gradId = `ta-hero-grad-${uid}`;
  const glowId = `ta-hero-glow-${uid}`;

  const size = 244;
  const center = size / 2;
  const outerRadius = 118;
  const trackRadius = 99;
  const innerRadius = 84;
  const strokeWidth = 14;
  const circumference = 2 * Math.PI * trackRadius;
  const clamped = Math.max(0, Math.min(1, progress));
  const offset = circumference * (1 - clamped);

  return (
    <div className="m-hero-ring">
      <svg className="m-hero-ring-svg" viewBox={`0 0 ${size} ${size}`} aria-hidden="true">
        <defs>
          <linearGradient id={gradId} x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stopColor="#C4B5FD" />
            <stop offset="100%" stopColor="#7DD3FC" />
          </linearGradient>
          <filter id={glowId} x="-25%" y="-25%" width="150%" height="150%">
            <feGaussianBlur stdDeviation="4" />
          </filter>
        </defs>

        <circle
          cx={center}
          cy={center}
          r={outerRadius}
          fill="none"
          stroke="rgba(255, 255, 255, 0.10)"
          strokeWidth={2}
          strokeDasharray="2 7"
        />

        <circle
          cx={center}
          cy={center}
          r={trackRadius}
          fill="none"
          stroke="rgba(255, 255, 255, 0.12)"
          strokeWidth={strokeWidth}
        />

        {clamped > 0 && (
          <>
            <circle
              className="m-hero-arc-glow"
              cx={center}
              cy={center}
              r={trackRadius}
              fill="none"
              stroke={`url(#${gradId})`}
              strokeWidth={strokeWidth}
              strokeLinecap="round"
              strokeDasharray={circumference}
              strokeDashoffset={offset}
              transform={`rotate(-90 ${center} ${center})`}
              opacity={0.55}
              filter={`url(#${glowId})`}
            />
            <circle
              className="m-hero-arc"
              cx={center}
              cy={center}
              r={trackRadius}
              fill="none"
              stroke={`url(#${gradId})`}
              strokeWidth={strokeWidth}
              strokeLinecap="round"
              strokeDasharray={circumference}
              strokeDashoffset={offset}
              transform={`rotate(-90 ${center} ${center})`}
            />
          </>
        )}

        <circle
          cx={center}
          cy={center}
          r={innerRadius}
          fill="rgba(255, 255, 255, 0.06)"
          stroke="rgba(255, 255, 255, 0.14)"
          strokeWidth={1}
        />
      </svg>

      <div className="m-hero-ring-center">{children}</div>
    </div>
  );
}
