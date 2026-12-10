import { useEffect, useState, type ReactNode } from 'react';
import { firebaseReady, subscribeToAuth } from '@/lib/firebase';
import { NO_CLAIMS } from '@/lib/permissions';
import { toErrorMessage } from '@/utils/errors';
import { initialSession, SessionContext } from '../hooks/useSession';
import { loadSessionDetails } from '../services/authService';
import type { Session } from '../types';

export function SessionProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session>({ ...initialSession, loading: firebaseReady });

  useEffect(() => {
    let active = true;
    const unsubscribe = subscribeToAuth(async (user) => {
      if (!user) {
        setSession({ ...initialSession, loading: false });
        return;
      }
      setSession((s) => ({ ...s, user, loading: true }));
      try {
        const details = await loadSessionDetails(user);
        if (active) setSession({ user, ...details, loading: false, error: null });
      } catch (error) {
        if (active)
          setSession({
            user,
            profile: null,
            isAdminClaim: false,
            claims: NO_CLAIMS,
            loading: false,
            error: toErrorMessage(error),
          });
      }
    });
    return () => {
      active = false;
      unsubscribe();
    };
  }, []);

  return <SessionContext.Provider value={session}>{children}</SessionContext.Provider>;
}
