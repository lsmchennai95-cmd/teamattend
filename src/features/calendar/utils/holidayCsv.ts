import { isDateKey } from '@/lib/time';
import type { HolidayImportRowPayload, TamilCalendarImportPayload } from '@/services/supabase/office-settings.service';
import type { HolidayCategory } from '@/types';

const VALID_CATEGORIES = new Set<HolidayCategory>(['national', 'state', 'religious', 'optional', 'company']);

export interface ParsedHolidayCsvResult {
  rows: HolidayImportRowPayload[];
  errors: string[];
}

function splitCsvLine(line: string): string[] {
  const out: string[] = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i += 1;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === ',' && !inQuotes) {
      out.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  out.push(cur.trim());
  return out;
}

function normalizeDateCell(raw: string): string | null {
  const s = raw.trim();
  if (isDateKey(s)) return s;
  const dmy = /^(\d{2})[/-](\d{2})[/-](\d{4})$/.exec(s);
  if (dmy) {
    const iso = `${dmy[3]}-${dmy[2]}-${dmy[1]}`;
    return isDateKey(iso) ? iso : null;
  }
  return null;
}

function normalizeCategoryCell(raw?: string): HolidayCategory {
  const v = (raw ?? '').trim().toLowerCase();
  if (VALID_CATEGORIES.has(v as HolidayCategory)) return v as HolidayCategory;
  if (v === 'govt' || v === 'government' || v === 'public' || v === 'gazetted') return 'state';
  if (v === 'festival') return 'religious';
  if (v === 'restricted') return 'optional';
  return 'state';
}

function parseBoolCell(raw?: string): boolean {
  const v = (raw ?? '').trim().toLowerCase();
  return v === 'true' || v === 'yes' || v === '1' || v === 'optional';
}

/**
 * Parses CSV lines exported from a Tamil Nadu Government or office holiday notification sheet.
 * Header row is optional if columns follow `date, name, category, state, description, is_optional`.
 */
export function parseHolidayCsv(
  csvText: string,
  defaults: { state?: string; sourceNotification?: string } = {},
): ParsedHolidayCsvResult {
  const lines = csvText
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);

  if (!lines.length) {
    return { rows: [], errors: ['Paste CSV content or choose a CSV file first.'] };
  }

  const firstCells = splitCsvLine(lines[0]).map((c) => c.toLowerCase().replace(/[^a-z0-9]+/g, '_'));
  const hasHeader = firstCells.some((c) => c.includes('date') || c.includes('name') || c.includes('holiday'));

  const idxOf = (aliases: string[], fallback: number): number => {
    if (!hasHeader) return fallback;
    return firstCells.findIndex((h) => aliases.some((a) => h === a || h.includes(a)));
  };

  const colDate = idxOf(['holiday_date', 'date'], 0);
  const colName = idxOf(['name', 'holiday_name', 'holiday', 'occasion', 'title'], 1);
  const colNameTa = idxOf(['name_ta', 'tamil_name', 'name_tamil'], -1);
  const colCategory = idxOf(['category', 'holiday_category'], 2);
  const colState = idxOf(['state', 'region'], 3);
  const colDesc = idxOf(['description', 'notes', 'remarks'], 4);
  const colOptional = idxOf(['is_optional', 'optional', 'restricted'], 5);
  const colVerify = idxOf(['needs_verification', 'verify'], -1);
  const colType = idxOf(['holiday_type'], -1);
  const colSource = idxOf(['source_notification', 'notification', 'source'], 6);
  const colLocations = idxOf(['applicable_locations', 'locations', 'location'], 7);

  const startIndex = hasHeader ? 1 : 0;
  const rows: HolidayImportRowPayload[] = [];
  const errors: string[] = [];
  const seenKeys = new Set<string>();
  const defaultState = defaults.state?.trim() || 'Tamil Nadu';
  const defaultSource = defaults.sourceNotification?.trim() || '';

  for (let i = startIndex; i < lines.length; i += 1) {
    const cells = splitCsvLine(lines[i]);
    const rawDate = colDate >= 0 ? (cells[colDate] ?? '') : '';
    const dateKey = normalizeDateCell(rawDate);
    if (!dateKey) {
      errors.push(`Line ${i + 1}: invalid date "${rawDate}". Use YYYY-MM-DD or DD/MM/YYYY.`);
      continue;
    }

    const name = (colName >= 0 ? (cells[colName] ?? '') : '').trim();
    if (!name || name.length > 120) {
      errors.push(`Line ${i + 1}: holiday name must be 1–120 characters.`);
      continue;
    }

    const nameTa = colNameTa >= 0 ? (cells[colNameTa] ?? '').trim() : '';
    const category = normalizeCategoryCell(colCategory >= 0 ? cells[colCategory] : undefined);
    const state = (colState >= 0 ? cells[colState] : '')?.trim() || defaultState;
    const isOptional =
      category === 'optional' || parseBoolCell(colOptional >= 0 ? cells[colOptional] : undefined);
    const needsVerification = colVerify >= 0 ? parseBoolCell(cells[colVerify]) : false;
    const rawType = colType >= 0 ? (cells[colType] ?? '').trim().toLowerCase() : '';
    const holidayType =
      rawType === 'bank_only' || rawType === 'optional' || rawType === 'public' || rawType === 'company'
        ? rawType
        : category === 'company'
          ? 'company'
          : isOptional
            ? 'optional'
            : 'public';
    const description = (colDesc >= 0 ? cells[colDesc] : '')?.trim() ?? '';
    const sourceNotification = (colSource >= 0 ? cells[colSource] : '')?.trim() || defaultSource;
    const rawLocs = (colLocations >= 0 ? cells[colLocations] : '')?.trim() ?? '';
    const applicableLocations = rawLocs
      ? rawLocs
          .split(/[;|]/)
          .map((s) => s.trim().toUpperCase())
          .filter(Boolean)
      : [];

    const dedupeKey = `${dateKey}|${name.toLowerCase()}|${state.toLowerCase()}`;
    if (seenKeys.has(dedupeKey)) {
      errors.push(`Line ${i + 1}: duplicate holiday "${name}" on ${dateKey} (${state}).`);
      continue;
    }
    seenKeys.add(dedupeKey);

    rows.push({
      holiday_date: dateKey,
      name,
      name_ta: nameTa || undefined,
      category,
      state,
      holiday_type: holidayType,
      description,
      is_optional: isOptional,
      needs_verification: needsVerification,
      source_notification: sourceNotification || undefined,
      applicable_locations: applicableLocations,
    });
  }

  return { rows, errors };
}

export interface ParsedTamilCsvResult {
  rows: TamilCalendarImportPayload[];
  errors: string[];
}

/**
 * Parses official Tamil calendar / panchangam CSV (`date, tamil_month, tamil_month_ta, tamil_day, tamil_year_name, tithi`).
 */
export function parseTamilCalendarCsv(csvText: string): ParsedTamilCsvResult {
  const lines = csvText
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);

  if (!lines.length) {
    return { rows: [], errors: ['Paste CSV content or upload a Panchangam CSV file.'] };
  }

  const firstCells = splitCsvLine(lines[0]).map((c) => c.toLowerCase().replace(/[^a-z0-9]+/g, '_'));
  const hasHeader = firstCells.some((c) => c.includes('date') || c.includes('tamil_month'));
  const idxOf = (aliases: string[], fallback: number): number => {
    if (!hasHeader) return fallback;
    return firstCells.findIndex((h) => aliases.some((a) => h === a || h.includes(a)));
  };

  const colDate = idxOf(['date'], 0);
  const colMonth = idxOf(['tamil_month', 'month'], 1);
  const colMonthTa = idxOf(['tamil_month_ta', 'month_ta'], 2);
  const colDay = idxOf(['tamil_day', 'day'], 3);
  const colYearName = idxOf(['tamil_year_name', 'year_name'], 4);
  const colTithi = idxOf(['tithi'], 5);

  const startIndex = hasHeader ? 1 : 0;
  const rows: TamilCalendarImportPayload[] = [];
  const errors: string[] = [];
  const seen = new Set<string>();

  for (let i = startIndex; i < lines.length; i += 1) {
    const cells = splitCsvLine(lines[i]);
    const rawDate = colDate >= 0 ? (cells[colDate] ?? '') : '';
    const dateKey = normalizeDateCell(rawDate);
    if (!dateKey) {
      errors.push(`Line ${i + 1}: invalid date "${rawDate}".`);
      continue;
    }
    const tamilMonth = (colMonth >= 0 ? cells[colMonth] : '')?.trim() ?? '';
    const tamilMonthTa = (colMonthTa >= 0 ? cells[colMonthTa] : '')?.trim() ?? '';
    const dayNum = Number((colDay >= 0 ? cells[colDay] : '')?.trim() ?? '');
    if (!tamilMonth || !tamilMonthTa || !Number.isInteger(dayNum) || dayNum < 1 || dayNum > 32) {
      errors.push(`Line ${i + 1}: requires tamil_month, tamil_month_ta, and tamil_day (1–32).`);
      continue;
    }
    if (seen.has(dateKey)) {
      errors.push(`Line ${i + 1}: duplicate date ${dateKey}.`);
      continue;
    }
    seen.add(dateKey);

    rows.push({
      date: dateKey,
      tamil_month: tamilMonth,
      tamil_month_ta: tamilMonthTa,
      tamil_day: dayNum,
      tamil_year_name: (colYearName >= 0 ? cells[colYearName] : '')?.trim() || undefined,
      tithi: (colTithi >= 0 ? cells[colTithi] : '')?.trim() || undefined,
    });
  }

  return { rows, errors };
}
