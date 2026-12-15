import { createContext, useContext } from 'react';
import type { HolidayMap } from '@/lib/attendanceRules';
import { DEFAULT_OFFICE_CONFIG, type OfficeConfig } from '@/lib/officeSettings';
import type { WithId } from '@/services/supabase/realtime';
import type { Holiday } from '@/types';

export interface OfficeConfigState {
  /** Settings in force (defaults filled in for missing fields). */
  config: OfficeConfig;
  /** Active holidays: date → name. */
  holidays: HolidayMap;
  /** Raw holiday rows including type ('government' | 'company' | 'public') and active flag. */
  holidayRows: WithId<Holiday>[];
  /** Raw `officeSettings/active` (null when missing), for audit "before" values. */
  raw: Record<string, unknown> | null;
  loading: boolean;
  error: string | null;
  settingsError: string | null;
  holidaysError: string | null;
  retry: () => void;
}

export const OfficeConfigContext = createContext<OfficeConfigState>({
  config: DEFAULT_OFFICE_CONFIG,
  holidays: new Map(),
  holidayRows: [],
  raw: null,
  loading: true,
  error: null,
  settingsError: null,
  holidaysError: null,
  retry: () => undefined,
});

/** Office settings and holidays for the signed-in workspace. */
export const useOfficeConfig = (): OfficeConfigState => useContext(OfficeConfigContext);
