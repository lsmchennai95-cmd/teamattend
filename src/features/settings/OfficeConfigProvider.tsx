import { useCallback, useMemo, type ReactNode } from 'react';
import { useLiveQuery } from '@/hooks/useLiveQuery';
import type { WithId } from '@/lib/firebase';
import { holidayMap } from '@/lib/normalize';
import { normalizeOfficeSettings } from '@/lib/officeSettings';
import type { Holiday } from '@/types';
import { subscribeAllHolidays } from '@/features/calendar/services/holidayService';
import { OfficeConfigContext, type OfficeConfigState } from './officeConfigContext';
import { subscribeActiveSettings } from './services/settingsService';

/** Subscribes once to office settings and holidays for every page in the workspace. */
export function OfficeConfigProvider({ children }: { children: ReactNode }) {
  const settings = useLiveQuery<Record<string, unknown> | null>(subscribeActiveSettings, null);
  const holidays = useLiveQuery<WithId<Holiday>[]>(subscribeAllHolidays, []);
  const retrySettings = settings.retry;
  const retryHolidays = holidays.retry;
  const retry = useCallback(() => {
    retrySettings();
    retryHolidays();
  }, [retrySettings, retryHolidays]);

  const value = useMemo<OfficeConfigState>(
    () => ({
      config: normalizeOfficeSettings(settings.data),
      holidays: holidayMap(holidays.data),
      raw: settings.data,
      loading: settings.loading || holidays.loading,
      error: settings.error ?? holidays.error,
      settingsError: settings.error,
      holidaysError: holidays.error,
      retry,
    }),
    [
      settings.data,
      settings.loading,
      settings.error,
      holidays.data,
      holidays.loading,
      holidays.error,
      retry,
    ],
  );
  return <OfficeConfigContext.Provider value={value}>{children}</OfficeConfigContext.Provider>;
}
