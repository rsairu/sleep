/**
 * Pure stats helpers for the matrix page (and math-tests).
 * Depends on time-utils.js globals: timeToMinutes, normalizeTimeForAveraging,
 * denormalizeTimeForAveraging, normalizeWakeTimeForAveraging, parseSleepDateToLocalDate.
 * Depends on sleep-utils.js: isWeekend, isHoliday. Natural wake / wake lag come from
 * classifyWake (sleep-utils.js) — never classify inline here.
 */
(function (root) {
  'use strict';

  function isScheduledDay(day) {
    return !root.isWeekend(day.date) && !root.isHoliday(day.date);
  }

  /** @param {string} periodKey '7' | '30' | '90' | 'year' */
  function filterDaysByPeriod(days, periodKey, endDate) {
    if (!days || !days.length) return [];
    const end = new Date(endDate);
    end.setHours(0, 0, 0, 0);
    let start;
    if (periodKey === 'year') {
      start = new Date(end.getFullYear(), 0, 1);
    } else {
      const n = parseInt(periodKey, 10);
      const span = Number.isFinite(n) && n > 0 ? n : 7;
      start = new Date(end);
      start.setDate(start.getDate() - (span - 1));
    }
    return days.filter(function (day) {
      const d = root.parseSleepDateToLocalDate(day.date);
      if (Number.isNaN(d.getTime())) return false;
      d.setHours(0, 0, 0, 0);
      return d >= start && d <= end;
    });
  }

  function splitAllWorkFree(days) {
    const work = [];
    const free = [];
    for (let i = 0; i < days.length; i++) {
      const day = days[i];
      if (isScheduledDay(day)) work.push(day);
      else free.push(day);
    }
    return { all: days.slice(), work: work, free: free };
  }

  /** Shortest distance between two clock faces on a 24h circle (minutes). */
  function absClockDiffMinutes(a, b) {
    const d = Math.abs(a - b) % 1440;
    return Math.min(d, 1440 - d);
  }

  /** Signed difference from `from` to `to` on circle, range (-720, 720]. */
  function signedClockDiffMinutes(to, from) {
    let d = to - from;
    if (d > 720) d -= 1440;
    if (d <= -720) d += 1440;
    return d;
  }

  /**
   * Per-night mid-sleep clock (0–1439) after overnight adjustment; null if unusable.
   * Canonical with stats.js: mid = (ss + seAdj) / 2, midClock = round(mid) mod 1440.
   */
  function perNightMidSleepClockMinutes(day) {
    const ss = root.timeToMinutes(day.sleepStart);
    const se = root.timeToMinutes(day.sleepEnd);
    if (!Number.isFinite(ss) || !Number.isFinite(se)) return null;
    const seAdj = se < ss ? se + 1440 : se;
    const mid = (ss + seAdj) / 2;
    return ((Math.round(mid) % 1440) + 1440) % 1440;
  }

  /** Average mid-sleep clock using normalizeTimeForAveraging / denormalizeTimeForAveraging. */
  function averageMidSleepClockMinutes(days) {
    if (!days || !days.length) return null;
    let sum = 0;
    let n = 0;
    for (let i = 0; i < days.length; i++) {
      const m = perNightMidSleepClockMinutes(days[i]);
      if (m === null) continue;
      sum += root.normalizeTimeForAveraging(m);
      n++;
    }
    if (!n) return null;
    return root.denormalizeTimeForAveraging(Math.round(sum / n));
  }

  /** |free − work| on circle (Roenneberg-style magnitude in minutes). */
  function socialLagMinutes(workDays, freeDays) {
    const w = averageMidSleepClockMinutes(workDays);
    const f = averageMidSleepClockMinutes(freeDays);
    if (w === null || f === null) return null;
    if (!workDays.length || !freeDays.length) return null;
    return absClockDiffMinutes(f, w);
  }

  /** Night labels, index 0 = Sunday night (the sleep that ends on a Monday wake-day key). */
  const NIGHT_OF_WEEK_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

  /**
   * Night-of-week for a row: the row's date is the wake day, so the night is the day before.
   * @returns {number|null} 0 = Sunday night … 6 = Saturday night
   */
  function nightOfWeekIndex(day) {
    const d = root.parseSleepDateToLocalDate(day.date);
    if (Number.isNaN(d.getTime())) return null;
    return (d.getDay() + 6) % 7;
  }

  /** Night sleep only (sleep start → wake). The row's nap is on the wake day, not that night. */
  function nightSleepMinutes(day) {
    const ss = root.timeToMinutes(day.sleepStart);
    const se = root.timeToMinutes(day.sleepEnd);
    if (!Number.isFinite(ss) || !Number.isFinite(se)) return null;
    return root.durationMinutes(ss, se);
  }

  /**
   * Equal-weight average night sleep per night of the week (Sunday night first).
   * @returns {Array<{ index: number, name: string, avgMinutes: number|null, count: number }>}
   */
  function averageNightSleepByNightOfWeek(days) {
    const sums = [0, 0, 0, 0, 0, 0, 0];
    const counts = [0, 0, 0, 0, 0, 0, 0];
    const list = days || [];
    for (let i = 0; i < list.length; i++) {
      const idx = nightOfWeekIndex(list[i]);
      const m = nightSleepMinutes(list[i]);
      if (idx === null || m === null) continue;
      sums[idx] += m;
      counts[idx]++;
    }
    return NIGHT_OF_WEEK_NAMES.map(function (name, idx) {
      return {
        index: idx,
        name: name,
        avgMinutes: counts[idx] ? Math.round(sums[idx] / counts[idx]) : null,
        count: counts[idx]
      };
    });
  }

  root.StatsAggregates = {
    nightOfWeekIndex: nightOfWeekIndex,
    nightSleepMinutes: nightSleepMinutes,
    averageNightSleepByNightOfWeek: averageNightSleepByNightOfWeek,
    isScheduledDay: isScheduledDay,
    filterDaysByPeriod: filterDaysByPeriod,
    splitAllWorkFree: splitAllWorkFree,
    perNightMidSleepClockMinutes: perNightMidSleepClockMinutes,
    averageMidSleepClockMinutes: averageMidSleepClockMinutes,
    absClockDiffMinutes: absClockDiffMinutes,
    signedClockDiffMinutes: signedClockDiffMinutes,
    socialLagMinutes: socialLagMinutes
  };
})(typeof globalThis !== 'undefined' ? globalThis : typeof window !== 'undefined' ? window : this);
