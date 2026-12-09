import type { User } from 'firebase/auth';
import type { UserProfile } from '@/types';

export interface Session {
  user: User | null;
  profile: UserProfile | null;
  /** Whether the ID token carries `admin: true` — the claim Firestore rules check. */
  isAdminClaim: boolean;
  loading: boolean;
  /** Set when the profile could not be loaded (e.g. network or rules failure). */
  error: string | null;
}
