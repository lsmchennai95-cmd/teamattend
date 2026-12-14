import type { User } from '@supabase/supabase-js';
import type { Claims } from '@/lib/permissions';
import type { UserProfile } from '@/types';

export interface Session {
  user: User | null;
  profile: UserProfile | null;
  /** Whether the active role in Supabase grants admin workspace access. */
  isAdminClaim: boolean;
  /** Role & permission claims loaded from Supabase user_roles. */
  claims: Claims;
  loading: boolean;
  /** Set when the profile could not be loaded (e.g. network or RLS failure). */
  error: string | null;
}
