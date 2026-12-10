import { useState } from 'react';
import { useToast } from '@/contexts/toastContext';
import { useSession } from '@/features/auth/hooks/useSession';
import { useOfficeConfig } from '@/features/settings/officeConfigContext';
import { useOfficeToday } from '@/hooks/useOfficeToday';
import { toErrorMessage } from '@/utils/errors';
import { clockIn, clockInBlockedReason, clockOut } from '../services/attendanceService';

/** Clock-in / clock-out actions with busy state and toast feedback. */
export function useClock() {
  const { profile } = useSession();
  const { config, holidays } = useOfficeConfig();
  const today = useOfficeToday();
  const { notify } = useToast();
  const [busy, setBusy] = useState(false);

  const run = async (action: () => Promise<void>, success: string, failure: string) => {
    setBusy(true);
    try {
      await action();
      notify(success);
    } catch (error) {
      notify(toErrorMessage(error, failure), 'error');
    } finally {
      setBusy(false);
    }
  };

  return {
    busy,
    /** Why clock-in is unavailable today (Sunday or a holiday), or null. */
    blockedReason: clockInBlockedReason(today, config, holidays),
    clockIn: () =>
      profile
        ? run(() => clockIn(profile, config, holidays), 'Clocked in successfully.', 'Could not clock in.')
        : Promise.resolve(),
    clockOut: (date: string) =>
      profile
        ? run(() => clockOut(profile.uid, date), 'Clocked out successfully.', 'Could not clock out.')
        : Promise.resolve(),
  };
}
