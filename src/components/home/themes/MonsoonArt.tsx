export function MonsoonArt({ paused }: { paused?: boolean }) {
  return (
    <svg
      className={`m-theme-svg m-theme-monsoon${paused ? ' is-paused' : ''}`}
      viewBox="0 0 210 105"
      width={210}
      height={105}
      aria-hidden="true"
    >
      <g className="m-anim-drift">
        <path
          d="M106 54 H182 A14 14 0 0 0 174 30 A18 18 0 0 0 138 24 A13 13 0 0 0 112 32 A11 11 0 0 0 106 54 Z"
          fill="#67B3AA"
          opacity="0.72"
        />
        <path
          d="M92 60 H152 A10 10 0 0 0 144 42 A14 14 0 0 0 114 40 A10 10 0 0 0 92 60 Z"
          fill="#99D5CE"
          opacity="0.88"
        />
      </g>
      <g className="m-anim-rain-1" stroke="#0F9F85" strokeWidth="2.2" strokeLinecap="round" opacity="0.65">
        <line x1="112" y1="68" x2="107" y2="80" />
        <line x1="138" y1="66" x2="133" y2="78" />
        <line x1="164" y1="68" x2="159" y2="80" />
      </g>
      <g className="m-anim-rain-2" stroke="#14B8A6" strokeWidth="2" strokeLinecap="round" opacity="0.55">
        <line x1="125" y1="74" x2="120" y2="86" />
        <line x1="151" y1="72" x2="146" y2="84" />
        <line x1="176" y1="74" x2="171" y2="86" />
      </g>
    </svg>
  );
}
