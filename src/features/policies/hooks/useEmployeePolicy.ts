import { useEffect, useMemo, useState } from 'react';
import { policyAssignments } from '@/lib/normalize';
import { resolvePolicy, type Policy, type ResolvedPolicy } from '@/lib/policies';
import type { UserProfile } from '@/types';
import { toErrorMessage } from '@/utils/errors';
import { loadAllPolicies } from '../services/policyService';

/** The leave policy version in force for an employee in `month` (null while loading or when none applies). */
export function useEmployeePolicy(profile: UserProfile | null | undefined, month: string) {
  const [policies, setPolicies] = useState<Policy[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let active = true;
    loadAllPolicies()
      .then((p) => active && setPolicies(p))
      .catch((e) => active && setError(toErrorMessage(e)));
    return () => {
      active = false;
    };
  }, []);
  const resolved = useMemo<ResolvedPolicy | null>(
    () =>
      profile && policies ? resolvePolicy(policyAssignments(profile), profile.employmentType, policies, month) : null,
    [profile, policies, month],
  );
  return { resolved, loading: policies === null && !error, error };
}
