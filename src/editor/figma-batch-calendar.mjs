const MONTHS_RU = Object.freeze([
  'Январь', 'Февраль', 'Март', 'Апрель', 'Май', 'Июнь',
  'Июль', 'Август', 'Сентябрь', 'Октябрь', 'Ноябрь', 'Декабрь',
]);

const MONTHS_SHORT_RU = Object.freeze([
  'янв', 'фев', 'мар', 'апр', 'май', 'июн',
  'июл', 'авг', 'сен', 'окт', 'ноя', 'дек',
]);

const MONTHS_GENITIVE_RU = Object.freeze([
  'января', 'февраля', 'марта', 'апреля', 'мая', 'июня',
  'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря',
]);

const pad2 = n => String(n).padStart(2, '0');
const pad4 = n => String(n).padStart(4, '0');

function isLeapYear(year) {
  return year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
}

function daysInMonth(year, month) {
  return [31, isLeapYear(year) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1];
}

/** Civil date (year, month 1..12, day 1..31) to days since 1970-01-01 (Howard Hinnant algorithm). */
export function civilToEpochDays(year, month, day) {
  const y = year - (month <= 2 ? 1 : 0);
  const era = Math.floor(y >= 0 ? y / 400 : (y - 399) / 400);
  const yoe = y - era * 400;
  const doy = Math.floor((153 * (month + (month > 2 ? -3 : 9)) + 2) / 5) + day - 1;
  const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy;
  return era * 146097 + doe - 719468;
}

/** Days since 1970-01-01 to civil date { year, month 1..12, day 1..31 }. */
export function epochDaysToCivil(z) {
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
export function isoWeekdayFromEpochDays(epochDays) {
  return ((((epochDays + 3) % 7) + 7) % 7) + 1;
}

/** ISO 8601 week-year and week number (1..53) + Monday/Sunday epochDays. */
export function isoWeekFromCivil(year, month, day) {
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

function isoWeekRangeFromKey(weekKey) {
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
export function resolveCalendarDate(isoTimestamp, utcOffsetMinutes) {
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

function parseValidCivilDateKey(dateKey) {
  if (typeof dateKey !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(dateKey)) return null;
  const year = Number(dateKey.slice(0, 4));
  const month = Number(dateKey.slice(5, 7));
  const day = Number(dateKey.slice(8, 10));
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return null;
  if (month < 1 || month > 12 || day < 1 || day > daysInMonth(year, month)) return null;
  return { year, month, day, dateKey };
}

/**
 * Resolves the C8.1 nested calendar hierarchy (Month -> Week -> Day) without using Intl
 * or the Figma host device timezone. Authoritative `doc.calendar` keys take precedence;
 * otherwise falls back to `doc.createdAt` + `utcOffsetMinutes` / embedded ISO offset.
 * Missing or invalid dates never fall back to the current date or `updatedAt`.
 */
export function resolveCalendarHierarchy(doc, utcOffsetMinutes) {
  let civil = null;
  let isoWeekKey = null;

  if (doc && doc.calendar) {
    civil = parseValidCivilDateKey(doc.calendar.date);
    if (civil && typeof doc.calendar.week === 'string' && /^\d{4}-W(?:0[1-9]|[1-4]\d|5[0-3])$/.test(doc.calendar.week)) {
      isoWeekKey = doc.calendar.week;
    } else if (civil) {
      isoWeekKey = isoWeekFromCivil(civil.year, civil.month, civil.day).weekKey;
    }
  } else if (doc) {
    civil = resolveCalendarDate(doc.createdAt, utcOffsetMinutes);
    if (civil) {
      isoWeekKey = isoWeekFromCivil(civil.year, civil.month, civil.day).weekKey;
    }
  }

  if (!civil || !isoWeekKey) {
    return {
      undated: true,
      year: null,
      month: null,
      day: null,
      dateKey: null,
      monthKey: 'cal:undated',
      monthLabel: 'Без даты',
      monthLabelWithYear: 'Без даты',
      monthSortKey: '9999-99',
      weekKey: null,
      weekLabel: null,
      weekSortKey: null,
      dayKey: null,
      dayLabel: null,
      daySortKey: null,
      sortKey: '9999-99-99',
    };
  }

  const { year, month, day, dateKey } = civil;
  const monthIso = `${pad4(year)}-${pad2(month)}`;
  const epochDays = civilToEpochDays(year, month, day);
  const dow = isoWeekdayFromEpochDays(epochDays); // Monday = 1 .. Sunday = 7
  const mondayDays = epochDays - (dow - 1);
  const sundayDays = mondayDays + 6;
  const monthStartDays = civilToEpochDays(year, month, 1);
  const monthEndDays = civilToEpochDays(year, month, daysInMonth(year, month));
  const sliceStart = epochDaysToCivil(Math.max(mondayDays, monthStartDays)).day;
  const sliceEnd = epochDaysToCivil(Math.min(sundayDays, monthEndDays)).day;
  const monthGenitive = MONTHS_GENITIVE_RU[month - 1];
  const weekLabel = sliceStart === sliceEnd
    ? `${sliceStart} ${monthGenitive}`
    : `${sliceStart}–${sliceEnd} ${monthGenitive}`;
  const monthLabel = MONTHS_RU[month - 1];

  return {
    undated: false,
    year,
    month,
    day,
    dateKey,
    monthKey: `cal:m:${monthIso}`,
    monthLabel,
    monthLabelWithYear: `${monthLabel} ${year}`,
    monthSortKey: monthIso,
    weekKey: `cal:w:${monthIso}:${isoWeekKey}`,
    weekLabel,
    weekSortKey: `${monthIso}:${pad2(sliceStart)}:${isoWeekKey}`,
    dayKey: `cal:d:${dateKey}`,
    dayLabel: `${pad2(day)}.${pad2(month)}.${pad2(year % 100)}`,
    daySortKey: dateKey,
    sortKey: dateKey,
  };
}

export function resolveCalendarBucket(doc, mode, utcOffsetMinutes) {
  if (mode === 'calendar') {
    const h = resolveCalendarHierarchy(doc, utcOffsetMinutes);
    return {
      bucketKey: h.dayKey ?? h.monthKey,
      bucketLabel: h.undated ? h.monthLabel : `${h.monthLabel} · ${h.weekLabel} · ${h.dayLabel}`,
      parentKey: h.weekKey,
      parentLabel: h.weekLabel,
      sortKey: h.sortKey,
      undated: h.undated,
    };
  }

  let dateKey = null;
  let monthKey = null;
  let weekKey = null;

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

export function computeDateRange(docs, utcOffsetMinutes) {
  let minDate = null;
  let maxDate = null;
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

// --- C7b DST-aware local calendar helpers (browser / Node export side) ---

const DATE_FMT_CACHE = new Map();

function getTimeZoneFormatter(timeZone) {
  if (!timeZone || typeof Intl === 'undefined' || typeof Intl.DateTimeFormat !== 'function') return null;
  if (DATE_FMT_CACHE.has(timeZone)) return DATE_FMT_CACHE.get(timeZone);
  try {
    const fmt = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    });
    DATE_FMT_CACHE.set(timeZone, fmt);
    return fmt;
  } catch {
    DATE_FMT_CACHE.set(timeZone, null);
    return null;
  }
}

export function detectUserTimeZone() {
  try {
    if (typeof Intl !== 'undefined' && typeof Intl.DateTimeFormat === 'function') {
      const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
      if (typeof tz === 'string' && tz.length > 0 && tz.length <= 100) return tz;
    }
  } catch {
    // Ignore restricted Intl environments.
  }
  return undefined;
}

export function normalizeTimestampToIso(value) {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || value < 0) return null;
    const d = new Date(value);
    return Number.isFinite(d.getTime()) ? d.toISOString() : null;
  }
  if (typeof value === 'string') {
    const parsed = Date.parse(value);
    if (!Number.isFinite(parsed)) return null;
    return new Date(parsed).toISOString();
  }
  return null;
}

/**
 * Resolves the civil calendar date for a specific timestamp in `timeZone` (or the host's
 * historical local timezone for that exact instant via Date#getFullYear/getMonth/getDate),
 * without applying today's offset to historical dates across DST transitions.
 */
export function resolveCivilDateInTimeZone(isoOrEpoch, timeZone = detectUserTimeZone()) {
  const iso = normalizeTimestampToIso(isoOrEpoch);
  if (!iso) return null;
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return null;
  const dateObj = new Date(ms);

  const fmt = getTimeZoneFormatter(timeZone);
  if (fmt) {
    const parts = fmt.formatToParts(dateObj);
    const year = Number(parts.find(p => p.type === 'year')?.value);
    const month = Number(parts.find(p => p.type === 'month')?.value);
    const day = Number(parts.find(p => p.type === 'day')?.value);
    if (Number.isInteger(year) && Number.isInteger(month) && Number.isInteger(day) &&
        month >= 1 && month <= 12 && day >= 1 && day <= daysInMonth(year, month)) {
      return { year, month, day, dateKey: `${pad4(year)}-${pad2(month)}-${pad2(day)}` };
    }
  }

  const year = dateObj.getFullYear();
  const month = dateObj.getMonth() + 1;
  const day = dateObj.getDate();
  if (!Number.isInteger(year) || month < 1 || month > 12 || day < 1 || day > daysInMonth(year, month)) {
    return null;
  }
  return { year, month, day, dateKey: `${pad4(year)}-${pad2(month)}-${pad2(day)}` };
}

/**
 * Returns historical local UTC offset in minutes (UTC + offset = local) for a specific instant.
 * Used as metadata only when precomputed per-document `calendar` keys are passed.
 */
export function resolveOffsetMinutesAt(isoOrEpoch, timeZone) {
  const civil = resolveCivilDateInTimeZone(isoOrEpoch, timeZone);
  const iso = normalizeTimestampToIso(isoOrEpoch);
  if (!civil || !iso) return undefined;
  const d = new Date(Date.parse(iso));
  if (!timeZone) return -d.getTimezoneOffset();
  // Compare civil date at UTC vs target timezone using Intl hour/minute if available.
  try {
    const fmt = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    });
    const parts = fmt.formatToParts(d);
    const get = type => Number(parts.find(p => p.type === type)?.value);
    const localUtcMs = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), 0);
    const utcMinuteMs = Math.floor(d.getTime() / 60_000) * 60_000;
    const diff = Math.round((localUtcMs - utcMinuteMs) / 60_000);
    return diff >= -840 && diff <= 840 ? diff : undefined;
  } catch {
    return -d.getTimezoneOffset();
  }
}

export function computeCalendarKeys(isoOrEpoch, timeZone = detectUserTimeZone()) {
  const civil = resolveCivilDateInTimeZone(isoOrEpoch, timeZone);
  if (!civil) return undefined;
  return {
    date: civil.dateKey,
    week: isoWeekFromCivil(civil.year, civil.month, civil.day).weekKey,
    month: `${pad4(civil.year)}-${pad2(civil.month)}`,
  };
}

export function computePeriodRange(preset, now = Date.now(), timeZone = detectUserTimeZone()) {
  const today = resolveCivilDateInTimeZone(now, timeZone);
  if (!today) return { fromDate: null, toDate: null };
  const todayEpoch = civilToEpochDays(today.year, today.month, today.day);
  const formatEpoch = z => {
    const c = epochDaysToCivil(z);
    return `${pad4(c.year)}-${pad2(c.month)}-${pad2(c.day)}`;
  };

  if (preset === 'today') {
    return { fromDate: today.dateKey, toDate: today.dateKey };
  }
  if (preset === 'last-7-days') {
    return { fromDate: formatEpoch(todayEpoch - 6), toDate: today.dateKey };
  }
  if (preset === 'current-week') {
    const dow = isoWeekdayFromEpochDays(todayEpoch);
    const monday = todayEpoch - (dow - 1);
    return { fromDate: formatEpoch(monday), toDate: formatEpoch(monday + 6) };
  }
  if (preset === 'previous-week') {
    const dow = isoWeekdayFromEpochDays(todayEpoch);
    const prevMonday = todayEpoch - (dow - 1) - 7;
    return { fromDate: formatEpoch(prevMonday), toDate: formatEpoch(prevMonday + 6) };
  }
  if (preset === 'current-month') {
    const first = `${pad4(today.year)}-${pad2(today.month)}-01`;
    const last = `${pad4(today.year)}-${pad2(today.month)}-${pad2(daysInMonth(today.year, today.month))}`;
    return { fromDate: first, toDate: last };
  }
  return { fromDate: null, toDate: null };
}

export function formatDateRangeLabel(docs, timeZone = detectUserTimeZone()) {
  let minDate = null;
  let maxDate = null;
  for (const doc of docs) {
    const dateKey = doc.calendar?.date ?? computeCalendarKeys(doc.createdAt, timeZone)?.date ?? null;
    if (!dateKey) continue;
    if (minDate === null || dateKey < minDate) minDate = dateKey;
    if (maxDate === null || dateKey > maxDate) maxDate = dateKey;
  }
  if (!minDate || !maxDate) return 'без-даты';
  return minDate === maxDate ? minDate : `${minDate} – ${maxDate}`;
}
