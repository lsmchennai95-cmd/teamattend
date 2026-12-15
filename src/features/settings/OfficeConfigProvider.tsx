import { useCallback, useMemo, type ReactNode } from 'react';
import { useLiveQuery } from '@/hooks/useLiveQuery';
import { holidayMap } from '@/lib/normalize';
import { normalizeOfficeSettings } from '@/lib/officeSettings';
import { subscribeActiveSettings, subscribeAllHolidays } from '@/services/supabase/office-settings.service';
import type { WithId } from '@/services/supabase/realtime';
import type { Holiday } from '@/types';
import { OfficeConfigContext, type OfficeConfigState } from './officeConfigContext';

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
      holidayRows: holidays.data,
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
