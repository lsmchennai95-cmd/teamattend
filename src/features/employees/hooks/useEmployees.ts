import { useMemo } from 'react';
import { useLiveQuery } from '@/hooks/useLiveQuery';
import type { WithId } from '@/lib/firebase';
import type { RegistrationRequest, UserProfile } from '@/types';
import { subscribePendingRequests, subscribeUsers } from '../services/employeeService';

export function useUsers() {
  return useLiveQuery<WithId<UserProfile>[]>(subscribeUsers, []);
}

export function usePendingRequests() {
  return useLiveQuery<WithId<RegistrationRequest>[]>(subscribePendingRequests, []);
}

/** uid → profile lookup for admin tables. */
export function useEmployeeDirectory() {
  const users = useUsers();
  const byUid = useMemo(() => new Map(users.data.map((u) => [u.uid || u.id, u])), [users.data]);
  return { ...users, byUid };
}
