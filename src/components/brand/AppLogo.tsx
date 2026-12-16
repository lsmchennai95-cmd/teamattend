interface AppLogoProps {
  variant?: 'full' | 'mark';
  size?: number;
  height?: number;
  className?: string;
}

/**
 * Brand logo image component using static assets under /brand/.
 * Always renders explicit width/height attributes to prevent layout shift.
 */
export function AppLogo({
  variant = 'mark',
  size = 44,
  height = 40,
  className = '',
}: AppLogoProps) {
  if (variant === 'full') {
    const computedWidth = Math.round(height * 3);
    return (
      <img
        src="/brand/teamattend-logo-full.png"
        alt="TeamAttend"
        width={computedWidth}
        height={height}
        className={`ta-logo-full ${className}`.trim()}
        decoding="async"
      />
    );
  }

  return (
    <img
      src="/brand/teamattend-mark.png"
      alt="TeamAttend"
      width={size}
      height={size}
      className={`ta-logo-mark ${className}`.trim()}
      decoding="async"
    />
  );
}
