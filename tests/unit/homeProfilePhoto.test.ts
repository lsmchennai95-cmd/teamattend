import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { SupabaseClient } from '@supabase/supabase-js';
import { describe, expect, it, vi } from 'vitest';
import { HomeHeader } from '@/features/dashboard/employee/components/home/HomeHeader';
import {
  createSupabaseProfilePhotoService,
  subscribeProfilePhotoChange,
} from '@/services/profile/profilePhoto.service';

describe('Employee Home page — profile photo fetching & rendering', () => {
  it('renders the profile image in HomeHeader when photoUrl is provided and initials otherwise', () => {
    const withPhoto = renderToStaticMarkup(
      createElement(HomeHeader, {
        name: 'Madhan',
        photoUrl: 'https://example.supabase.co/signed-avatar',
        hasUnreadNotifications: false,
        onOpenNotifications: () => {},
      }),
    );
    expect(withPhoto).toContain('<img src="https://example.supabase.co/signed-avatar" alt="Madhan"');
    expect(withPhoto).not.toContain('>MA<');

    const withoutPhoto = renderToStaticMarkup(
      createElement(HomeHeader, {
        name: 'Madhan',
        photoUrl: null,
        hasUnreadNotifications: false,
        onOpenNotifications: () => {},
      }),
    );
    expect(withoutPhoto).not.toContain('alt="Madhan"');
    expect(withoutPhoto).toContain('>MA<');
  });

  it('notifies subscribers on upload/remove and supports force refresh on getUrl', async () => {
    let seq = 0;
    const createSignedUrl = vi.fn().mockImplementation(async () => ({
      data: { signedUrl: `https://example.supabase.co/signed-${++seq}` },
      error: null,
    }));
    const upload = vi.fn().mockResolvedValue({ data: {}, error: null });
    const remove = vi.fn().mockResolvedValue({ data: [], error: null });
    const rpc = vi.fn().mockResolvedValue({ data: null, error: null });

    const fakeClient = {
      storage: { from: vi.fn(() => ({ upload, remove, createSignedUrl })) },
      rpc,
    } as unknown as SupabaseClient;

    const svc = createSupabaseProfilePhotoService(fakeClient);
    const events: Array<{ uid: string; url: string | null }> = [];
    const unsubscribe = subscribeProfilePhotoChange((uid, url) => {
      events.push({ uid, url });
    });

    try {
      const first = await svc.getUrl('uid-1');
      expect(first).toBe('https://example.supabase.co/signed-1');
      expect(await svc.getUrl('uid-1')).toBe('https://example.supabase.co/signed-1');
      expect(createSignedUrl).toHaveBeenCalledTimes(1);

      const forced = await svc.getUrl('uid-1', { force: true });
      expect(forced).toBe('https://example.supabase.co/signed-2');
      expect(createSignedUrl).toHaveBeenCalledTimes(2);

      const uploaded = await svc.upload('uid-1', new Blob([new Uint8Array([1, 2])], { type: 'image/webp' }));
      expect(uploaded).toBe('https://example.supabase.co/signed-3');

      await svc.remove('uid-1');
      expect(events).toEqual([
        { uid: 'uid-1', url: 'https://example.supabase.co/signed-3' },
        { uid: 'uid-1', url: null },
      ]);
    } finally {
      unsubscribe();
    }
  });

  it('wires useProfilePhotoUrl into EmployeeHomeMobile and refreshes on pull-to-refresh', () => {
    const homeSrc = readFileSync(
      resolve(process.cwd(), 'src/features/dashboard/employee/EmployeeHomeMobile.tsx'),
      'utf8',
    );
    expect(homeSrc).toContain('useProfilePhotoUrl(profile?.uid)');
    expect(homeSrc).toContain('retryPhoto(true)');
    expect(homeSrc).toContain('photoUrl={photoUrl}');

    const hookSrc = readFileSync(
      resolve(process.cwd(), 'src/hooks/useProfilePhotoUrl.ts'),
      'utf8',
    )
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/\/\/.*$/gm, '');
    expect(hookSrc).not.toContain('localStorage');
    expect(hookSrc).not.toContain('sessionStorage');
  });
});
