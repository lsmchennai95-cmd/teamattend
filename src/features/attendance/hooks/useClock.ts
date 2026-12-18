import { useState } from 'react';
import { useToast } from '@/contexts/toastContext';
import { useSession } from '@/features/auth/hooks/useSession';
import { useOfficeConfig } from '@/features/settings/officeConfigContext';
import { useOfficeToday } from '@/hooks/useOfficeToday';
import { toErrorMessage } from '@/utils/errors';
import { clockIn, clockInBlockedReason, clockOut } from '@/services/supabase/attendance.service';
import { setAppInteractionBusy } from '@/services/pwa/appUpdateStore';

/** Clock-in / clock-out actions with busy state and toast feedback. */
export function useClock() {
  const { profile } = useSession();
  const { config, holidays } = useOfficeConfig();
  const today = useOfficeToday();
  const { notify } = useToast();
  const [busy, setBusy] = useState(false);

  const run = async (
    action: () => Promise<void>,
    success: string,
    failure: string,
  ): Promise<string | null> => {
    setBusy(true);
    setAppInteractionBusy('clock', true);
    try {
      await action();
      notify(success);
      return null;
    } catch (error) {
      const msg = toErrorMessage(error, failure);
      notify(msg, 'error');
      return msg;
    } finally {
      setAppInteractionBusy('clock', false);
      setBusy(false);
    }
  };

  return {
    busy,
    /** Why clock-in is unavailable today (Sunday or a holiday), or null. */
    blockedReason: clockInBlockedReason(today, config, holidays),
    clockIn: (customTime?: Date | string | null) =>
      profile
        ? run(() => clockIn(customTime), 'Clocked in successfully.', 'Could not clock in.')
        : Promise.resolve('Your profile is not ready yet.'),
    clockOut: (customTime?: Date | string | null) =>
      profile
        ? run(() => clockOut(customTime), 'Clocked out successfully.', 'Could not clock out.')
        : Promise.resolve('Your profile is not ready yet.'),
  };
}
