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
  christmas: 'linear-gradient(180deg, #EDF8F3, #FBF6F9)',
};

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

/**
 * Resolves the Home screen seasonal or festival theme from an IST date key (YYYY-MM-DD)
 * and configured holidays. Festival themes are active 3 days before through the festival day.
 */
export function getHomeTheme(
  dateIST: string,
  holidays: ReadonlyArray<Pick<Holiday, 'date' | 'name' | 'theme' | 'active'>> = [],
): HomeThemeMeta {
  const windowEnd = addDaysToDateKey(dateIST, 3);

  const upcomingFestival = holidays
    .filter((h) => h.active !== false && h.date >= dateIST && h.date <= windowEnd)
    .map((h) => ({ date: h.date, kind: detectHolidayTheme(h) }))
    .filter((entry): entry is { date: string; kind: 'diwali' | 'christmas' } => entry.kind !== null)
    .sort((a, b) => a.date.localeCompare(b.date))[0];

  if (upcomingFestival?.kind === 'diwali') {
    return {
      theme: 'diwali',
      festivalChip: 'Happy Diwali',
      gradient: THEME_GRADIENTS.diwali,
    };
  }

  const mmdd = dateIST.slice(5, 10);
  if (upcomingFestival?.kind === 'christmas' || (mmdd >= '12-22' && mmdd <= '12-25')) {
    return {
      theme: 'christmas',
      festivalChip: 'Merry Christmas',
      gradient: THEME_GRADIENTS.christmas,
    };
  }

  let season: 'winter' | 'spring' | 'summer' | 'monsoon';
  if (mmdd >= '02-15' && mmdd <= '03-31') {
    season = 'spring';
  } else if (mmdd >= '04-01' && mmdd <= '06-14') {
    season = 'summer';
  } else if (mmdd >= '06-15' && mmdd <= '09-30') {
    season = 'monsoon';
  } else {
    // Winter: Nov 15 – Feb 14, and Oct 1 – Nov 14 falls back to soft winter styling.
    season = 'winter';
  }

  return {
    theme: season,
    festivalChip: null,
    gradient: THEME_GRADIENTS[season],
  };
}
