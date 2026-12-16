export function SpringArt({ paused }: { paused?: boolean }) {
  return (
    <svg
      className={`m-theme-svg m-theme-spring${paused ? ' is-paused' : ''}`}
      viewBox="0 0 210 105"
      width={210}
      height={105}
      aria-hidden="true"
    >
      <path
        d="M92 98 Q138 66 196 34"
        fill="none"
        stroke="#B46894"
        strokeWidth="3.2"
        strokeLinecap="round"
        opacity="0.55"
      />
      <g className="m-anim-petal-1" transform="translate(148,38)">
        <circle cx="0" cy="-7" r="6" fill="#F9A8D4" />
        <circle cx="7" cy="-2" r="6" fill="#FBCFE8" />
        <circle cx="4" cy="6" r="6" fill="#F472B6" opacity="0.85" />
        <circle cx="-5" cy="5" r="6" fill="#F9A8D4" />
        <circle cx="-7" cy="-2" r="6" fill="#FBCFE8" />
        <circle cx="0" cy="0" r="3" fill="#FBBF24" />
      </g>
      <g className="m-anim-petal-2" transform="translate(182,56) scale(0.8)">
        <circle cx="0" cy="-7" r="6" fill="#F472B6" opacity="0.8" />
        <circle cx="7" cy="-2" r="6" fill="#FBCFE8" />
        <circle cx="4" cy="6" r="6" fill="#F9A8D4" />
        <circle cx="-5" cy="5" r="6" fill="#FBCFE8" />
        <circle cx="-7" cy="-2" r="6" fill="#F9A8D4" />
        <circle cx="0" cy="0" r="3" fill="#FBBF24" />
      </g>
      <ellipse className="m-anim-drift" cx="116" cy="30" rx="5" ry="2.5" transform="rotate(-24 116 30)" fill="#F472B6" opacity="0.7" />
      <ellipse className="m-anim-drift" cx="132" cy="70" rx="4.5" ry="2.2" transform="rotate(18 132 70)" fill="#EC4899" opacity="0.55" />
    </svg>
  );
}
