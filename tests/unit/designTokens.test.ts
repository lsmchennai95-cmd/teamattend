import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

function parseTokens(css: string): Map<string, string> {
  const map = new Map<string, string>();
  for (const match of css.matchAll(/(--ta-[a-z0-9-]+)\s*:\s*(#[0-9a-fA-F]{6})\s*;/g)) {
    map.set(match[1], match[2].toLowerCase());
  }
  return map;
}

function relativeLuminance(hex: string): number {
  const r = parseInt(hex.slice(1, 3), 16) / 255;
  const g = parseInt(hex.slice(3, 5), 16) / 255;
  const b = parseInt(hex.slice(5, 7), 16) / 255;
  const toLinear = (c: number) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  return 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);
}

function contrastRatio(fgHex: string, bgHex: string): number {
  const l1 = relativeLuminance(fgHex);
  const l2 = relativeLuminance(bgHex);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

describe('design token WCAG AA contrast audit', () => {
  const css = readFileSync(path.resolve('src/styles/tokens.css'), 'utf8');
  const tokens = parseTokens(css);
  const get = (name: string) => {
    const v = tokens.get(name);
    if (!v) throw new Error(`Missing token ${name}`);
    return v;
  };

  const bodyPairs: Array<[string, string, string]> = [
    ['Body text on card', '--ta-text', '--ta-card'],
    ['Body text on page bg', '--ta-text', '--ta-bg'],
    ['Muted text on card', '--ta-muted', '--ta-card'],
    ['Muted text on page bg', '--ta-muted', '--ta-bg'],
    ['Sidebar text on navy', '--ta-sidebar-text', '--ta-navy'],
    ['Sidebar muted on navy', '--ta-sidebar-muted', '--ta-navy'],
    ['Sidebar text on inner card', '--ta-sidebar-text', '--ta-navy-card'],
    ['Sidebar muted on inner card', '--ta-sidebar-muted', '--ta-navy-card'],
    ['White text on primary accent', '--ta-card', '--ta-primary'],
    ['White text on primary hover', '--ta-card', '--ta-primary-hover'],
    ['White text on violet gradient stop', '--ta-card', '--ta-violet'],
    ['Present text on tile', '--ta-present-fg', '--ta-present-bg'],
    ['Present text on calendar cell', '--ta-present-cal-fg', '--ta-present-cal-bg'],
    ['Late text on tile', '--ta-late-fg', '--ta-late-bg'],
    ['Late text on calendar cell', '--ta-late-cal-fg', '--ta-late-cal-bg'],
    ['Mobile Late text on tile', '--ta-m-late-fg', '--ta-m-late-bg'],
    ['Paid sandwich Sunday text on orange', '--ta-sandwich-leave-fg', '--ta-sandwich-leave-bg'],
    ['Paid holiday sandwich text on pink', '--ta-holiday-sandwich-leave-fg', '--ta-holiday-sandwich-leave-bg'],
    ['Non-late amber chip text on soft amber', '--ta-m-amber-fg', '--ta-m-amber-bg'],
    ['Leave text on tile', '--ta-leave-fg', '--ta-leave-bg'],
    ['Info/balance text on tile', '--ta-info-fg', '--ta-info-bg'],
    ['Holiday text on cell', '--ta-holiday-fg', '--ta-holiday-bg'],
    ['Danger text on soft background', '--ta-danger-fg', '--ta-danger-bg'],
    ['White text on solid danger button', '--ta-card', '--ta-danger-solid'],
  ];

  for (const [label, fgToken, bgToken] of bodyPairs) {
    it(`${label} (${fgToken} on ${bgToken}) meets WCAG AA (>= 4.5:1)`, () => {
      const ratio = contrastRatio(get(fgToken), get(bgToken));
      expect(ratio).toBeGreaterThanOrEqual(4.5);
    });
  }
});
