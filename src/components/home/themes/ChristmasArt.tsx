export function ChristmasArt({ paused }: { paused?: boolean }) {
  return (
    <svg
      className={`m-theme-svg m-theme-christmas${paused ? ' is-paused' : ''}`}
      viewBox="0 0 210 105"
      width={210}
      height={105}
      aria-hidden="true"
    >
      <g transform="translate(152,18)">
        <polygon className="m-anim-pulse-soft" points="20,0 23,7 30,7 24,11 26,18 20,14 14,18 16,11 10,7 17,7" fill="#F59E0B" />
        <polygon points="20,14 38,40 2,40" fill="#1F9D55" opacity="0.85" />
        <polygon points="20,28 43,60 -3,60" fill="#15803D" opacity="0.82" />
        <polygon points="20,44 48,78 -8,78" fill="#166534" opacity="0.8" />
        <circle cx="16" cy="34" r="2.6" fill="#E5484D" />
        <circle cx="27" cy="48" r="2.6" fill="#FBBF24" />
        <circle cx="12" cy="58" r="2.6" fill="#FFFFFF" />
        <circle cx="30" cy="68" r="2.6" fill="#E5484D" />
      </g>
      <g className="m-anim-snow-1" fill="#FFFFFF">
        <circle cx="108" cy="22" r="2.6" opacity="0.9" />
        <circle cx="132" cy="36" r="2" opacity="0.8" />
        <circle cx="196" cy="24" r="2.4" opacity="0.85" />
      </g>
      <g className="m-anim-snow-2" fill="#BAE6FD">
        <circle cx="120" cy="54" r="2.2" opacity="0.75" />
        <circle cx="144" cy="18" r="2" opacity="0.7" />
        <circle cx="198" cy="48" r="2.2" opacity="0.75" />
      </g>
    </svg>
  );
}
