import { validateOfficeConfig, type OfficeConfig } from '@/lib/officeSettings';
import { isDateKey } from '@/lib/time';
import type { Holiday, OfficeSettings } from '@/types';
import { requireSupabase } from './client';
import { subscribeTable, toServiceError, type Unsubscribe, type WithId } from './realtime';

export const OFFICE_SETTINGS_ID = 'active';
type OnError = (error: Error) => void;

interface OfficeSettingsRow {
  id: string;
  timezone: string;
  schedule: Record<string, unknown>;
  half_day_max_hours: number;
  break_deduct_after_hours: number;
  employees_can_record_own_leave: boolean;
  prorate_first_month: boolean;
  last_closed_month: string;
  auto_checkout_weekday?: string | null;
  auto_checkout_saturday?: string | null;
  updated_at: string;
}

function mapSettingsRow(row: OfficeSettingsRow): WithId<OfficeSettings> {
  return {
    id: row.id,
    timezone: row.timezone,
    schedule: row.schedule,
    halfDayMaxHours: Number(row.half_day_max_hours),
    breakDeductAfterHours: Number(row.break_deduct_after_hours),
    employeesCanRecordOwnLeave: row.employees_can_record_own_leave,
    prorateFirstMonth: row.prorate_first_month,
    lastClosedMonth: row.last_closed_month,
    autoCheckoutWeekday: row.auto_checkout_weekday ?? undefined,
    autoCheckoutSaturday: row.auto_checkout_saturday ?? undefined,
    updatedAt: row.updated_at,
  };
}

export async function fetchActiveSettings(): Promise<Record<string, unknown> | null> {
  const client = requireSupabase();
  const { data, error } = await client
    .from('office_settings')
    .select('*')
    .eq('id', OFFICE_SETTINGS_ID)
    .maybeSingle();
  if (error) throw toServiceError(error, 'Could not load office settings.');
  return data ? mapSettingsRow(data as OfficeSettingsRow) : null;
}

export function subscribeActiveSettings(
  onData: (raw: Record<string, unknown> | null) => void,
  onError: OnError,
): Unsubscribe {
  return subscribeTable('office_settings/active', ['office_settings'], fetchActiveSettings, onData, onError);
}

export function subscribeOfficeSettings(
  onData: (rows: WithId<OfficeSettings>[]) => void,
  onError: OnError,
): Unsubscribe {
  return subscribeTable(
    'office_settings',
    ['office_settings'],
    async () => {
      const active = await fetchActiveSettings();
      return active ? [active as WithId<OfficeSettings>] : [];
    },
    onData,
    onError,
  );
}

export async function saveOfficeSettings(
  config: OfficeConfig,
  _before: Record<string, unknown> | null,
  _actorUid: string,
): Promise<void> {
  void _before;
  void _actorUid;
  const problems = validateOfficeConfig(config);
  if (problems.length) throw new Error(problems.join(' '));

  const scheduleMap = Object.fromEntries(config.schedule.map((d, i) => [String(i), d]));
  const client = requireSupabase();
  const basePayload = {
    p_schedule: scheduleMap,
    p_half_day_max_hours: config.halfDayMaxHours ?? 4,
    p_break_deduct_after_hours: config.breakDeductAfterHours,
    p_employees_can_record_own_leave: config.employeesCanRecordOwnLeave,
    p_prorate_first_month: config.prorateFirstMonth,
  };
  let { error } = await client.rpc('save_office_settings', {
    ...basePayload,
    p_auto_checkout_weekday: config.autoCheckoutWeekday,
    p_auto_checkout_saturday: config.autoCheckoutSaturday,
  });
  // Fallback if the updated SQL migration (0006) has not been applied to the connected project yet.
  if (error && (error.code === 'PGRST202' || /auto_checkout/i.test(error.message))) {
    ({ error } = await client.rpc('save_office_settings', basePayload));
  }
  if (error) throw toServiceError(error, 'Could not save office settings.');
}

interface HolidayRow {
  id: string;
  holiday_date: string;
  name: string;
  holiday_type: string;
  theme?: string | null;
  is_active: boolean;
  updated_by: string | null;
  updated_at: string;
}

function normalizeHolidayTheme(raw?: string | null): 'diwali' | 'christmas' | null {
  if (raw === 'diwali' || raw === 'christmas') return raw;
  return null;
}

const mapHolidayRow = (r: HolidayRow): WithId<Holiday> => ({
  id: r.holiday_date,
  date: r.holiday_date,
  name: r.name,
  type: r.holiday_type,
  theme: normalizeHolidayTheme(r.theme),
  active: r.is_active,
  updatedBy: r.updated_by ?? undefined,
  updatedAt: r.updated_at,
});

export function subscribeHolidays(
  first: string,
  last: string,
  onData: (rows: WithId<Holiday>[]) => void,
  onError: OnError,
): Unsubscribe {
  return subscribeTable(
    `holidays?range=${first}..${last}`,
    ['holidays'],
    async () => {
      const client = requireSupabase();
      const { data, error } = await client
        .from('holidays')
        .select('*')
        .gte('holiday_date', first)
        .lte('holiday_date', last)
        .order('holiday_date', { ascending: true });
      if (error) throw toServiceError(error, 'Could not load holidays.');
      return (data ?? []).map((r) => mapHolidayRow(r as HolidayRow));
    },
    onData,
    onError,
  );
}

export function subscribeAllHolidays(onData: (rows: WithId<Holiday>[]) => void, onError: OnError): Unsubscribe {
  return subscribeTable(
    'holidays',
    ['holidays'],
    async () => {
      const client = requireSupabase();
      const { data, error } = await client
        .from('holidays')
        .select('*')
        .order('holiday_date', { ascending: true });
      if (error) throw toServiceError(error, 'Could not load holidays.');
      return (data ?? []).map((r) => mapHolidayRow(r as HolidayRow));
    },
    onData,
    onError,
  );
}

export async function saveHoliday(
  input: { date: string; name: string; active: boolean; type?: string },
  _actorUid: string,
): Promise<void> {
  void _actorUid;
  if (!isDateKey(input.date)) throw new Error('Choose a valid date.');
  const name = input.name.trim();
  if (!name || name.length > 80) throw new Error('Holiday name must be 1–80 characters.');

  const client = requireSupabase();
  const { error } = await client.rpc('save_holiday', {
    p_date: input.date,
    p_name: name,
    p_active: input.active,
    p_holiday_type: input.type ?? 'public',
  });
  if (error) throw toServiceError(error, 'Could not save holiday.');
}
