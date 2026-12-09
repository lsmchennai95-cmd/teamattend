import { createContext, useContext } from 'react';
import type { Session } from '../types';

export const initialSession: Session = { user: null, profile: null, isAdminClaim: false, loading: true, error: null };

export const SessionContext = createContext<Session>(initialSession);

export const useSession = (): Session => useContext(SessionContext);
