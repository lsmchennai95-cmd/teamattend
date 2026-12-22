import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const read = (file: string) => readFileSync(resolve(process.cwd(), file));
const text = (file: string) => read(file).toString('utf8');

const ICON = '/brand/christmas-icon-v2-';
const PNG_SIGNATURE = '89504e470d0a1a0a';
const RGB = 2;
const RGBA = 6;

/** Icon sources declared in the vite-plugin-pwa manifest, in order. */
function manifestIcons() {
  const icons = text('vite.config.ts').match(/icons: \[([\s\S]*?)\n {8}\]/)?.[1] ?? '';
  return [...icons.matchAll(/src: '([^']+)',\s+sizes: '(\d+)x\d+',\s+type: 'image\/png',\s+purpose: '(\w+)'/g)].map(
    ([, src, size, purpose]) => ({ src, size: Number(size), purpose }),
  );
}

describe('Christmas app icon configuration', () => {
  it.each([
    [`${ICON}32.png`, 32, RGBA],
    [`${ICON}64.png`, 64, RGBA],
    [`${ICON}192.png`, 192, RGBA],
    [`${ICON}512.png`, 512, RGBA],
    // iOS paints transparency black and Android masks to the edge, so these two must be opaque.
    [`${ICON}apple-180.png`, 180, RGB],
    [`${ICON}maskable-512.png`, 512, RGB],
  ])('%s is a valid %ipx PNG', (src, size, colorType) => {
    const png = read(`public${src}`);
    expect(png.subarray(0, 8).toString('hex')).toBe(PNG_SIGNATURE);
    expect(png.readUInt32BE(16)).toBe(size);
    expect(png.readUInt32BE(20)).toBe(size);
    expect(png[25]).toBe(colorType);
  });

  it('declares only the versioned Christmas icons in the manifest and keeps app identity unchanged', () => {
    expect(manifestIcons()).toEqual([
      { src: `${ICON}192.png`, size: 192, purpose: 'any' },
      { src: `${ICON}512.png`, size: 512, purpose: 'any' },
      { src: `${ICON}maskable-512.png`, size: 512, purpose: 'maskable' },
    ]);
    const cfg = text('vite.config.ts');
    for (const line of ["id: '/'", "start_url: '/'", "scope: '/'", "display: 'standalone'", "name: 'TeamAttend'"]) {
      expect(cfg).toContain(line);
    }
  });

  it('links only existing Christmas icons from index.html and offline.html', () => {
    for (const page of ['index.html', 'public/offline.html']) {
      const links = text(page).match(/<link rel="(?:icon|apple-touch-icon)"[^>]*>/g) ?? [];
      expect(links.length).toBeGreaterThan(0);
      for (const link of links) {
        const href = link.match(/href="([^"]+)"/)?.[1] ?? '';
        expect(href.startsWith(ICON)).toBe(true);
        expect(existsSync(resolve(process.cwd(), `public${href}`))).toBe(true);
      }
      expect(text(page)).toContain(`rel="apple-touch-icon" sizes="180x180" href="${ICON}apple-180.png"`);
    }
    expect(text('src/components/pwa/InstallPromptBanner.tsx')).toContain(`${ICON}64.png`);
  });

  it('serves the same artwork from the unversioned root fallbacks', () => {
    for (const [fallback, versioned] of [
      ['favicon-32x32.png', '32.png'],
      ['favicon-64x64.png', '64.png'],
      ['apple-touch-icon.png', 'apple-180.png'],
      ['pwa-192x192.png', '192.png'],
      ['pwa-512x512.png', '512.png'],
      ['pwa-maskable-512x512.png', 'maskable-512.png'],
    ]) {
      expect(read(`public/${fallback}`).equals(read(`public${ICON}${versioned}`))).toBe(true);
    }
    // ICO header: reserved 0, type 1 (icon), three embedded sizes.
    expect(read('public/favicon.ico').subarray(0, 6).toString('hex')).toBe('000001000300');
  });

  it('revalidates the manifest, caches versioned icons long-term and fallbacks briefly', () => {
    const headers = text('public/_headers').replace(/\r\n/g, '\n');
    const immutable = 'Cache-Control: public, max-age=31536000, immutable';
    const short = 'Cache-Control: public, max-age=3600, must-revalidate';
    expect(headers).toMatch(/\/manifest\.webmanifest\n.*\n {2}Cache-Control: public, max-age=0, must-revalidate/);
    expect(headers).toContain(`${ICON}*\n  ${immutable}`);
    for (const path of ['/favicon.ico', '/favicon-*.png', '/apple-touch-icon.png', '/pwa-*.png']) {
      expect(headers).toContain(`${path}\n  ${short}`);
    }
  });

  it('keeps unreferenced icons and the large master out of the precache, and the master unmodified', () => {
    const ignores = text('vite.config.ts').match(/globIgnores: \[([\s\S]*?)\n {8}\]/)?.[1] ?? '';
    for (const file of ['brand/chris_icon.png', 'favicon.ico', 'pwa-512x512.png', 'brand/icon-512-v2.png']) {
      expect(ignores).toContain(`'${file}'`);
    }
    expect(ignores).not.toContain('christmas-icon');
    expect(createHash('sha1').update(read('public/brand/chris_icon.png')).digest('hex')).toBe(
      'd86d7032d852e77bc05992b8372360caf38aebf9',
    );
  });
});
