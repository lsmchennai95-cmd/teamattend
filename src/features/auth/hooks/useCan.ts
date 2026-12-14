import { can, type Capability } from '@/lib/permissions';
import { useSession } from './useSession';

/** True when the signed-in user's custom claims grant `capability` (UI convenience; the rules decide). */
export function useCan(capability: Capability): boolean {
  return can(useSession().claims, capability);
}
