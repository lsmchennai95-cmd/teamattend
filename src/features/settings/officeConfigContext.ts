import { createContext, useContext } from 'react';
import type { HolidayMap } from '@/lib/attendanceRules';
import { DEFAULT_OFFICE_CONFIG, type OfficeConfig } from '@/lib/officeSettings';

export interface OfficeConfigState {
  /** Settings in force (defaults filled in for missing fields). */
  config: OfficeConfig;
  /** Active holidays: date → name. */
  holidays: HolidayMap;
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
  raw: null,
  loading: true,
  error: null,
  settingsError: null,
  holidaysError: null,
  retry: () => undefined,
});

/** Office settings and holidays for the signed-in workspace. */
export const useOfficeConfig = (): OfficeConfigState => useContext(OfficeConfigContext);
