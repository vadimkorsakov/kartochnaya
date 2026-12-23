import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  computeDateRange,
  isoWeekFromCivil,
  resolveCalendarBucket,
  resolveCalendarDate,
  resolveCalendarHierarchy,
} from '../src/batch-calendar.ts';

test('ISO 8601 week calculation handles year-crossing weeks accurately', () => {
  // 2025-12-29 is Monday of ISO week 2026-W01
  assert.equal(isoWeekFromCivil(2025, 12, 29).weekKey, '2026-W01');
  assert.equal(isoWeekFromCivil(2025, 12, 31).weekKey, '2026-W01');
  assert.equal(isoWeekFromCivil(2026, 1, 1).weekKey, '2026-W01');
  assert.equal(isoWeekFromCivil(2026, 1, 4).weekKey, '2026-W01');
  assert.equal(isoWeekFromCivil(2026, 1, 5).weekKey, '2026-W02');

  // 2021-01-01 (Friday) belongs to ISO week 2020-W53
  assert.equal(isoWeekFromCivil(2021, 1, 1).weekKey, '2020-W53');
  assert.equal(isoWeekFromCivil(2021, 1, 4).weekKey, '2021-W01');
});

test('midnight and timezone offsets map to expected calendar date', () => {
  // 2026-03-15T22:30:00Z -> 2026-03-16 in UTC+3, 2026-03-15 in UTC-5
  assert.equal(resolveCalendarDate('2026-03-15T22:30:00.000Z', 180)?.dateKey, '2026-03-16');
  assert.equal(resolveCalendarDate('2026-03-15T22:30:00.000Z', -300)?.dateKey, '2026-03-15');
  assert.equal(resolveCalendarDate('2026-03-15T23:59:59+03:00')?.dateKey, '2026-03-15');
  assert.equal(resolveCalendarDate('2026-03-16T00:00:00+03:00')?.dateKey, '2026-03-16');
});

test('month/week/day grouping modes and missing date fallback', () => {
  const doc = { createdAt: '2025-12-30T14:00:00Z' };

  const dayBucket = resolveCalendarBucket(doc, 'day', 0);
  assert.equal(dayBucket.bucketKey, 'day:2025-12-30');
  assert.equal(dayBucket.parentKey, 'month:2025-12');

  const weekBucket = resolveCalendarBucket(doc, 'week', 0);
  assert.equal(weekBucket.bucketKey, 'week:2026-W01');
  assert.equal(weekBucket.parentKey, 'year:2026');

  const monthBucket = resolveCalendarBucket(doc, 'month', 0);
  assert.equal(monthBucket.bucketKey, 'month:2025-12');
  assert.equal(monthBucket.parentKey, null);

  const undated = resolveCalendarBucket({ createdAt: null }, 'day', 180);
  assert.equal(undated.bucketKey, 'undated');
  assert.equal(undated.bucketLabel, 'Без даты');
  assert.equal(undated.undated, true);

  const precomputed = resolveCalendarBucket(
    {
      createdAt: null,
      calendar: { date: '2026-04-02', week: '2026-W14', month: '2026-04' },
    },
    'week',
  );
  assert.equal(precomputed.bucketKey, 'week:2026-W14');
  assert.equal(precomputed.undated, false);
});

test('computeDateRange computes min, max and undated counts', () => {
  const range = computeDateRange([
    { createdAt: '2026-03-10T10:00:00Z' },
    { createdAt: null },
    { createdAt: '2025-12-31T23:00:00Z' },
  ], 180);
  assert.deepEqual(range, { minDate: '2026-01-01', maxDate: '2026-03-10', undatedCount: 1 });
});

test('resolveCalendarHierarchy formats weeks within month bounds, handles leap/year-crossing/TZ/DST/multi-year/undated', () => {
  // Normal mid-month week (2026-01-12 Mon .. 2026-01-18 Sun)
  const midJan = resolveCalendarHierarchy({ createdAt: '2026-01-14T10:00:00+03:00' });
  assert.equal(midJan.undated, false);
  assert.equal(midJan.monthKey, 'cal:m:2026-01');
  assert.equal(midJan.monthLabel, 'Январь');
  assert.equal(midJan.monthLabelWithYear, 'Январь 2026');
  assert.equal(midJan.weekKey, 'cal:w:2026-01:2026-W03');
  assert.equal(midJan.weekLabel, '12–18 января');
  assert.equal(midJan.dayKey, 'cal:d:2026-01-14');
  assert.equal(midJan.dayLabel, '14.01.26');

  // Same ISO week number in different year produces distinct keys!
  const midJan2025 = resolveCalendarHierarchy({ createdAt: '2025-01-14T10:00:00+03:00' });
  assert.equal(midJan2025.weekKey, 'cal:w:2025-01:2025-W03');
  assert.notEqual(midJan2025.monthKey, midJan.monthKey);
  assert.notEqual(midJan2025.weekKey, midJan.weekKey);
  assert.equal(midJan2025.monthLabelWithYear, 'Январь 2025');

  // Year boundary: 2025-12-29 (Mon) .. 2026-01-04 (Sun) belongs to ISO 2026-W01 but splits by calendar month!
  const dec29 = resolveCalendarHierarchy({ createdAt: '2025-12-29T12:00:00Z' }, 0);
  const jan02 = resolveCalendarHierarchy({ createdAt: '2026-01-02T12:00:00Z' }, 0);
  assert.equal(dec29.monthKey, 'cal:m:2025-12');
  assert.equal(dec29.weekKey, 'cal:w:2025-12:2026-W01');
  assert.equal(dec29.weekLabel, '29–31 декабря');
  assert.equal(dec29.dayLabel, '29.12.25');
  assert.equal(jan02.monthKey, 'cal:m:2026-01');
  assert.equal(jan02.weekKey, 'cal:w:2026-01:2026-W01');
  assert.equal(jan02.weekLabel, '1–4 января');
  assert.equal(jan02.dayLabel, '02.01.26');

  // Single-day week slice at start of month: 2026-02-01 is Sunday!
  const feb01 = resolveCalendarHierarchy({ createdAt: '2026-02-01T08:00:00Z' }, 0);
  assert.equal(feb01.weekLabel, '1 февраля');
  assert.equal(feb01.dayLabel, '01.02.26');
  const jan31 = resolveCalendarHierarchy({ createdAt: '2026-01-31T08:00:00Z' }, 0);
  assert.equal(jan31.weekLabel, '26–31 января');

  // Leap year 2024-02-29 (Thursday)
  const leap = resolveCalendarHierarchy({ createdAt: '2024-02-29T12:00:00Z' }, 0);
  assert.equal(leap.monthKey, 'cal:m:2024-02');
  assert.equal(leap.weekLabel, '26–29 февраля');
  assert.equal(leap.dayLabel, '29.02.24');

  // Authoritative doc.calendar is NOT shifted by host timezone or utcOffsetMinutes
  const authDoc = resolveCalendarHierarchy(
    {
      createdAt: '2026-03-15T23:30:00.000Z',
      calendar: { date: '2026-03-16', week: '2026-W12', month: '2026-03' },
    },
    -300,
  );
  assert.equal(authDoc.dayKey, 'cal:d:2026-03-16');
  assert.equal(authDoc.dayLabel, '16.03.26');
  assert.equal(authDoc.weekLabel, '16–22 марта');

  // Invalid doc.calendar.date falls back safely to undated (never substitutes today)
  const invalidCal = resolveCalendarHierarchy({
    createdAt: '2026-03-10T10:00:00Z',
    calendar: { date: '2026-02-30', week: '2026-W09', month: '2026-02' },
  });
  assert.equal(invalidCal.undated, true);
  assert.equal(invalidCal.monthKey, 'cal:undated');
  assert.equal(invalidCal.monthLabel, 'Без даты');

  // Undated document
  const undated = resolveCalendarHierarchy({ createdAt: null }, 180);
  assert.equal(undated.undated, true);
  assert.equal(undated.monthKey, 'cal:undated');
  assert.equal(undated.weekKey, null);
  assert.equal(undated.dayKey, null);

  // resolveCalendarBucket supports 'calendar' mode
  const bucket = resolveCalendarBucket({ createdAt: '2026-01-14T10:00:00+03:00' }, 'calendar');
  assert.equal(bucket.bucketKey, 'cal:d:2026-01-14');
  assert.equal(bucket.parentKey, 'cal:w:2026-01:2026-W03');
  assert.equal(bucket.bucketLabel, 'Январь · 12–18 января · 14.01.26');
});
