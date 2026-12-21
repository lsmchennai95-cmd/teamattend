import { useEffect, useState } from 'react';
import {
  DEFAULT_COMPANY_LEAVE_POLICY_SETTINGS,
  type CompanyLeavePolicyVersion,
} from '@/lib/companyLeavePolicy';
import { subscribeCompanyLeavePolicy } from '@/services/supabase/company-leave-policy.service';
import { officeToday } from '@/utils/date';

const FALLBACK_VERSION: CompanyLeavePolicyVersion = {
  id: 'default',
  versionNumber: 1,
  versionLabel: '1.0',
  effectiveFrom: '2026-12-21',
  isActive: true,
  isInEffectOnDate: officeToday() >= '2026-12-21',
  appliesTo: 'All employees',
  changeReason: 'Initial company leave policy',
  createdBy: null,
  createdAt: '',
  settings: DEFAULT_COMPANY_LEAVE_POLICY_SETTINGS,
  latestVersion: null,
};

export function useCompanyLeavePolicy(date?: string) {
  const targetDate = date || officeToday();
  const [policy, setPolicy] = useState<CompanyLeavePolicyVersion | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setLoading(true);
    setError(null);
    let active = true;
    const unsub = subscribeCompanyLeavePolicy(
      targetDate,
      (next) => {
        if (!active) return;
        setPolicy(next);
        setLoading(false);
        setError(null);
      },
      (err) => {
        if (!active) return;
        setError(err.message);
        setPolicy((prev) => prev ?? FALLBACK_VERSION);
        setLoading(false);
      },
    );
    return () => {
      active = false;
      unsub();
    };
  }, [targetDate]);

  return {
    policy: policy ?? FALLBACK_VERSION,
    loaded: policy !== null,
    loading,
    error,
  };
}
