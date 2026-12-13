import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  computeDateRange,
  isoWeekFromCivil,
  resolveCalendarBucket,
  resolveCalendarDate,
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
