import { useState } from 'react';

interface ThemeAssetImgProps {
  src: string;
  width: number;
  height: number;
  className: string;
}

function ThemeAssetImg({ src, width, height, className }: ThemeAssetImgProps) {
  const [failed, setFailed] = useState(false);
  if (failed) return null;

  return (
    <img
      src={src}
      width={width}
      height={height}
      alt=""
      aria-hidden="true"
      decoding="async"
      draggable={false}
      className={className}
      onError={() => setFailed(true)}
    />
  );
}

/** Greeting block illustration: snow-dusted tree with gift box and pinecones. */
export function ChristmasArt({ paused }: { paused?: boolean }) {
  return (
    <div className={`m-xmas-tree-wrap${paused ? ' is-paused' : ''}`} aria-hidden="true">
      <ThemeAssetImg
        src="/theme/christmas/02_christmas_tree_gift.webp"
        width={1100}
        height={819}
        className="m-xmas-tree-img"
      />
    </div>
  );
}

/** Full-viewport fixed Christmas atmosphere: gradient sky, fog, warm bokeh & snowdrift footer behind nav/content. */
export function ChristmasBackground() {
  return (
    <div className="m-xmas-bg" aria-hidden="true">
      <span className="m-xmas-fog m-xmas-fog-tr" />
      <span className="m-xmas-fog m-xmas-fog-l" />
      <span className="m-xmas-fog m-xmas-fog-mid" />
      <span className="m-xmas-bokeh m-xmas-bokeh-1" />
      <span className="m-xmas-bokeh m-xmas-bokeh-2" />
      <span className="m-xmas-bokeh m-xmas-bokeh-3" />
      <ThemeAssetImg
        src="/theme/christmas/05_snowdrift_footer.webp"
        width={1400}
        height={490}
        className="m-xmas-snow-footer"
      />
    </div>
  );
}

/** Page-anchored top-right pine branch (scrolls with page, extends into status bar area). */
export function ChristmasTopPine() {
  return (
    <ThemeAssetImg
      src="/theme/christmas/01_top_pine_lights.webp"
      width={1400}
      height={531}
      className="m-xmas-top-pine"
    />
  );
}

/** Subtle pinecone & berry sprig tucked into the bottom-right corner of the "This Month" stat card. */
export function ChristmasSummarySprig() {
  return (
    <ThemeAssetImg
      src="/theme/christmas/04_pinecone_berry_sprig.webp"
      width={800}
      height={501}
      className="m-xmas-stat-sprig"
    />
  );
}

const HERO_SNOWFLAKES = [
  { id: 'sf-1', cls: 'm-xmas-sf-1', glyph: '❄' },
  { id: 'sf-2', cls: 'm-xmas-sf-2', glyph: '❄' },
  { id: 'sf-3', cls: 'm-xmas-sf-3', glyph: '❄' },
  { id: 'sf-4', cls: 'm-xmas-sf-4', glyph: '❄' },
  { id: 'sf-5', cls: 'm-xmas-sf-5', glyph: '❄' },
] as const;

/** Hero card Christmas decorations: bottom frost mist, drifting snowflake glyphs, and corner ornament. */
export function ChristmasHeroDecor() {
  return (
    <div className="m-xmas-hero-decor" aria-hidden="true">
      <span className="m-xmas-hero-frost" />
      {HERO_SNOWFLAKES.map((sf) => (
        <span key={sf.id} className={`m-xmas-sf ${sf.cls}`}>
          {sf.glyph}
        </span>
      ))}
      <ThemeAssetImg
        src="/theme/christmas/03_red_bauble_pine_sprig.webp"
        width={900}
        height={518}
        className="m-xmas-hero-ornament"
      />
    </div>
  );
}
