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

  const size = 148;
  const center = size / 2;
  const strokeWidth = 10;
  const trackRadius = (size - strokeWidth) / 2 - 4;
  const circumference = 2 * Math.PI * trackRadius;
  const clamped = Math.max(0, Math.min(1, progress));
  const offset = circumference * (1 - clamped);

  return (
    <div className="m-hero-ring">
      <svg className="m-hero-ring-svg" viewBox={`0 0 ${size} ${size}`} aria-hidden="true">
        <defs>
          <linearGradient id={gradId} x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stopColor="#E9D5FF" />
            <stop offset="55%" stopColor="#C4B5FD" />
            <stop offset="100%" stopColor="#7DD3FC" />
          </linearGradient>
        </defs>

        <circle
          cx={center}
          cy={center}
          r={trackRadius}
          fill="rgba(255, 255, 255, 0.06)"
          stroke="rgba(255, 255, 255, 0.16)"
          strokeWidth={strokeWidth}
        />

        {clamped > 0 && (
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
        )}
      </svg>

      <div className="m-hero-ring-center">{children}</div>
    </div>
  );
}
