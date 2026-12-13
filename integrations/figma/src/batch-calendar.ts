import type { BatchCalendarKeys, GroupingMode } from './batch-container.ts';

export type CalendarBucket = {
  bucketKey: string;
  bucketLabel: string;
  parentKey: string | null;
  parentLabel: string | null;
  sortKey: string;
  undated: boolean;
};

const MONTHS_RU = [
  'Январь', 'Февраль', 'Март', 'Апрель', 'Май', 'Июнь',
  'Июль', 'Август', 'Сентябрь', 'Октябрь', 'Ноябрь', 'Декабрь',
] as const;

const MONTHS_SHORT_RU = [
  'янв', 'фев', 'мар', 'апр', 'май', 'июн',
  'июл', 'авг', 'сен', 'окт', 'ноя', 'дек',
] as const;

const pad2 = (n: number) => String(n).padStart(2, '0');
const pad4 = (n: number) => String(n).padStart(4, '0');

function isLeapYear(year: number): boolean {
  return year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
}

function daysInMonth(year: number, month: number): number {
  return [31, isLeapYear(year) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1];
}

/** Civil date (year, month 1..12, day 1..31) to days since 1970-01-01 (Howard Hinnant algorithm). */
export function civilToEpochDays(year: number, month: number, day: number): number {
  const y = year - (month <= 2 ? 1 : 0);
  const era = Math.floor(y >= 0 ? y / 400 : (y - 399) / 400);
  const yoe = y - era * 400;
  const doy = Math.floor((153 * (month + (month > 2 ? -3 : 9)) + 2) / 5) + day - 1;
  const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy;
  return era * 146097 + doe - 719468;
}

/** Days since 1970-01-01 to civil date { year, month 1..12, day 1..31 }. */
export function epochDaysToCivil(z: number): { year: number; month: number; day: number } {
  const zz = z + 719468;
  const era = Math.floor(zz >= 0 ? zz / 146097 : (zz - 146096) / 146097);
  const doe = zz - era * 146097;
  const yoe = Math.floor((doe - Math.floor(doe / 1460) + Math.floor(doe / 36524) - Math.floor(doe / 146096)) / 365);
  const y = yoe + era * 400;
  const doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100));
  const mp = Math.floor((5 * doy + 2) / 153);
  const day = doy - Math.floor((153 * mp + 2) / 5) + 1;
  const month = mp + (mp < 10 ? 3 : -9);
  return { year: y + (month <= 2 ? 1 : 0), month, day };
}

/** ISO day of week: Monday = 1 .. Sunday = 7. (1970-01-01 was Thursday = 4). */
export function isoWeekdayFromEpochDays(epochDays: number): number {
  return ((((epochDays + 3) % 7) + 7) % 7) + 1;
}

/** ISO 8601 week-year and week number (1..53) + Monday/Sunday epochDays. */
export function isoWeekFromCivil(year: number, month: number, day: number): {
  isoYear: number;
  isoWeek: number;
  weekKey: string;
  mondayDays: number;
  sundayDays: number;
} {
  const days = civilToEpochDays(year, month, day);
  const dow = isoWeekdayFromEpochDays(days);
  const thursdayDays = days + (4 - dow);
  const thursday = epochDaysToCivil(thursdayDays);
  const jan1Days = civilToEpochDays(thursday.year, 1, 1);
  const isoWeek = Math.floor((thursdayDays - jan1Days) / 7) + 1;
  const mondayDays = days - (dow - 1);
  const sundayDays = mondayDays + 6;
  return {
    isoYear: thursday.year,
    isoWeek,
    weekKey: `${pad4(thursday.year)}-W${pad2(isoWeek)}`,
    mondayDays,
    sundayDays,
  };
}

function isoWeekRangeFromKey(weekKey: string): string {
  const isoYear = Number(weekKey.slice(0, 4));
  const isoWeek = Number(weekKey.slice(6, 8));
  const jan4Days = civilToEpochDays(isoYear, 1, 4);
  const jan4Dow = isoWeekdayFromEpochDays(jan4Days);
  const week1Monday = jan4Days - (jan4Dow - 1);
  const mondayDays = week1Monday + (isoWeek - 1) * 7;
  const sundayDays = mondayDays + 6;
  const mon = epochDaysToCivil(mondayDays);
  const sun = epochDaysToCivil(sundayDays);
  return `${pad2(mon.day)} ${MONTHS_SHORT_RU[mon.month - 1]} – ${pad2(sun.day)} ${MONTHS_SHORT_RU[sun.month - 1]}`;
}

/**
 * Extracts civil calendar date (year, month, day) from an ISO-8601 timestamp.
 * If `utcOffsetMinutes` is provided, converts timestamp to UTC and shifts by `utcOffsetMinutes`.
 * Otherwise preserves the explicit offset embedded in the ISO string (e.g. `+03:00` or `Z`).
 */
export function resolveCalendarDate(
  isoTimestamp: string | null | undefined,
  utcOffsetMinutes?: number,
): { year: number; month: number; day: number; dateKey: string } | null {
  if (!isoTimestamp || typeof isoTimestamp !== 'string') return null;
  const parsed = Date.parse(isoTimestamp);
  if (!Number.isFinite(parsed)) return null;

  let effectiveOffsetMinutes = utcOffsetMinutes;
  if (effectiveOffsetMinutes === undefined) {
    if (isoTimestamp.endsWith('Z')) {
      effectiveOffsetMinutes = 0;
    } else {
      const plus = isoTimestamp.lastIndexOf('+');
      const minus = isoTimestamp.lastIndexOf('-');
      const idx = Math.max(plus, minus);
      if (idx > 10) {
        const sign = isoTimestamp[idx] === '-' ? -1 : 1;
        const hh = Number(isoTimestamp.slice(idx + 1, idx + 3));
        const mm = Number(isoTimestamp.slice(idx + 4, idx + 6));
        if (Number.isInteger(hh) && Number.isInteger(mm)) {
          effectiveOffsetMinutes = sign * (hh * 60 + mm);
        }
      }
    }
  }

  const shiftedMs = parsed + (effectiveOffsetMinutes ?? 0) * 60_000;
  const epochDays = Math.floor(shiftedMs / 86_400_000);
  const { year, month, day } = epochDaysToCivil(epochDays);
  if (month < 1 || month > 12 || day < 1 || day > daysInMonth(year, month)) return null;
  return { year, month, day, dateKey: `${pad4(year)}-${pad2(month)}-${pad2(day)}` };
}

export function resolveCalendarBucket(
  doc: { createdAt: string | null; calendar?: BatchCalendarKeys },
  mode: GroupingMode,
  utcOffsetMinutes?: number,
): CalendarBucket {
  let dateKey: string | null = null;
  let monthKey: string | null = null;
  let weekKey: string | null = null;

  if (doc.calendar) {
    dateKey = doc.calendar.date;
    monthKey = doc.calendar.month;
    weekKey = doc.calendar.week;
  } else {
    const resolved = resolveCalendarDate(doc.createdAt, utcOffsetMinutes);
    if (resolved) {
      dateKey = resolved.dateKey;
      monthKey = `${pad4(resolved.year)}-${pad2(resolved.month)}`;
      weekKey = isoWeekFromCivil(resolved.year, resolved.month, resolved.day).weekKey;
    }
  }

  if (!dateKey || !monthKey || !weekKey) {
    return {
      bucketKey: 'undated',
      bucketLabel: 'Без даты',
      parentKey: null,
      parentLabel: null,
      sortKey: '9999-99-99',
      undated: true,
    };
  }

  const year = Number(monthKey.slice(0, 4));
  const month = Number(monthKey.slice(5, 7));
  const monthLabel = `${monthKey} · ${MONTHS_RU[month - 1]} ${year}`;

  if (mode === 'month') {
    return {
      bucketKey: `month:${monthKey}`,
      bucketLabel: monthLabel,
      parentKey: null,
      parentLabel: null,
      sortKey: monthKey,
      undated: false,
    };
  }

  if (mode === 'day') {
    return {
      bucketKey: `day:${dateKey}`,
      bucketLabel: dateKey,
      parentKey: `month:${monthKey}`,
      parentLabel: monthLabel,
      sortKey: dateKey,
      undated: false,
    };
  }

  const isoYear = weekKey.slice(0, 4);
  return {
    bucketKey: `week:${weekKey}`,
    bucketLabel: `${weekKey} · ${isoWeekRangeFromKey(weekKey)}`,
    parentKey: `year:${isoYear}`,
    parentLabel: `${isoYear} год`,
    sortKey: weekKey,
    undated: false,
  };
}

export function computeDateRange(
  docs: readonly { createdAt: string | null; calendar?: BatchCalendarKeys }[],
  utcOffsetMinutes?: number,
): { minDate: string | null; maxDate: string | null; undatedCount: number } {
  let minDate: string | null = null;
  let maxDate: string | null = null;
  let undatedCount = 0;

  for (const doc of docs) {
    const dateKey = doc.calendar?.date ?? resolveCalendarDate(doc.createdAt, utcOffsetMinutes)?.dateKey ?? null;
    if (!dateKey) {
      undatedCount++;
      continue;
    }
    if (minDate === null || dateKey < minDate) minDate = dateKey;
    if (maxDate === null || dateKey > maxDate) maxDate = dateKey;
  }

  return { minDate, maxDate, undatedCount };
}
