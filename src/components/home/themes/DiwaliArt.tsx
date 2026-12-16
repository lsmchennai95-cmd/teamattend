export function DiwaliArt({ paused }: { paused?: boolean }) {
  return (
    <svg
      className={`m-theme-svg m-theme-diwali${paused ? ' is-paused' : ''}`}
      viewBox="0 0 210 105"
      width={210}
      height={105}
      aria-hidden="true"
    >
      <g className="m-anim-sparkle" fill="#F59E0B">
        <circle cx="118" cy="24" r="2.5" opacity="0.8" />
        <circle cx="144" cy="14" r="2" opacity="0.65" />
        <circle cx="192" cy="28" r="2.5" opacity="0.75" />
        <circle cx="128" cy="48" r="1.8" opacity="0.6" />
      </g>
      <g transform="translate(156,54)">
        <ellipse className="m-anim-flame" cx="12" cy="-2" rx="11" ry="15" fill="#FDE68A" opacity="0.55" />
        <path
          className="m-anim-flame"
          d="M12 -14 C18 -6 18 3 12 6 C6 3 6 -6 12 -14 Z"
          fill="#F59E0B"
        />
        <path d="M12 -8 C15 -3 15 2 12 4 C9 2 9 -3 12 -8 Z" fill="#FEF08A" />
        <path d="M-8 10 Q12 24 32 10 L26 24 Q12 30 -2 24 Z" fill="#9333EA" opacity="0.88" />
        <ellipse cx="12" cy="10" rx="20" ry="4.5" fill="#A855F7" opacity="0.8" />
      </g>
      <g transform="translate(106,12)">
        <line x1="12" y1="0" x2="12" y2="12" stroke="#9333EA" strokeWidth="1.5" opacity="0.6" />
        <polygon points="4,12 20,12 23,28 12,36 1,28" fill="#C084FC" opacity="0.82" />
        <circle className="m-anim-pulse-soft" cx="12" cy="22" r="4" fill="#FEF08A" />
      </g>
    </svg>
  );
}
