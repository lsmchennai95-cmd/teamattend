import type { ReactNode } from 'react';

export function MobileProgressRing({
  size = 272,
  strokeWidth = 14,
  progress = 0,
  dashed = false,
  label,
  children,
}: {
  size?: number;
  strokeWidth?: number;
  progress?: number;
  dashed?: boolean;
  label: string;
  children: ReactNode;
}) {
  const radius = (size - strokeWidth) / 2;
  const circumference = 2 * Math.PI * radius;
  const clamped = Math.max(0, Math.min(1, progress));
  const offset = circumference * (1 - clamped);

  return (
    <div className="m-ring-wrap" style={{ width: size, height: size }} role="region" aria-label={label}>
      <svg className="m-ring-svg" width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden="true">
        <circle
          className={dashed ? 'm-ring-track is-dashed' : 'm-ring-track'}
          cx={size / 2}
          cy={size / 2}
          r={radius}
          fill="none"
          strokeWidth={strokeWidth}
          strokeDasharray={dashed ? '6 8' : undefined}
        />
        {!dashed && clamped > 0 && (
          <circle
            className="m-ring-arc"
            cx={size / 2}
            cy={size / 2}
            r={radius}
            fill="none"
            strokeWidth={strokeWidth}
            strokeLinecap="round"
            strokeDasharray={circumference}
            strokeDashoffset={offset}
            transform={`rotate(-90 ${size / 2} ${size / 2})`}
          />
        )}
      </svg>
      <div className="m-ring-center">{children}</div>
    </div>
  );
}
