import { validateOfficeConfig, type OfficeConfig } from '@/lib/officeSettings';
import { isDateKey } from '@/lib/time';
import type {
  Holiday,
  HolidayApprovalStatus,
  HolidayCategory,
  OfficeLocation,
  OfficeSettings,
  TamilCalendarDay,
} from '@/types';
import { invalidateCalendarCache } from '@/features/attendance/utils/calendarCacheBus';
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
  show_tamil_calendar?: boolean | null;
  early_leave_grace_minutes?: number | null;
  weekday_half_day_min_hours?: number | null;
  weekday_full_day_min_hours?: number | null;
  saturday_half_day_min_hours?: number | null;
  saturday_full_day_min_hours?: number | null;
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
    showTamilCalendar: row.show_tamil_calendar ?? true,
    earlyLeaveGraceMinutes: row.early_leave_grace_minutes != null ? Number(row.early_leave_grace_minutes) : 0,
    weekdayHalfDayMinHours: row.weekday_half_day_min_hours != null ? Number(row.weekday_half_day_min_hours) : 3.5,
    weekdayFullDayMinHours: row.weekday_full_day_min_hours != null ? Number(row.weekday_full_day_min_hours) : 7,
    saturdayHalfDayMinHours: row.saturday_half_day_min_hours != null ? Number(row.saturday_half_day_min_hours) : 2.5,
    saturdayFullDayMinHours: row.saturday_full_day_min_hours != null ? Number(row.saturday_full_day_min_hours) : 4.5,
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
  if (!data) return null;
  const mapped = mapSettingsRow(data as OfficeSettingsRow) as Record<string, unknown>;
  // Read auto-charge cutovers gracefully; if 0012 is not deployed yet, stay on pre-0012 rules.
  try {
    const { data: autoCfg, error: autoErr } = await client.rpc('get_auto_charge_config');
    if (!autoErr && autoCfg && typeof autoCfg === 'object') {
      const cfg = autoCfg as Record<string, unknown>;
      mapped.autoChargesEnabled = Boolean(cfg.autoChargesEnabled);
      mapped.autoHalfDayCutoverDate =
        typeof cfg.autoHalfDayCutoverDate === 'string' ? cfg.autoHalfDayCutoverDate : null;
      mapped.autoAbsentCutoverDate =
        typeof cfg.autoAbsentCutoverDate === 'string' ? cfg.autoAbsentCutoverDate : null;
    }
  } catch {
    // RPC missing or temporarily unavailable -> safely default to pre-0012 (null cutover).
  }
  return mapped;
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
    p_show_tamil_calendar: config.showTamilCalendar,
  });
  // Fallback if newer SQL migration columns/params are not yet deployed on connected project.
  if (error && (error.code === 'PGRST202' || /auto_checkout|show_tamil_calendar/i.test(error.message))) {
    ({ error } = await client.rpc('save_office_settings', {
      ...basePayload,
      p_auto_checkout_weekday: config.autoCheckoutWeekday,
      p_auto_checkout_saturday: config.autoCheckoutSaturday,
    }));
    if (error && (error.code === 'PGRST202' || /auto_checkout/i.test(error.message))) {
      ({ error } = await client.rpc('save_office_settings', basePayload));
    }
  }
  if (error) throw toServiceError(error, 'Could not save office settings.');
}

interface HolidayRow {
  id: string;
  holiday_date: string;
  name: string;
  name_ta?: string | null;
  holiday_type: string;
  category?: string | null;
  state?: string | null;
  description?: string | null;
  source_notification?: string | null;
  year?: number | null;
  is_optional?: boolean | null;
  needs_verification?: boolean | null;
  approval_status?: string | null;
  applicable_locations?: string[] | null;
  theme?: string | null;
  is_active: boolean;
  updated_by: string | null;
  updated_at: string;
}

const VALID_CATEGORIES = new Set<HolidayCategory>(['national', 'state', 'religious', 'optional', 'company']);
const VALID_APPROVALS = new Set<HolidayApprovalStatus>(['pending', 'approved', 'rejected']);

function normalizeHolidayTheme(raw?: string | null): 'diwali' | 'christmas' | null {
  if (raw === 'diwali' || raw === 'christmas') return raw;
  return null;
}

function normalizeCategory(rawCategory?: string | null, rawType?: string | null, isOptional?: boolean | null): HolidayCategory {
  const cat = rawCategory?.trim().toLowerCase() as HolidayCategory | undefined;
  if (cat && VALID_CATEGORIES.has(cat)) return cat;
  if (isOptional) return 'optional';
  const typ = rawType?.trim().toLowerCase();
  if (typ === 'company') return 'company';
  if (typ === 'optional') return 'optional';
  return 'state';
}

function normalizeApproval(raw?: string | null): HolidayApprovalStatus {
  const s = raw?.trim().toLowerCase() as HolidayApprovalStatus | undefined;
  return s && VALID_APPROVALS.has(s) ? s : 'approved';
}

export interface HolidayWithDbId extends WithId<Holiday> {
  dbId?: string;
}

const mapHolidayRow = (r: HolidayRow): HolidayWithDbId => {
  const category = normalizeCategory(r.category, r.holiday_type, r.is_optional);
  return {
    id: r.id || r.holiday_date,
    dbId: r.id,
    date: r.holiday_date,
    name: r.name,
    nameTa: r.name_ta ?? '',
    type: r.holiday_type,
    category,
    state: r.state ?? 'Tamil Nadu',
    description: r.description ?? '',
    sourceNotification: r.source_notification ?? '',
    year: r.year ?? Number(r.holiday_date.slice(0, 4)),
    isOptional: Boolean(r.is_optional || category === 'optional'),
    needsVerification: Boolean(r.needs_verification),
    approvalStatus: normalizeApproval(r.approval_status),
    applicableLocations: Array.isArray(r.applicable_locations) ? r.applicable_locations : [],
    theme: normalizeHolidayTheme(r.theme),
    active: r.is_active,
    updatedBy: r.updated_by ?? undefined,
    updatedAt: r.updated_at,
  };
};

const holidayYearCache = new Map<string, HolidayWithDbId[]>();

export function clearHolidayYearCache(year?: string): void {
  if (year) holidayYearCache.delete(year);
  else holidayYearCache.clear();
}

export async function fetchHolidaysForYear(year: string, forceRefresh = false): Promise<HolidayWithDbId[]> {
  if (!forceRefresh && holidayYearCache.has(year)) {
    return holidayYearCache.get(year)!;
  }
  const client = requireSupabase();
  const first = `${year}-01-01`;
  const last = `${year}-12-31`;
  const { data, error } = await client
    .from('holidays')
    .select('*')
    .gte('holiday_date', first)
    .lte('holiday_date', last)
    .order('holiday_date', { ascending: true });
  if (error) throw toServiceError(error, 'Could not load holidays.');
  const mapped = (data ?? []).map((r) => mapHolidayRow(r as HolidayRow));
  holidayYearCache.set(year, mapped);
  return mapped;
}

export function subscribeHolidaysForYear(
  year: string,
  onData: (rows: HolidayWithDbId[]) => void,
  onError: OnError,
): Unsubscribe {
  return subscribeTable(
    `holidays?year=${year}`,
    ['holidays'],
    () => fetchHolidaysForYear(year, holidayYearCache.has(year)),
    onData,
    onError,
  );
}

export function subscribeHolidays(
  first: string,
  last: string,
  onData: (rows: HolidayWithDbId[]) => void,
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

export function subscribeAllHolidays(onData: (rows: HolidayWithDbId[]) => void, onError: OnError): Unsubscribe {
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
      const mapped = (data ?? []).map((r) => mapHolidayRow(r as HolidayRow));
      // Warm year cache from live subscription without overwriting unrelated years.
      const byYear = new Map<string, HolidayWithDbId[]>();
      for (const h of mapped) {
        const yr = h.date.slice(0, 4);
        const bucket = byYear.get(yr) ?? [];
        bucket.push(h);
        byYear.set(yr, bucket);
      }
      for (const [yr, list] of byYear) {
        holidayYearCache.set(yr, list);
      }
      return mapped;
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
  clearHolidayYearCache(input.date.slice(0, 4));
  invalidateCalendarCache('holidays', [input.date.slice(0, 4)]);
}

export interface UpsertHolidayInput {
  id?: string;
  date: string;
  name: string;
  nameTa?: string;
  category: HolidayCategory;
  state: string;
  holidayType?: string;
  description?: string;
  sourceNotification?: string;
  isOptional?: boolean;
  needsVerification?: boolean;
  isActive?: boolean;
  approvalStatus?: HolidayApprovalStatus;
  applicableLocations?: string[];
}

export async function upsertHolidayEntry(input: UpsertHolidayInput): Promise<void> {
  if (!isDateKey(input.date)) throw new Error('Choose a valid holiday date.');
  const name = input.name.trim();
  if (!name || name.length > 120) throw new Error('Holiday name must be 1–120 characters.');

  const client = requireSupabase();
  const { error } = await client.rpc('upsert_holiday_entry', {
    p_id: input.id ?? null,
    p_holiday_date: input.date,
    p_name: name,
    p_category: input.category,
    p_state: input.state.trim() || 'Tamil Nadu',
    p_holiday_type: input.holidayType ?? (input.category === 'company' ? 'company' : 'public'),
    p_description: (input.description ?? '').trim(),
    p_source_notification: (input.sourceNotification ?? '').trim(),
    p_is_optional: Boolean(input.isOptional || input.category === 'optional'),
    p_is_active: input.isActive ?? true,
    p_approval_status: input.approvalStatus ?? 'approved',
    p_applicable_locations: input.applicableLocations ?? [],
    p_name_ta: (input.nameTa ?? '').trim(),
    p_needs_verification: Boolean(input.needsVerification),
  });
  if (error) throw toServiceError(error, 'Could not save holiday.');
  clearHolidayYearCache(input.date.slice(0, 4));
  invalidateCalendarCache('holidays', [input.date.slice(0, 4)]);
}

export interface HolidayImportRowPayload {
  holiday_date: string;
  name: string;
  name_ta?: string;
  category: HolidayCategory;
  state: string;
  holiday_type: string;
  description: string;
  is_optional: boolean;
  needs_verification?: boolean;
  source_notification?: string;
  applicable_locations?: string[];
}

export async function importHolidaysBatch(
  rows: HolidayImportRowPayload[],
  sourceNotification: string,
): Promise<{ inserted: number; skipped: number }> {
  if (!rows.length) throw new Error('No valid holiday rows to import.');
  const client = requireSupabase();
  const { data, error } = await client.rpc('import_holidays_batch', {
    p_rows: rows,
    p_source_notification: sourceNotification.trim(),
  });
  if (error) throw toServiceError(error, 'Could not import holidays.');
  clearHolidayYearCache();
  invalidateCalendarCache('holidays');
  const res = (data ?? {}) as { inserted?: number; skipped?: number };
  return { inserted: Number(res.inserted ?? 0), skipped: Number(res.skipped ?? 0) };
}

export async function approveAllPendingHolidays(
  year?: number,
  includeUnverified = false,
): Promise<{ approved: number; skippedUnverified: number }> {
  const client = requireSupabase();
  const { data, error } = await client.rpc('approve_all_pending_holidays', {
    p_year: year ?? null,
    p_include_unverified: includeUnverified,
  });
  if (error) throw toServiceError(error, 'Could not bulk approve pending holidays.');
  clearHolidayYearCache();
  invalidateCalendarCache('holidays', year ? [String(year)] : undefined);
  const res = (data ?? {}) as { approved?: number; skippedUnverified?: number };
  return {
    approved: Number(res.approved ?? 0),
    skippedUnverified: Number(res.skippedUnverified ?? 0),
  };
}

export async function reviewHolidayApproval(
  id: string,
  decision: 'approved' | 'rejected',
  activate = true,
): Promise<void> {
  const client = requireSupabase();
  const { error } = await client.rpc('review_holiday_approval', {
    p_id: id,
    p_decision: decision,
    p_activate: activate,
  });
  if (error) throw toServiceError(error, 'Could not review holiday approval.');
  clearHolidayYearCache();
  invalidateCalendarCache('holidays');
}

export async function setHolidayActive(id: string, active: boolean): Promise<void> {
  const client = requireSupabase();
  const { error } = await client.rpc('set_holiday_active', {
    p_id: id,
    p_active: active,
  });
  if (error) throw toServiceError(error, 'Could not update holiday status.');
  clearHolidayYearCache();
}

export async function deleteHolidayEntry(id: string): Promise<void> {
  const client = requireSupabase();
  const { error } = await client.rpc('delete_holiday_entry', { p_id: id });
  if (error) throw toServiceError(error, 'Could not delete holiday.');
  clearHolidayYearCache();
}

interface OfficeLocationRow {
  id: string;
  code: string;
  name: string;
  state: string;
  office_type?: string | null;
  is_active: boolean;
  updated_at: string;
}

const mapLocationRow = (r: OfficeLocationRow): OfficeLocation => ({
  id: r.id,
  code: r.code,
  name: r.name,
  state: r.state,
  officeType: r.office_type === 'bank' ? 'bank' : 'normal',
  isActive: r.is_active,
  updatedAt: r.updated_at,
});

export function subscribeOfficeLocations(
  onData: (rows: OfficeLocation[]) => void,
  onError: OnError,
): Unsubscribe {
  return subscribeTable(
    'office_locations',
    ['office_locations'],
    async () => {
      const client = requireSupabase();
      const { data, error } = await client
        .from('office_locations')
        .select('id, code, name, state, office_type, is_active, updated_at')
        .order('name', { ascending: true });
      if (error) throw toServiceError(error, 'Could not load office locations.');
      return (data ?? []).map((r) => mapLocationRow(r as OfficeLocationRow));
    },
    onData,
    onError,
  );
}

export async function saveOfficeLocation(input: {
  id?: string;
  code: string;
  name: string;
  state: string;
  isActive: boolean;
  officeType?: 'normal' | 'bank';
}): Promise<void> {
  const client = requireSupabase();
  const { error } = await client.rpc('save_office_location', {
    p_id: input.id ?? null,
    p_code: input.code.trim().toUpperCase(),
    p_name: input.name.trim(),
    p_state: input.state.trim() || 'Tamil Nadu',
    p_is_active: input.isActive,
    p_office_type: input.officeType ?? 'normal',
  });
  if (error) throw toServiceError(error, 'Could not save office location.');
}

// ---------------------------------------------------------------------------
// Tamil Calendar Days (per-month range cache + Super Admin CSV import)
// ---------------------------------------------------------------------------
interface TamilCalendarRow {
  date: string;
  tamil_month: string;
  tamil_month_ta: string;
  tamil_day: number;
  tamil_year_name?: string | null;
  tithi?: string | null;
  source?: string | null;
  approval_status?: string | null;
  is_active: boolean;
}

const mapTamilRow = (r: TamilCalendarRow): TamilCalendarDay => ({
  date: r.date,
  tamilMonth: r.tamil_month,
  tamilMonthTa: r.tamil_month_ta,
  tamilDay: Number(r.tamil_day),
  tamilYearName: r.tamil_year_name ?? null,
  tithi: r.tithi ?? null,
  source: r.source ?? '',
  approvalStatus: normalizeApproval(r.approval_status),
  active: r.is_active,
});

const tamilMonthCache = new Map<string, TamilCalendarDay[]>();

export function clearTamilCalendarCache(monthKey?: string): void {
  if (monthKey) tamilMonthCache.delete(monthKey);
  else tamilMonthCache.clear();
}

export async function fetchTamilCalendarRange(
  monthKey: string,
  first: string,
  last: string,
  forceRefresh = false,
): Promise<TamilCalendarDay[]> {
  if (!forceRefresh && tamilMonthCache.has(monthKey)) {
    return tamilMonthCache.get(monthKey)!;
  }
  const client = requireSupabase();
  const { data, error } = await client
    .from('tamil_calendar_days')
    .select('date, tamil_month, tamil_month_ta, tamil_day, tamil_year_name, tithi, source, approval_status, is_active')
    .gte('date', first)
    .lte('date', last)
    .order('date', { ascending: true });
  if (error) {
    // Gracefully return empty if migration 202612160004 is not yet deployed on an older staging DB.
    if (error.code === '42P01' || /tamil_calendar_days/i.test(error.message)) {
      return [];
    }
    throw toServiceError(error, 'Could not load Tamil calendar.');
  }
  const mapped = (data ?? []).map((r) => mapTamilRow(r as TamilCalendarRow));
  tamilMonthCache.set(monthKey, mapped);
  return mapped;
}

export interface TamilCalendarImportPayload {
  date: string;
  tamil_month: string;
  tamil_month_ta: string;
  tamil_day: number;
  tamil_year_name?: string;
  tithi?: string;
}

export async function importTamilCalendarBatch(
  rows: TamilCalendarImportPayload[],
  source: string,
  autoApprove = true,
): Promise<{ inserted: number; skipped: number }> {
  if (!rows.length) throw new Error('No valid Tamil calendar rows to import.');
  const client = requireSupabase();
  const { data, error } = await client.rpc('import_tamil_calendar_batch', {
    p_rows: rows,
    p_source: source.trim() || 'Tamil Nadu Govt. Panchangam',
    p_auto_approve: autoApprove,
  });
  if (error) throw toServiceError(error, 'Could not import Tamil calendar.');
  clearTamilCalendarCache();
  const res = (data ?? {}) as { inserted?: number; skipped?: number };
  return { inserted: Number(res.inserted ?? 0), skipped: Number(res.skipped ?? 0) };
}

export async function approvePendingTamilCalendar(year?: number): Promise<number> {
  const client = requireSupabase();
  const { data, error } = await client.rpc('approve_pending_tamil_calendar', {
    p_year: year ?? null,
  });
  if (error) throw toServiceError(error, 'Could not approve Tamil calendar rows.');
  clearTamilCalendarCache();
  return Number(data ?? 0);
}
