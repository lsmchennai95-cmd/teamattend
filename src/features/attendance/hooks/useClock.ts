import { useState } from 'react';
import { useToast } from '@/contexts/toastContext';
import { useSession } from '@/features/auth/hooks/useSession';
import { toErrorMessage } from '@/utils/errors';
import { clockIn, clockOut } from '../services/attendanceService';

/** Clock-in / clock-out actions with busy state and toast feedback. */
export function useClock() {
  const { profile } = useSession();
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
    clockIn: () =>
      profile ? run(() => clockIn(profile), 'Clocked in successfully.', 'Could not clock in.') : Promise.resolve(),
    clockOut: (date: string) =>
      profile
        ? run(() => clockOut(profile.uid, date), 'Clocked out successfully.', 'Could not clock out.')
        : Promise.resolve(),
  };
}
