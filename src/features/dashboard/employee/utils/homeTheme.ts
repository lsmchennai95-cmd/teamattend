import type { Holiday } from '@/types';

export type HomeThemeId = 'winter' | 'spring' | 'summer' | 'monsoon' | 'diwali' | 'christmas';

export interface HomeThemeMeta {
  theme: HomeThemeId;
  festivalChip: string | null;
  gradient: string;
}

const THEME_GRADIENTS: Record<HomeThemeId, string> = {
  winter: 'linear-gradient(180deg, #EEF6FF, #F8FBFF)',
  spring: 'linear-gradient(180deg, #FCEEF6, #FDF6FB)',
  summer: 'linear-gradient(180deg, #FFF7E8, #FFFCF4)',
  monsoon: 'linear-gradient(180deg, #E8F5F3, #F5FBFA)',
  diwali: 'linear-gradient(180deg, #FBF4FE, #F3EAFF)',
  christmas: 'linear-gradient(180deg, #E6EBF8 0%, #EFF1FB 50%, #F5F4FC 100%)',
};

const VALID_THEME_IDS: ReadonlySet<HomeThemeId> = new Set([
  'winter',
  'spring',
  'summer',
  'monsoon',
  'diwali',
  'christmas',
]);

function addDaysToDateKey(dateKey: string, offsetDays: number): string {
  const [y, m, d] = dateKey.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + offsetDays));
  return dt.toISOString().slice(0, 10);
}

function detectHolidayTheme(h: Pick<Holiday, 'name' | 'theme'>): 'diwali' | 'christmas' | null {
  if (h.theme === 'diwali' || h.theme === 'christmas') return h.theme;
  const name = h.name ?? '';
  if (/diwali|deepavali/i.test(name)) return 'diwali';
  if (/christmas|xmas/i.test(name)) return 'christmas';
  return null;
}

function buildThemeMeta(theme: HomeThemeId): HomeThemeMeta {
  return {
    theme,
    festivalChip:
      theme === 'diwali' ? 'Happy Diwali' : theme === 'christmas' ? 'Merry Christmas' : null,
    gradient: THEME_GRADIENTS[theme],
  };
}

/**
 * Parses a `?theme=` query parameter into a valid `HomeThemeId`, or returns `null`.
 */
export function parseThemeOverride(raw: string | null | undefined): HomeThemeId | null {
  if (!raw) return null;
  const normalized = raw.trim().toLowerCase() as HomeThemeId;
  return VALID_THEME_IDS.has(normalized) ? normalized : null;
}

/**
 * Resolves the Home screen seasonal or festival theme from an IST date key (YYYY-MM-DD)
 * and configured holidays:
 * - Christmas: active for all of December (`12-01` – `12-31`), taking priority inside its range.
 * - Diwali: active 3 days before through the configured Diwali holiday date (outside December).
 * - Spring: `02-15` – `03-31`
 * - Summer: `04-01` – `06-14`
 * - Monsoon: `06-15` – `09-30`
 * - Winter: `01-01` – `02-14` and `10-01` – `11-30`
 */
export function getHomeTheme(
  dateIST: string,
  holidays: ReadonlyArray<Pick<Holiday, 'date' | 'name' | 'theme' | 'active'>> = [],
): HomeThemeMeta {
  const mmdd = dateIST.slice(5, 10);

  if (mmdd >= '12-01' && mmdd <= '12-31') {
    return buildThemeMeta('christmas');
  }

  const windowEnd = addDaysToDateKey(dateIST, 3);

  const upcomingFestival = holidays
    .filter((h) => h.active !== false && h.date >= dateIST && h.date <= windowEnd)
    .map((h) => ({ date: h.date, kind: detectHolidayTheme(h) }))
    .filter((entry): entry is { date: string; kind: 'diwali' | 'christmas' } => entry.kind !== null)
    .sort((a, b) => a.date.localeCompare(b.date))[0];

  if (upcomingFestival?.kind === 'diwali') {
    return buildThemeMeta('diwali');
  }

  if (upcomingFestival?.kind === 'christmas') {
    return buildThemeMeta('christmas');
  }

  let season: 'winter' | 'spring' | 'summer' | 'monsoon';
  if (mmdd >= '02-15' && mmdd <= '03-31') {
    season = 'spring';
  } else if (mmdd >= '04-01' && mmdd <= '06-14') {
    season = 'summer';
  } else if (mmdd >= '06-15' && mmdd <= '09-30') {
    season = 'monsoon';
  } else {
    // Winter: Jan 1 – Feb 14 and Oct 1 – Nov 30 (Dec 1 – Dec 31 uses Christmas above).
    season = 'winter';
  }

  return buildThemeMeta(season);
}

/**
 * Applies an ephemeral `?theme=` preview override for the current visit only when
 * `allowPreview` is true (dev builds or Super Admin). Never persists to storage or DB.
 */
export function resolveHomeTheme(
  dateIST: string,
  holidays: ReadonlyArray<Pick<Holiday, 'date' | 'name' | 'theme' | 'active'>> = [],
  options?: {
    previewParam?: string | null;
    allowPreview?: boolean;
  },
): HomeThemeMeta {
  if (options?.allowPreview) {
    const override = parseThemeOverride(options.previewParam);
    if (override) {
      return buildThemeMeta(override);
    }
  }
  return getHomeTheme(dateIST, holidays);
}
