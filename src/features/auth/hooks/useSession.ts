import { createContext, useContext } from 'react';
import { NO_CLAIMS } from '@/lib/permissions';
import type { Session } from '../types';

export const initialSession: Session = {
  user: null,
  profile: null,
  isAdminClaim: false,
  claims: NO_CLAIMS,
  loading: true,
  error: null,
};

export const SessionContext = createContext<Session>(initialSession);

export const useSession = (): Session => useContext(SessionContext);
