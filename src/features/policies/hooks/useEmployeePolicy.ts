import { useCallback, useEffect, useMemo, useState } from 'react';
import { policyAssignments } from '@/lib/normalize';
import { resolvePolicy, type Policy, type ResolvedPolicy } from '@/lib/policies';
import type { UserProfile } from '@/types';
import { toErrorMessage } from '@/utils/errors';
import { loadAllPolicies } from '@/services/supabase/leave-policy.service';

/** The leave policy version in force for an employee in `month` (null while loading or when none applies). */
export function useEmployeePolicy(profile: UserProfile | null | undefined, month: string) {
  const [policies, setPolicies] = useState<Policy[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [nonce, setNonce] = useState(0);
  const retry = useCallback(() => {
    setError(null);
    setNonce((n) => n + 1);
  }, []);
  useEffect(() => {
    let active = true;
    loadAllPolicies()
      .then((p) => {
        if (!active) return;
        setPolicies(p);
        setError(null);
      })
      .catch((e) => {
        if (active) setError(toErrorMessage(e));
      });
    return () => {
      active = false;
    };
  }, [nonce]);
  const resolved = useMemo<ResolvedPolicy | null>(
    () =>
      profile && policies ? resolvePolicy(policyAssignments(profile), profile.employmentType, policies, month) : null,
    [profile, policies, month],
  );
  return { resolved, loading: policies === null && !error, error, retry };
}
