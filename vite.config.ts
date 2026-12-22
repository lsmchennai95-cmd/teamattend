/// <reference types="vitest/config" />
import { readFileSync } from 'node:fs';
import { fileURLToPath, URL } from 'node:url';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';
import { defineConfig } from 'vite';

const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')) as {
  version?: string;
};
const appVersion = pkg.version ?? '0.1.0';
const appBuildTime = new Date().toISOString();

export default defineConfig({
  define: {
    __APP_VERSION__: JSON.stringify(appVersion),
    __APP_BUILD_TIME__: JSON.stringify(appBuildTime),
  },
  plugins: [
    react(),
    VitePWA({
      strategies: 'injectManifest',
      srcDir: 'src',
      filename: 'sw.ts',
      registerType: 'prompt',
      devOptions: {
        enabled: false,
      },
      manifest: {
        id: '/',
        name: 'TeamAttend',
        short_name: 'TeamAttend',
        description: 'Employee attendance, leave and workforce tracking.',
        start_url: '/',
        scope: '/',
        display: 'standalone',
        theme_color: '#5B3FD6',
        background_color: '#F6F4FD',
        icons: [
          {
            src: '/brand/christmas-icon-v2-192.png',
            sizes: '192x192',
            type: 'image/png',
            purpose: 'any',
          },
          {
            src: '/brand/christmas-icon-v2-512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'any',
          },
          {
            src: '/brand/christmas-icon-v2-maskable-512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'maskable',
          },
        ],
      },
      injectManifest: {
        // Precache essential app shell assets only (avoid trapping old unversioned icons
        // or duplicating manifest.webmanifest). Never cache Supabase auth or API responses.
        globPatterns: ['**/*.{js,css,html,svg,png,ico,woff,woff2}'],
        globIgnores: [
          'pwa-192x192.png',
          'pwa-512x512.png',
          'pwa-maskable-512x512.png',
          'apple-touch-icon.png',
          'brand/apple-touch-icon.png',
          'brand/icon-192.png',
          'brand/icon-512.png',
          'brand/icon-maskable-512.png',
          'brand/favicon-32.png',
          'brand/favicon-64.png',
          // Root fallbacks, the full-size artwork master and the standard (non-seasonal) icon set
          // stay deployed but are not referenced, so they must not be downloaded into the precache.
          'favicon.ico',
          'favicon.svg',
          'favicon-32x32.png',
          'favicon-64x64.png',
          'brand/chris_icon.png',
          'brand/apple-touch-icon-v2.png',
          'brand/favicon-32-v2.png',
          'brand/favicon-64-v2.png',
          'brand/icon-192-v2.png',
          'brand/icon-512-v2.png',
          'brand/icon-maskable-512-v2.png',
        ],
      },
    }),
  ],
  resolve: {
    alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) },
  },
  build: {
    rollupOptions: {
      output: {
        // Keep large, rarely-changing vendor code in separate cacheable chunks.
        manualChunks: {
          supabase: ['@supabase/supabase-js'],
          charts: ['recharts'],
          react: ['react', 'react-dom', 'react-router-dom'],
        },
      },
    },
  },
  test: {
    include: ['tests/unit/**/*.test.ts'],
    environment: 'node',
  },
});
