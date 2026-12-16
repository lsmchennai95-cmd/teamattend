export function SummerArt({ paused }: { paused?: boolean }) {
  return (
    <svg
      className={`m-theme-svg m-theme-summer${paused ? ' is-paused' : ''}`}
      viewBox="0 0 210 105"
      width={210}
      height={105}
      aria-hidden="true"
    >
      <defs>
        <radialGradient id="ta-summer-sun" cx="50%" cy="50%" r="50%">
          <stop offset="0%" stopColor="#FBBF24" />
          <stop offset="70%" stopColor="#F59E0B" stopOpacity="0.85" />
          <stop offset="100%" stopColor="#FDE68A" stopOpacity="0" />
        </radialGradient>
      </defs>
      <circle className="m-anim-pulse-soft" cx="164" cy="38" r="34" fill="url(#ta-summer-sun)" opacity="0.45" />
      <g className="m-anim-spin-slow" style={{ transformOrigin: '164px 38px' }} stroke="#F59E0B" strokeWidth="2.5" strokeLinecap="round" opacity="0.65">
        <line x1="164" y1="8" x2="164" y2="14" />
        <line x1="164" y1="62" x2="164" y2="68" />
        <line x1="134" y1="38" x2="140" y2="38" />
        <line x1="188" y1="38" x2="194" y2="38" />
        <line x1="143" y1="17" x2="147" y2="21" />
        <line x1="181" y1="55" x2="185" y2="59" />
        <line x1="185" y1="17" x2="181" y2="21" />
        <line x1="147" y1="55" x2="143" y2="59" />
      </g>
      <circle cx="164" cy="38" r="18" fill="#FBBF24" />
      <path className="m-anim-drift" d="M104 72 H148 A10 10 0 0 0 138 56 A13 13 0 0 0 112 54 A9 9 0 0 0 104 72 Z" fill="#FFFFFF" opacity="0.82" />
    </svg>
  );
}
