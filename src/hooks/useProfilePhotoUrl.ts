import { useCallback, useEffect, useState } from 'react';
import {
  profilePhotoService,
  subscribeProfilePhotoChange,
} from '@/services/profile/profilePhoto.service';

/**
 * Fetches the signed profile photo URL for `authUid` using the in-memory-cached
 * `profilePhotoService` and stays in sync when the photo is uploaded or removed.
 * Never persists signed URLs in localStorage or sessionStorage.
 */
export function useProfilePhotoUrl(authUid?: string): {
  photoUrl: string | null;
  retry: (force?: boolean) => void;
} {
  const [photoUrl, setPhotoUrl] = useState<string | null>(null);
  const [fetchNonce, setFetchNonce] = useState<{ count: number; force: boolean }>({
    count: 0,
    force: false,
  });

  useEffect(() => {
    if (!authUid) {
      setPhotoUrl(null);
      return undefined;
    }

    let active = true;
    void profilePhotoService
      .getUrl(authUid, fetchNonce.force ? { force: true } : undefined)
      .then((url) => {
        if (active) setPhotoUrl(url);
      })
      .catch(() => {
        if (active) setPhotoUrl(null);
      });

    return () => {
      active = false;
    };
  }, [authUid, fetchNonce]);

  useEffect(() => {
    if (!authUid) return undefined;
    return subscribeProfilePhotoChange((changedUid, nextUrl) => {
      if (changedUid === authUid) {
        setPhotoUrl(nextUrl);
      }
    });
  }, [authUid]);

  const retry = useCallback((force = true) => {
    setFetchNonce((prev) => ({ count: prev.count + 1, force }));
  }, []);

  return { photoUrl, retry };
}
