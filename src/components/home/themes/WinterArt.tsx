export function WinterArt({ paused }: { paused?: boolean }) {
  return (
    <svg
      className={`m-theme-svg m-theme-winter${paused ? ' is-paused' : ''}`}
      viewBox="0 0 210 105"
      width={210}
      height={105}
      aria-hidden="true"
    >
      <defs>
        <linearGradient id="ta-winter-hill" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="#CBE1FF" stopOpacity="0.85" />
          <stop offset="100%" stopColor="#DDEAFF" stopOpacity="0.3" />
        </linearGradient>
      </defs>
      <path d="M55 105 Q105 64 155 92 T210 80 L210 105 Z" fill="url(#ta-winter-hill)" />
      <g transform="translate(154,34)">
        <polygon points="18,0 36,30 0,30" fill="#7CA7E8" opacity="0.72" />
        <polygon points="18,16 40,52 -4,52" fill="#5D8AD4" opacity="0.65" />
        <rect x="15" y="52" width="6" height="10" rx="2" fill="#476CA8" opacity="0.6" />
      </g>
      <g className="m-anim-snow-1" fill="#5B8DEF">
        <circle cx="96" cy="22" r="2.8" opacity="0.75" />
        <circle cx="132" cy="14" r="2.2" opacity="0.65" />
        <circle cx="186" cy="20" r="2.6" opacity="0.7" />
      </g>
      <g className="m-anim-snow-2" fill="#93C5FD">
        <circle cx="114" cy="40" r="2" opacity="0.85" />
        <circle cx="150" cy="26" r="2.4" opacity="0.7" />
        <circle cx="198" cy="42" r="2" opacity="0.75" />
      </g>
    </svg>
  );
}
