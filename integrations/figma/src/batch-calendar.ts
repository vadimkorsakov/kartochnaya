import type { BatchCalendarKeys, GroupingMode } from './batch-container.ts';
import {
  civilToEpochDays as _civilToEpochDays,
  computeDateRange as _computeDateRange,
  epochDaysToCivil as _epochDaysToCivil,
  isoWeekdayFromEpochDays as _isoWeekdayFromEpochDays,
  isoWeekFromCivil as _isoWeekFromCivil,
  resolveCalendarBucket as _resolveCalendarBucket,
  resolveCalendarDate as _resolveCalendarDate,
} from '../../../src/editor/figma-batch-calendar.mjs';

export type CalendarBucket = {
  bucketKey: string;
  bucketLabel: string;
  parentKey: string | null;
  parentLabel: string | null;
  sortKey: string;
  undated: boolean;
};

export const civilToEpochDays = _civilToEpochDays as (year: number, month: number, day: number) => number;

export const epochDaysToCivil = _epochDaysToCivil as (
  z: number,
) => { year: number; month: number; day: number };

export const isoWeekdayFromEpochDays = _isoWeekdayFromEpochDays as (epochDays: number) => number;

export const isoWeekFromCivil = _isoWeekFromCivil as (
  year: number,
  month: number,
  day: number,
) => {
  isoYear: number;
  isoWeek: number;
  weekKey: string;
  mondayDays: number;
  sundayDays: number;
};

export const resolveCalendarDate = _resolveCalendarDate as (
  isoTimestamp: string | null | undefined,
  utcOffsetMinutes?: number,
) => { year: number; month: number; day: number; dateKey: string } | null;

export const resolveCalendarBucket = _resolveCalendarBucket as (
  doc: { createdAt: string | null; calendar?: BatchCalendarKeys },
  mode: GroupingMode,
  utcOffsetMinutes?: number,
) => CalendarBucket;

export const computeDateRange = _computeDateRange as (
  docs: readonly { createdAt: string | null; calendar?: BatchCalendarKeys }[],
  utcOffsetMinutes?: number,
) => { minDate: string | null; maxDate: string | null; undatedCount: number };
