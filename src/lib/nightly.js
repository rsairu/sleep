// Configuration constants
const ALARM_TO_WAKE_WARNING_THRESHOLD = 60; // minutes
/** Earlier logged nights required before timing flags or heatmap colors apply (🌱 learning below this). */
const DEVIATION_MIN_PRIOR_NIGHTS = RECENT_AVERAGE_FORMING_MIN;
const DAY_MINUTES = 1440;
/** Weight when blending sleep-relative vs day-relative variation (internal only). */
const BLEND_ALPHA = 0.75;
/** Total sleep (main + nap) below these minute thresholds adds a duration flag (absolute floor; combined with relative short-sleep via max severity, not stacked). */
const ABS_DURATION_SLIGHT_LT_MIN = 360; // < 6h → slight
const ABS_DURATION_MODERATE_LT_MIN = 300; // < 5h → moderate
const ABS_DURATION_SEVERE_LT_MIN = 240; // < 4h → severe
const DATA_FILES = {
  sleep: 'data/sleep-data.json'
};

/** Internal nav href (MPA or SPA) from routes-data.mjs. */
function restoreMpaHref(key) {
  const g = typeof globalThis !== 'undefined' ? globalThis : typeof window !== 'undefined' ? window : null;
  const d = g && g.__restoreRoutesData;
  if (d && typeof d.internalNavHref === 'function') return d.internalNavHref(key);
  if (d && typeof d.mpaHref === 'function') return d.mpaHref(key);
  return '#';
}

// Time constants
const MILLISECONDS_PER_DAY = 86400000;
// Timeline runs 21:00 to 21:00 (24 hours). Ticks: 21 (start), 0, 4, 8, 12, 16, 21 (end)
// In timeline minutes: 0, 180, 420, 660, 900, 1140, 1440
const TIME_TICKS = [0, 180, 420, 660, 900, 1140, 1440]; // 21, 0, 4, 8, 12, 16, 21 hours
const TIMELINE_START_MINUTES = 1260; // 21:00 in minutes
const PREVIOUS_DAY_DURATION = 180; // 3 hours from 21:00 to 00:00

// Holidays data (from sleep-utils.js HOLIDAYS_BY_YEAR)
let holidays = typeof window !== 'undefined' && window.HOLIDAYS_BY_YEAR ? window.HOLIDAYS_BY_YEAR : {};

// Note: parseDateString, getDateFromString, isHoliday, and isWeekend are in sleep-utils.js (ISO `YYYY-MM-DD` sleep keys).

// Get Monday of the week for a given date (Monday-Sunday weeks)
function getMondayOfWeek(date) {
  const d = new Date(date);
  const day = d.getDay();
  const diff = d.getDate() - day + (day === 0 ? -6 : 1); // Adjust when day is Sunday
  d.setDate(diff);
  return d;
}

// Get week number (ISO week number)
function getWeekNumber(date) {
  const d = new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()));
  const dayNum = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  return Math.ceil((((d - yearStart) / MILLISECONDS_PER_DAY) + 1) / 7);
}

// Group days by week (Monday-Sunday)
function groupDaysByWeek(days) {
  const weeks = new Map();
  
  days.forEach(day => {
    const date = getDateFromString(day.date);
    const monday = getMondayOfWeek(new Date(date));
    const weekKey = monday.getTime();
    
    if (!weeks.has(weekKey)) {
      weeks.set(weekKey, {
        monday: monday,
        days: []
      });
    }
    weeks.get(weekKey).days.push(day);
  });
  
  // Convert to array and sort by date (most recent first)
  return Array.from(weeks.values()).sort((a, b) => b.monday.getTime() - a.monday.getTime());
}

// True if the week is current or the week immediately before (both shown expanded by default)
function isCurrentOrPreviousWeek(monday) {
  const currentMonday = getMondayOfWeek(getAppDate());
  currentMonday.setHours(0, 0, 0, 0);
  const weekMon = new Date(monday);
  weekMon.setHours(0, 0, 0, 0);
  const prevMonday = new Date(currentMonday);
  prevMonday.setDate(prevMonday.getDate() - 7);
  return weekMon.getTime() === currentMonday.getTime() || weekMon.getTime() === prevMonday.getTime();
}

// Format date range for week header
function formatWeekRange(monday) {
  const sunday = new Date(monday);
  sunday.setDate(sunday.getDate() + 6);
  
  const formatDate = (date) => {
    const month = date.getMonth() + 1;
    const day = date.getDate();
    return `${month}/${day}`;
  };
  
  return `${formatDate(monday)} - ${formatDate(sunday)}`;
}

// Note: timeToMinutes lives in time-utils.js (global).

// Convert time (minutes from midnight) to timeline position
// Timeline runs 21:00 to 21:00 (24h). Times >= 21:00 (1260) → 0–179; times < 21:00 → 180–1439
function timeToTimelinePosition(minutesFromMidnight) {
  if (minutesFromMidnight >= TIMELINE_START_MINUTES) {
    // 21:00–23:59
    return minutesFromMidnight - TIMELINE_START_MINUTES;
  } else {
    // 00:00–20:59 (next day on timeline)
    return minutesFromMidnight + PREVIOUS_DAY_DURATION;
  }
}

// Bed time uses same timeline position as everything else (timeline now starts at 21:00)
function bedMinutesForTimeline(bedMinutes) {
  return timeToTimelinePosition(bedMinutes);
}

// Note: formatDuration and formatTime are in time-utils.js (global).

// Note: calculateTotalSleep is now in sleep-utils.js

// Note: normalizeTimeForComparison, normalizeTimeForAveraging, and denormalizeTimeForAveraging
// are in time-utils.js (global).

function blendedVariationPercent(diffMinutes, avgSleepDurationMinutes) {
  const sleepBase = Math.max(avgSleepDurationMinutes, 1);
  const pctSleep = (diffMinutes / sleepBase) * 100;
  const pctDay = (diffMinutes / DAY_MINUTES) * 100;
  return BLEND_ALPHA * pctSleep + (1 - BLEND_ALPHA) * pctDay;
}

/** @returns {'slight'|'moderate'|'severe'|null} */
function severityFromBlendedPercent(p) {
  if (p < 5) return null;
  if (p < 10) return 'slight';
  if (p < 19) return 'moderate';
  return 'severe';
}

const SEVERITY_RANK = { slight: 1, moderate: 2, severe: 3 };

function maxSeverity(a, b) {
  if (!a) return b || null;
  if (!b) return a;
  return SEVERITY_RANK[a] >= SEVERITY_RANK[b] ? a : b;
}

/** Total sleep minutes (including nap): absolute short-sleep tiers; null if ≥ 6h. Nightly flags and Recent stats share it. */
function severityFromAbsoluteTotalSleepMinutes(totalMinutes) {
  if (totalMinutes >= ABS_DURATION_SLIGHT_LT_MIN) return null;
  if (totalMinutes < ABS_DURATION_SEVERE_LT_MIN) return 'severe';
  if (totalMinutes < ABS_DURATION_MODERATE_LT_MIN) return 'moderate';
  return 'slight';
}

/** Calendar / quality ramp: slight | moderate | severe from WASO count, or null if none. */
function wasoQualitySeverity(day) {
  const frag = normalizeFragmentationLevel(day);
  if (!frag) return null;
  if (frag === 'mild') return 'slight';
  if (frag === 'moderate') return 'moderate';
  return 'severe';
}

/**
 * Deviation-flag baseline for days[currentIndex]: the recent average of the logged entries *before* it
 * (`computeRecentAverages` with endBeforeIndex — same window and recency weights as Natural, night excluded).
 * Fell-asleep / wake are unrounded means on the extended axis. Learning until DEVIATION_MIN_PRIOR_NIGHTS.
 * Spec: docs/recent-average.md § Per-night baselines.
 */
function getDeviationBaseline(days, currentIndex) {
  const avg = computeRecentAverages(days, { endBeforeIndex: currentIndex });
  const sampleSize = avg ? avg.sampleSize : 0;
  if (sampleSize < DEVIATION_MIN_PRIOR_NIGHTS) {
    return { insufficient: true, sampleSize: sampleSize };
  }
  return {
    insufficient: false,
    sampleSize: sampleSize,
    /** 'forming' (🌿, 7–13 earlier nights) or 'established' */
    stage: getRecentAverageStage(sampleSize),
    avgFellAsleepTime: avg.exact.sleepStartNorm,
    avgWakeTime: avg.exact.sleepEndNorm,
    avgSleepDuration: avg.exact.sleepDuration
  };
}

function analyzeTimingDeviations(day, recentAverages) {
  const avgSleep = recentAverages.avgSleepDuration;
  const fellAsleepTime = timeToMinutes(day.sleepStart);
  const normalizedFellAsleep = normalizeTimeForAveraging(fellAsleepTime);
  // Only flag asleep when later than average (earlier is not penalized).
  const asleepLaterThanAvg = normalizedFellAsleep > recentAverages.avgFellAsleepTime;
  const asleepDiff = asleepLaterThanAvg
    ? normalizedFellAsleep - recentAverages.avgFellAsleepTime
    : 0;
  const asleepSeverity = asleepLaterThanAvg
    ? severityFromBlendedPercent(blendedVariationPercent(asleepDiff, avgSleep))
    : null;

  const sleepDuration = calculateTotalSleep(day);
  // Relative: only when shorter than average. Absolute: < 6h / < 5h / < 4h. Worst of the two (not additive).
  const durationShorterThanAvg = sleepDuration < recentAverages.avgSleepDuration;
  const durDiff = durationShorterThanAvg
    ? recentAverages.avgSleepDuration - sleepDuration
    : 0;
  const relativeDurationSeverity = durationShorterThanAvg
    ? severityFromBlendedPercent(blendedVariationPercent(durDiff, avgSleep))
    : null;
  const absoluteDurationSeverity = severityFromAbsoluteTotalSleepMinutes(sleepDuration);
  const durationSeverity = maxSeverity(relativeDurationSeverity, absoluteDurationSeverity);

  const wakeTime = timeToMinutes(day.sleepEnd);
  const normalizedWake = normalizeWakeTimeForAveraging(fellAsleepTime, wakeTime);
  const wakeDiff = Math.abs(normalizedWake - recentAverages.avgWakeTime);
  const wakeSeverity = severityFromBlendedPercent(blendedVariationPercent(wakeDiff, avgSleep));

  return {
    normalizedFellAsleep,
    asleepDiff,
    asleepSeverity,
    sleepDuration,
    durDiff,
    durationSeverity,
    relativeDurationSeverity,
    absoluteDurationSeverity,
    normalizedWake,
    wakeDiff,
    wakeSeverity
  };
}

function computeWorstQualitySeverity(day, recentAverages) {
  if (!recentAverages || recentAverages.insufficient) return 'none';
  const t = analyzeTimingDeviations(day, recentAverages);
  let worst = maxSeverity(t.asleepSeverity, t.durationSeverity);
  worst = maxSeverity(worst, wasoQualitySeverity(day));
  return worst || 'none';
}

// ---------------------------------------------------------------------------
// Recent stats (dashboard): this calendar week vs the week before.
// Equal-weight averages per window (averageSleepNights), compared with the flag math above
// (blendedVariationPercent + severityFromBlendedPercent). Spec: docs/math.md § Recent stats.
// ---------------------------------------------------------------------------

/** Calendar days per window. */
const RECENT_STATS_SPAN_DAYS = 7;
/** Logged nights a window needs before it is compared. */
const RECENT_STATS_MIN_NIGHTS = 4;

/**
 * Which direction of change can be colored, per metric (others stay neutral):
 *   'later' — clock time moving later; 'both' — either way; 'less' — shorter; 'more' — longer.
 * Mirrors the nightly flags: fell-asleep later-only, wake both ways, duration shorter-only.
 */
const RECENT_STATS_METRICS = [
  { id: 'bed', kind: 'clock', field: 'bedNorm', flagWhen: 'later' },
  { id: 'asleep', kind: 'clock', field: 'sleepStartNorm', flagWhen: 'later' },
  { id: 'wake', kind: 'clock', field: 'sleepEndNorm', flagWhen: 'both' },
  { id: 'totalSleep', kind: 'duration', field: 'sleepDuration', flagWhen: 'less' },
  { id: 'sleepLag', kind: 'duration', field: 'sleepLag', flagWhen: 'more' },
  { id: 'wakeLag', kind: 'signedDuration', field: 'wakeLag', flagWhen: 'more' }
];

/** Logged nights whose night key falls in [startKey, endKey] (ISO keys compare as strings). */
function daysInSleepKeyRange(days, startKey, endKey) {
  return days.filter(function (day) {
    const k = normalizeSleepDateKey(day.date);
    return k !== '' && k >= startKey && k <= endKey;
  });
}

/**
 * Compare the current window (the newest logged night key and the RECENT_STATS_SPAN_DAYS − 1 days
 * before it) with the window of the same length right before it.
 * @param {Array<object>} days newest-first
 * @param {{ endKey?: string }} [options] endKey overrides the anchor night key (tests)
 * @returns {null | {
 *   spanDays: number, endKey: string, currentCount: number, previousCount: number, comparable: boolean,
 *   metrics: Object<string, {
 *     id: string, kind: string, current: number|null, previous: number|null,
 *     delta: number|null, percent: number|null, severity: 'slight'|'moderate'|'severe'|null,
 *     absoluteSeverity: 'slight'|'moderate'|'severe'|null, shifted: boolean,
 *     status: 'ok'|'insufficient'|'noAlarmCurrent'|'noAlarmPrevious'
 *   }>
 * }}
 * current / previous: clock minutes 0–1439 for clock metrics, minutes for durations (wake lag signed).
 * delta: unrounded current − previous (extended axis for clock times). percent: blended %, unrounded.
 */
function computeRecentStatsComparison(days, options) {
  const list = Array.isArray(days) ? days : [];
  if (!list.length) return null;
  const opts = options || {};
  let endKey = opts.endKey ? normalizeSleepDateKey(opts.endKey) : '';
  if (!endKey) {
    for (let i = 0; i < list.length; i++) {
      const k = normalizeSleepDateKey(list[i].date);
      if (k && k > endKey) endKey = k;
    }
  }
  if (!endKey) return null;

  const span = RECENT_STATS_SPAN_DAYS;
  const currentDays = daysInSleepKeyRange(list, addCalendarDaysToSleepDateKey(endKey, -(span - 1)), endKey);
  const previousDays = daysInSleepKeyRange(
    list,
    addCalendarDaysToSleepDateKey(endKey, -(2 * span - 1)),
    addCalendarDaysToSleepDateKey(endKey, -span)
  );
  const cur = currentDays.length >= RECENT_STATS_MIN_NIGHTS ? averageSleepNights(currentDays) : null;
  const prev = previousDays.length >= RECENT_STATS_MIN_NIGHTS ? averageSleepNights(previousDays) : null;
  const comparable = Boolean(cur && prev);
  // Same baseline as a nightly flag: the comparison period's average total sleep.
  const baselineSleep = prev ? prev.exact.sleepDuration : null;

  const metrics = {};
  RECENT_STATS_METRICS.forEach(function (m) {
    const curExact = cur ? cur.exact[m.field] : null;
    const prevExact = prev ? prev.exact[m.field] : null;
    const out = {
      id: m.id,
      kind: m.kind,
      current: null,
      previous: null,
      delta: null,
      percent: null,
      severity: null,
      absoluteSeverity: null,
      shifted: false,
      status: 'ok'
    };
    if (cur && curExact != null) {
      out.current = m.kind === 'clock' ? denormalizeTimeForAveraging(Math.round(curExact)) : Math.round(curExact);
    }
    if (prev && prevExact != null) {
      out.previous = m.kind === 'clock' ? denormalizeTimeForAveraging(Math.round(prevExact)) : Math.round(prevExact);
    }
    // Absolute short-sleep floor applies to this week's average whether or not it changed.
    if (m.id === 'totalSleep' && cur) {
      out.absoluteSeverity = severityFromAbsoluteTotalSleepMinutes(curExact);
    }

    if (!comparable) {
      out.status = 'insufficient';
      out.severity = out.absoluteSeverity;
    } else if (curExact == null) {
      out.status = 'noAlarmCurrent';
    } else if (prevExact == null) {
      out.status = 'noAlarmPrevious';
    } else {
      const delta = curExact - prevExact;
      const percent = blendedVariationPercent(Math.abs(delta), baselineSleep);
      out.delta = delta;
      out.percent = percent;
      const counts =
        m.flagWhen === 'both' ||
        ((m.flagWhen === 'later' || m.flagWhen === 'more') && delta > 0) ||
        (m.flagWhen === 'less' && delta < 0);
      const relative = counts ? severityFromBlendedPercent(percent) : null;
      out.severity = maxSeverity(relative, out.absoluteSeverity);
      // A change in the uncolored direction that would otherwise reach slight: shown as a neutral "Shifted".
      out.shifted = !counts && severityFromBlendedPercent(percent) != null;
    }
    metrics[m.id] = out;
  });

  return {
    spanDays: span,
    endKey: endKey,
    currentCount: currentDays.length,
    previousCount: previousDays.length,
    comparable: comparable,
    metrics: metrics
  };
}

/** Displayed % (whole number, rounded down so the number and the color threshold always agree). */
function recentStatsDisplayPercent(percent) {
  return percent == null ? null : Math.floor(percent);
}

/** Prefer explaining whichever source sets combined duration severity (relative vs absolute). */
function durationDeviationCopy(t) {
  const abs = t.absoluteDurationSeverity;
  const rel = t.relativeDurationSeverity;
  if (!t.durationSeverity) return { html: '', plain: '' };
  const absDrives = abs && (!rel || SEVERITY_RANK[abs] >= SEVERITY_RANK[rel]);
  if (absDrives && abs) {
    if (abs === 'severe') {
      return { html: '<strong>Duration</strong>: under 4 hours total', plain: 'Duration: under 4 hours total' };
    }
    if (abs === 'moderate') {
      return { html: '<strong>Duration</strong>: under 5 hours total', plain: 'Duration: under 5 hours total' };
    }
    return { html: '<strong>Duration</strong>: under 6 hours total', plain: 'Duration: under 6 hours total' };
  }
  const d = formatDuration(Math.round(t.durDiff));
  const plain = `Duration: ${d} shorter than recent average`;
  return { html: `<strong>Duration</strong>: ${d} shorter than recent average`, plain };
}

function durationDeviationBodyHtml(t) {
  return durationDeviationCopy(t).html;
}

// Check for deviations and return warning objects (severity drives CSS; category emoji only, no yield/stop)
function checkDeviations(day, recentAverages) {
  if (!recentAverages || recentAverages.insufficient) {
    return [{
      severity: 'insufficient',
      plainSummary: 'Learning your sleep habits (fewer than 7 nights logged)',
      bodyHtml: 'Learning your sleep habits<br><span class="deviation-flag-chip-note">(fewer than 7 nights logged)</span>'
    }];
  }

  const warnings = [];
  const t = analyzeTimingDeviations(day, recentAverages);

  if (t.asleepSeverity) {
    const detail = `${formatDuration(Math.round(t.asleepDiff))} later than recent average`;
    warnings.push({
      severity: t.asleepSeverity,
      emoji: '😴',
      plainSummary: `Sleep: ${detail}`,
      bodyHtml: `<strong>Sleep</strong>: ${detail}`
    });
  }

  if (t.durationSeverity) {
    const { html, plain } = durationDeviationCopy(t);
    warnings.push({
      severity: t.durationSeverity,
      emoji: '⌛',
      plainSummary: plain,
      bodyHtml: html
    });
  }

  if (t.wakeSeverity) {
    const later = t.normalizedWake > recentAverages.avgWakeTime;
    const detail = `${formatDuration(Math.round(t.wakeDiff))} ${later ? 'later' : 'earlier'} than recent average`;
    warnings.push({
      severity: t.wakeSeverity,
      emoji: '🌅',
      plainSummary: `Wake: ${detail}`,
      bodyHtml: `<strong>Wake</strong>: ${detail}`
    });
  }

  const fragLevel = normalizeFragmentationLevel(day);
  if (fragLevel) {
    const fragSeverity = fragLevel === 'mild' ? 'slight' : fragLevel === 'moderate' ? 'moderate' : 'severe';
    const label = fragSeverity === 'slight' ? 'Slight' : fragSeverity === 'moderate' ? 'Moderate' : 'Severe';
    warnings.push({
      severity: fragSeverity,
      emoji: '👁️',
      plainSummary: `${label} WASO`,
      bodyHtml: `<strong>${label}</strong> WASO`
    });
  }

  return warnings;
}

function escapeHtmlAttr(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;');
}

function escapeHtmlText(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function sleepDayUserLabelsMarkup(day) {
  const normalized =
    typeof normalizeSleepDayLabels === 'function'
      ? normalizeSleepDayLabels(day && day.labels)
      : Array.isArray(day && day.labels)
        ? day.labels
        : [];
  if (!normalized.length) return '';
  const defs = typeof SLEEP_DAY_LABEL_OPTIONS !== 'undefined' ? SLEEP_DAY_LABEL_OPTIONS : [];
  function titleFor(emoji) {
    for (let i = 0; i < defs.length; i++) {
      if (defs[i].emoji === emoji) return defs[i].title;
    }
    return '';
  }
  const chips = normalized
    .map(function (emoji) {
      const tit = titleFor(emoji);
      const aria = escapeHtmlAttr(tit || emoji);
      return `<span class="sleep-day-user-label" role="img" aria-label="${aria}" title="${aria}">${emoji}</span>`;
    })
    .join('');
  return `<div class="sleep-day-user-labels" aria-label="Night notes">${chips}</div>`;
}

function deviationWarningMarkup(w) {
  function slotify(buttonHtml) {
    return `<span class="deviation-flag-chip-slot">${buttonHtml}</span>`;
  }
  if (typeof w === 'string') {
    return slotify(
      `<button type="button" class="deviation-flag-chip deviation-flag-chip--insufficient" aria-expanded="false" aria-label="${escapeHtmlAttr(w)}"><span class="deviation-flag-chip-icon" aria-hidden="true">🌱</span><span class="deviation-flag-chip-text">${escapeHtmlText(w)}</span></button>`
    );
  }
  const label = w.plainSummary || '';
  const aria = escapeHtmlAttr(label);
  if (w.severity === 'insufficient') {
    return slotify(
      `<button type="button" class="deviation-flag-chip deviation-flag-chip--insufficient" aria-expanded="false" aria-label="${aria}"><span class="deviation-flag-chip-icon" aria-hidden="true">🌱</span><span class="deviation-flag-chip-text">${w.bodyHtml}</span></button>`
    );
  }
  const sevClass = `deviation-flag-chip--${w.severity}`;
  return slotify(
    `<button type="button" class="deviation-flag-chip ${sevClass}" aria-expanded="false" aria-label="${aria}"><span class="deviation-flag-chip-icon" aria-hidden="true">${w.emoji}</span><span class="deviation-flag-chip-text">${w.bodyHtml}</span></button>`
  );
}

// Flag emojis for calendar tooltip (timing uses blended % thresholds; 👁️ when WASO ≥ 1)
function getFlagTypes(day, recentAverages) {
  if (!recentAverages || recentAverages.insufficient) return [];

  const t = analyzeTimingDeviations(day, recentAverages);
  const flagTypes = [];
  if (t.asleepSeverity) flagTypes.push('😴');
  if (t.durationSeverity) flagTypes.push('⌛');
  if (t.wakeSeverity) flagTypes.push('🌅');
  if (normalizeFragmentationLevel(day)) flagTypes.push('👁️');
  return flagTypes;
}

// Helper function to wrap keywords in spans with color classes
// Can handle multiple keywords by passing an array
function highlightKeyword(label, keywords) {
  if (typeof keywords === 'string') {
    keywords = [keywords]; // Convert single keyword to array
  }
  
  // Find all keyword positions and sort by index
  const keywordPositions = [];
  keywords.forEach(keyword => {
    const keywordLower = keyword.toLowerCase();
    const labelLower = label.toLowerCase();
    let searchIndex = 0;
    while (true) {
      const keywordIndex = labelLower.indexOf(keywordLower, searchIndex);
      if (keywordIndex === -1) break;
      keywordPositions.push({ 
        keyword, 
        keywordLower, 
        keywordIndex, 
        length: keyword.length,
        endIndex: keywordIndex + keyword.length
      });
      searchIndex = keywordIndex + 1;
    }
  });
  
  // Sort by position and remove overlaps (keep first occurrence)
  keywordPositions.sort((a, b) => a.keywordIndex - b.keywordIndex);
  const nonOverlapping = [];
  for (const pos of keywordPositions) {
    if (nonOverlapping.length === 0 || nonOverlapping[nonOverlapping.length - 1].endIndex <= pos.keywordIndex) {
      nonOverlapping.push(pos);
    }
  }
  
  // Build result by replacing from right to left to preserve indices
  let result = label;
  for (let i = nonOverlapping.length - 1; i >= 0; i--) {
    const { keywordLower, keywordIndex, length } = nonOverlapping[i];
    const beforeKeyword = result.substring(0, keywordIndex);
    const keywordText = result.substring(keywordIndex, keywordIndex + length);
    const afterKeyword = result.substring(keywordIndex + length);
    result = `${beforeKeyword}<span class="keyword ${keywordLower}">${keywordText}</span>${afterKeyword}`;
  }
  
  return result;
}

/** Inline 🛌 +Xm after sleep time (bed→sleep latency; SKP bed-colored via CSS). */
function bedToSleepStatSuffixHtml(sleepLagMinutes) {
  const dur = formatDuration(Math.round(sleepLagMinutes));
  const title = `Time from bed to sleep: ${dur}`;
  return (
    ' <span class="stat-bed-to-sleep-emoji" role="img" aria-label="' +
    escapeHtmlAttr(title) +
    '" title="' +
    escapeHtmlAttr(title) +
    '">🛌</span> <span class="stat-bed-to-sleep-delay">+' +
    dur +
    '</span>'
  );
}

// Render a single day
// options: { showTicks, dateHref } - showTicks: bar shows time tick labels (dashboard);
// dateHref: the date label links there (dashboard → Timeline page)
function renderDay(day, days, dayIndex, options) {
  const showTicks = options && options.showTicks;
  const dateHref = options && options.dateHref;
  const sleepStart = timeToMinutes(day.sleepStart);
  const sleepEnd = timeToMinutes(day.sleepEnd);
  const sleepDuration = calculateTotalSleep(day);
  const longestUninterrupted = calculateLongestUninterrupted(day);
  const wakeClass = classifyWake(day);
  const wakeLag = wakeClass.wakeLagMin;
  
  const isHolidayDay = isHoliday(day.date, holidays);
  const isWeekendDay = isWeekend(day.date);
  const dayClasses = [];
  if (isHolidayDay) dayClasses.push('holiday');
  if (isWeekendDay) dayClasses.push('weekend');
  
  const dayOfWeek = getDateFromString(day.date).toLocaleDateString('en-US', { weekday: 'short' });
  
  // Check for deviations from recent averages
  const recentAverages = getDeviationBaseline(days, dayIndex);
  const deviations = checkDeviations(day, recentAverages);
  const deviationWarnings = deviations.length > 0
    ? `<div class="deviation-warnings deviation-warnings--chips">${deviations.map(deviationWarningMarkup).join('')}</div>`
    : '';
  const userLabelsBlock = sleepDayUserLabelsMarkup(day);
  const dayFlagsRow = `<div class="day-flags-row"><div class="day-flags-content">${deviationWarnings}${userLabelsBlock}</div></div>`;
  let wakeValueSuffix = '';
  if (wakeClass.firstAlarm === null) {
    wakeValueSuffix =
      ' <span class="stat-natural-wake-emoji" role="img" aria-label="Natural wake" title="Natural wake">🌄</span>';
  } else if (wakeLag !== null && wakeLag < 0) {
    const earlyBy = formatDuration(-wakeLag);
    const parenInner = `⏰-${earlyBy}`;
    const parenTitle = `Before alarm by ${earlyBy}`;
    wakeValueSuffix =
      ' <span class="stat-natural-wake-emoji" role="img" aria-label="Woke before alarm" title="Woke before alarm">🌄</span>' +
      ` <span class="stat-wake-before-alarm-paren" role="img" aria-label="${escapeHtmlAttr(parenTitle)}" title="${escapeHtmlAttr(parenTitle)}">(${parenInner})</span>`;
  } else if (wakeLag !== null && wakeLag >= 0) {
    const lagWarn =
      wakeLag > ALARM_TO_WAKE_WARNING_THRESHOLD ? ' stat-warning' : '';
    wakeValueSuffix =
      ' <span class="stat-wake-alarm-emoji" role="img" aria-label="Alarm wake" title="Alarm wake">⏰</span>' +
      `<span class="stat-wake-after-alarm-delay${lagWarn}">+${formatDuration(wakeLag)}</span>`;
  } else {
    wakeValueSuffix =
      ' <span class="stat-wake-alarm-emoji" role="img" aria-label="Alarm set" title="Alarm">⏰</span>';
  }

  const sleepValueSuffix = bedToSleepStatSuffixHtml(sleepLagMin(day));

  // Convert times to timeline positions
  const sleepStartPos = timeToTimelinePosition(sleepStart);
  const sleepEndPos = timeToTimelinePosition(sleepEnd);
  const bedMinutes = timeToMinutes(day.bed);
  const bedPos = bedMinutesForTimeline(bedMinutes);
  
  // Time tick labels: 21 (start), 0, 4, 8, 12, 16, 21 (end)
  const tickLabels = [21, 0, 4, 8, 12, 16, 21];
  const barClass = 'bar' + (showTicks ? ' show-ticks' : '');
  
  let html = `
    <div class="day ${dayClasses.join(' ')}">
      <div class="day-content">
        <div class="day-row day-row--data">
          <div class="day-date">${dateHref ? `<a class="day-date__link" href="${escapeHtmlAttr(dateHref)}">` : ''}${formatSleepDateMonthDay(day.date)} ${dayOfWeek}${isHolidayDay ? ' 🏝️' : ''}${dateHref ? '</a>' : ''}</div>
          ${dayFlagsRow}
          <div class="day-metrics">
            <div class="day-metrics-phases day-stats">
              <div class="stat-row"><span class="stat-label">${highlightKeyword('sleep:', 'sleep')}</span><span class="stat-value">${day.sleepStart}${sleepValueSuffix}</span></div>
              <div class="stat-row"><span class="stat-label">${highlightKeyword('wake:', 'wake')}</span><span class="stat-value">${day.sleepEnd}${wakeValueSuffix}</span></div>
            </div>
            <div class="day-metrics-calcs day-stats">
              <div class="stat-row"><span class="stat-label">${highlightKeyword('duration:', 'duration')}</span><span class="stat-value">${formatDuration(sleepDuration)}</span></div>
              <div class="stat-row"><span class="stat-label">uninterrupted:</span><span class="stat-value">${formatDuration(longestUninterrupted)}</span></div>
            </div>
          </div>
        </div>
        <div class="day-row day-row--viz">
          <div class="day-bar-container">
            <div class="${barClass}">
            <!-- Faded overlay for previous day section (21:00-00:00) -->
            <div class="previous-day-overlay"></div>
            <div class="span sleep" style="--start:${sleepStartPos}; --end:${sleepEndPos}" data-tooltip="duration: ${formatDuration(sleepDuration)}">${sleepFragmentationOverlayHtml(day)}</div>
            <!-- Time tick marks -->
            ${TIME_TICKS.map((minutes, i) => `<div class="time-tick" style="--m:${minutes}"><span class="tick-label">${tickLabels[i]}</span></div>`).join('')}
  `;
  
  if (day.nap && day.nap.start && day.nap.end) {
    const napStart = timeToTimelinePosition(timeToMinutes(day.nap.start));
    const napEnd = timeToTimelinePosition(timeToMinutes(day.nap.end));
    if (napEnd >= napStart) {
      html += `<div class="span nap" style="--start:${napStart}; --end:${napEnd}"></div>`;
    } else {
      // Nap crosses timeline boundary (e.g. 20:30 -> 21:30 on a 21:00-21:00 timeline).
      // Split into two spans so CSS width never goes negative.
      html += `<div class="span nap" style="--start:${napStart}; --end:1440"></div>`;
      html += `<div class="span nap" style="--start:0; --end:${napEnd}"></div>`;
    }
  }
  
  html += `<div class="event bed" style="--m:${bedPos}" data-tooltip="${day.bed} bed"></div>`;
  
  (day.alarm || []).forEach(time => {
    const minutes = timeToTimelinePosition(timeToMinutes(time));
    html += `<div class="event alarm" style="--m:${minutes}" data-tooltip="${time} alarm"></div>`;
  });
  
  day.bathroom.forEach(time => {
    const minutes = timeToTimelinePosition(timeToMinutes(time));
    html += `<div class="event bath" style="--m:${minutes}" data-tooltip="${time} bathroom"></div>`;
  });
  
  const upPos = timeToTimelinePosition(sleepEnd);
  html += `<div class="event up" style="--m:${upPos}" data-tooltip="${day.sleepEnd} get up"></div>`;
  
  html += `</div></div>
        </div>
      </div>
    </div>`;
  return html;
}

// Note: normalizeTimeForAveraging and denormalizeTimeForAveraging are in time-utils.js (global).

// Averages: averageSleepNights / computeRecentAverages live in sleep-utils.js (single source of truth).

// Render averages stats HTML (inner content only)
function renderAveragesStats(averages) {
  const sleepAvgSuffix = bedToSleepStatSuffixHtml(averages.avgSleepLag);
  return `
        <div class="stat-row"><span class="stat-label">${highlightKeyword('sleep:', 'sleep')}</span><span class="stat-value">${formatTime(averages.avgSleepStart)}${sleepAvgSuffix}</span></div>
    <div class="stat-row"><span class="stat-label">${highlightKeyword('duration:', 'duration')}</span><span class="stat-value">${formatDuration(averages.avgSleepDuration)}</span></div>
    <div class="stat-row"><span class="stat-label">uninterrupted:</span><span class="stat-value">${formatDuration(averages.avgLongestUninterrupted)}</span></div>
    ${averages.avgWakeLag !== null ? `<div class="stat-row"><span class="stat-label">${highlightKeyword('Wake lag (avg):', 'wake')}</span><span class="stat-value ${averages.avgWakeLag > ALARM_TO_WAKE_WARNING_THRESHOLD ? 'stat-warning' : ''}">${averages.avgWakeLag < 0 ? '−' + formatDuration(-averages.avgWakeLag) : formatDuration(averages.avgWakeLag)}</span></div>` : ''}
  `;
}

// Render averages column HTML
function renderAveragesColumn(averages, title) {
  return `
    <div class="averages-column">
      <div class="averages-title">${title}</div>
      <div class="averages">
        ${renderAveragesStats(averages)}
      </div>
    </div>
  `;
}

// Render week summary stats (for collapsed state)
function renderWeekSummary(days) {
  const averages = averageSleepNights(days);
  const avgSleepStart = averages.avgSleepStart;
  const avgSleepEnd = averages.avgSleepEnd;
  const avgSleepStartPos = timeToTimelinePosition(avgSleepStart);
  const avgSleepEndPos = timeToTimelinePosition(avgSleepEnd);
  const tickLabels = [21, 0, 4, 8, 12, 16, 21];
  
  return `
    <div class="week-summary">
      <div class="week-summary-spacer"></div>
      <div class="day-stats">
        ${renderAveragesStats(averages)}
      </div>
      <div class="week-summary-bar">
        <div class="bar">
          <div class="previous-day-overlay"></div>
          <div class="span sleep" style="--start:${avgSleepStartPos}; --end:${avgSleepEndPos}" data-tooltip="average sleep: ${formatTime(avgSleepStart)} - ${formatTime(avgSleepEnd)}"></div>
          ${TIME_TICKS.map((minutes, i) => `<div class="time-tick" style="--m:${minutes}"><span class="tick-label">${tickLabels[i]}</span></div>`).join('')}
        </div>
      </div>
    </div>
  `;
}

// Render a week container
function renderWeek(week, weekIndex, allDays) {
  const weekNumber = getWeekNumber(week.monday);
  const weekRange = formatWeekRange(week.monday);
  const weekId = `week-${weekIndex}`;
  const expandedByDefault = isCurrentOrPreviousWeek(week.monday);
  const collapsedClass = expandedByDefault ? '' : ' collapsed';
  const toggleIcon = expandedByDefault ? '▼' : '▶';
  
  const daysHtml = week.days.map(day => {
    // Find the index of this day in the full days array
    const dayIndex = allDays.findIndex(d => d.date === day.date);
    return renderDay(day, allDays, dayIndex);
  }).join('');
  
  return `
    <div class="week-container">
      <div class="week-header" data-week-id="${weekId}">
        <span class="week-header-text">
          Week ${weekNumber} (${weekRange})
          <span class="week-toggle-icon">${toggleIcon}</span>
        </span>
      </div>
      <div class="week-content${collapsedClass}" id="${weekId}">
        <div class="week-summary collapsed-only">${renderWeekSummary(week.days)}</div>
        <div class="week-days">${daysHtml}</div>
      </div>
    </div>
  `;
}

// Heatmap cell color = worst severity among 😴, ⌛, and 👁️ (WASO); 🌅 is tooltip-only.
function buildFlagCountMap(days) {
  const flagMap = new Map();
  days.forEach((day, index) => {
    const recentAverages = getDeviationBaseline(days, index);
    const insufficient = !recentAverages || recentAverages.insufficient;
    const forming = !insufficient && recentAverages.stage === 'forming';
    const types = getFlagTypes(day, recentAverages);
    const qualitySeverity = insufficient ? 'none' : computeWorstQualitySeverity(day, recentAverages);
    flagMap.set(day.date, { insufficient, forming, qualitySeverity, types });
  });
  return flagMap;
}

// Format a Date as month/day for display (e.g. 4/8).
function formatDateShort(date) {
  return `${date.getMonth() + 1}/${date.getDate()}`;
}

// Latest calendar date present in sleep data (local midnight).
function getLatestDataDate(days) {
  if (!days || days.length === 0) return null;
  let latest = null;
  for (let i = 0; i < days.length; i++) {
    const d = getDateFromString(days[i].date);
    if (Number.isNaN(d.getTime())) continue;
    if (!latest || d > latest) latest = d;
  }
  if (!latest) return null;
  latest.setHours(0, 0, 0, 0);
  return latest;
}

// Inner HTML for the sleep-bar fragmentation texture (empty if none).
function sleepFragmentationOverlayHtml(day) {
  const level = normalizeFragmentationLevel(day);
  if (!level) return '';
  return `<span class="sleep-fragmentation sleep-fragmentation--${level}" aria-hidden="true"></span>`;
}

// One calendar cell: future, no-data (after latest logged night), or flagged day.
function buildCalendarDayCell(date, today, cutoff, flagMap) {
  date.setHours(0, 0, 0, 0);
  const base = {
    date: date,
    dateStr: formatDateShort(date),
    day: date.getDate(),
    insufficient: false,
    qualitySeverity: 'none',
    flagTypes: []
  };
  if (date.getTime() === today.getTime()) base.isToday = true;
  if (date > today) return Object.assign(base, { isFuture: true });
  if (date > cutoff) return Object.assign(base, { isNoData: true });
  const flagData = flagMap.get(formatIsoDateFromLocalDate(date)) || { insufficient: false, qualitySeverity: 'none', types: [] };
  return Object.assign(base, {
    insufficient: flagData.insufficient,
    forming: Boolean(flagData.forming),
    qualitySeverity: flagData.qualitySeverity,
    flagTypes: flagData.types
  });
}

/** Dashboard rolling window: weeks before this week, this week, weeks after (max 2 fully blank future rows). */
const CALENDAR_ROLLING_WEEKS_BEFORE = 2;
const CALENDAR_ROLLING_WEEKS_AFTER = 2;

// Dashboard rolling calendar: 5 Sun–Sat rows with this week in the middle.
// Days outside the current month carry monthRel 'prev' / 'next'.
// Title and flag counts cover the current month only.
function generateRollingCalendarWindow(flagMap, latestDataDate) {
  const today = getAppDate();
  today.setHours(0, 0, 0, 0);
  const cutoff = latestDataDate && latestDataDate < today ? latestDataDate : today;
  const curYear = today.getFullYear();
  const curMonth = today.getMonth();
  const start = new Date(curYear, curMonth, today.getDate() - today.getDay() - 7 * CALENDAR_ROLLING_WEEKS_BEFORE);
  const totalWeeks = CALENDAR_ROLLING_WEEKS_BEFORE + 1 + CALENDAR_ROLLING_WEEKS_AFTER;

  const weeks = [];
  for (let w = 0; w < totalWeeks; w++) {
    const row = [];
    for (let d = 0; d < 7; d++) {
      const date = new Date(start.getFullYear(), start.getMonth(), start.getDate() + w * 7 + d);
      const cell = buildCalendarDayCell(date, today, cutoff, flagMap);
      const monthDelta = (date.getFullYear() - curYear) * 12 + (date.getMonth() - curMonth);
      cell.monthRel = monthDelta < 0 ? 'prev' : monthDelta > 0 ? 'next' : 'current';
      row.push(cell);
    }
    weeks.push(row);
  }

  const currentMonth = generateCalendarHeatmap(curYear, flagMap, latestDataDate)[curMonth];
  return { name: currentMonth.name, index: curMonth, weeks: weeks, flagCounts: currentMonth.flagCounts };
}

// Generate calendar heatmap data
// Returns array of months; each month has weeks (array of 7-cell rows, Sun-Sat aligned)
function generateCalendarHeatmap(year, flagMap, latestDataDate) {
  const today = getAppDate();
  today.setHours(0, 0, 0, 0);
  const cutoff = latestDataDate && latestDataDate < today ? latestDataDate : today;

  const monthLabels = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  const months = [];

  for (let monthIndex = 0; monthIndex < 12; monthIndex++) {
    const daysInMonth = new Date(year, monthIndex + 1, 0).getDate();
    const firstDay = new Date(year, monthIndex, 1);
    const startWeekday = firstDay.getDay(); // 0 = Sun, 6 = Sat

    // Build flat list of day entries (1..daysInMonth), then chunk into weeks (7 cells per row)
    const flatDays = [];
    for (let day = 1; day <= daysInMonth; day++) {
      flatDays.push(buildCalendarDayCell(new Date(year, monthIndex, day), today, cutoff, flagMap));
    }

    // Pad start so day 1 is in correct weekday column (Su=0, Sa=6)
    const leadingBlanks = startWeekday;
    const padded = [...Array(leadingBlanks).fill(null), ...flatDays];

    // Chunk into rows of 7 (Su-Sa)
    const weeks = [];
    for (let i = 0; i < padded.length; i += 7) {
      weeks.push(padded.slice(i, i + 7));
    }
    // Ensure last row has exactly 7 cells
    if (weeks.length > 0) {
      const last = weeks[weeks.length - 1];
      while (last.length < 7) last.push(null);
    }

    const flagCounts = { '😴': 0, '⌛': 0, '🌅': 0, '👁️': 0 };
    flatDays.forEach(day => {
      if (day && day.flagTypes) {
        day.flagTypes.forEach(flagType => {
          if (flagCounts.hasOwnProperty(flagType)) flagCounts[flagType]++;
        });
      }
    });

    months.push({
      name: monthLabels[monthIndex],
      index: monthIndex,
      weeks: weeks,
      flagCounts: flagCounts
    });
  }

  return months;
}

function getCalendarSquareColorClass(dayCell) {
  if (!dayCell) return 'empty';
  if (dayCell.isFuture) return 'calendar-square--future';
  if (dayCell.isNoData) return 'calendar-square--no-data';
  if (dayCell.insufficient) return 'flag-insufficient';
  const s = dayCell.qualitySeverity || 'none';
  if (s === 'none') return 'flag-none';
  if (s === 'slight') return 'flag-one';
  if (s === 'moderate') return 'flag-two';
  return 'flag-three-plus';
}

function calendarSquareTooltip(dayCell, options) {
  const learningCopy = Boolean(options && options.learningCopy);
  if (dayCell.isFuture) return '';
  if (dayCell.isNoData) return `${dayCell.dateStr}: no data recorded`;
  if (dayCell.insufficient) {
    return learningCopy
      ? `${dayCell.dateStr}: 🌱`
      : `${dayCell.dateStr}: not enough data`;
  }
  const formingNote = learningCopy && dayCell.forming ? ' 🌿' : '';
  if (dayCell.flagTypes && dayCell.flagTypes.length > 0) {
    return `${dayCell.dateStr}: ${dayCell.flagTypes.join(' ')}${formingNote}`;
  }
  return `${dayCell.dateStr}: normal${formingNote}`;
}

/** Aria hint per heatmap flag emoji (matches legend wording). */
const CALENDAR_FLAG_FILTER_ARIA = {
  '😴': 'sleep late vs average',
  '⌛': 'shorter duration vs average',
  '🌅': 'wake vs average',
  '👁️': 'WASO'
};

const calendarHeatmapActiveFlagByRoot = new WeakMap();

function syncCalendarHeatmapFlagFilters(root) {
  if (!root || typeof root.querySelectorAll !== 'function') return;
  const active = calendarHeatmapActiveFlagByRoot.get(root) || null;
  root.querySelectorAll('.calendar-square:not(.empty)').forEach((sq) => {
    const raw = sq.getAttribute('data-flag-types');
    if (raw == null) {
      sq.classList.remove('calendar-square--flag-filter-match');
      return;
    }
    let types = [];
    try {
      types = JSON.parse(raw);
    } catch (e) {
      types = [];
    }
    const match = active != null && Array.isArray(types) && types.indexOf(active) !== -1;
    sq.classList.toggle('calendar-square--flag-filter-match', Boolean(match));
  });
  root.querySelectorAll('.calendar-flag-slot--filter').forEach((b) => {
    const f = b.getAttribute('data-flag-filter');
    const pressed = active != null && f === active;
    b.setAttribute('aria-pressed', pressed ? 'true' : 'false');
    b.classList.toggle('calendar-flag-slot--filter-active', pressed);
  });
}

function onCalendarHeatmapFlagFilterClick(root, e) {
  const btn = e.target && e.target.closest && e.target.closest('.calendar-flag-slot--filter');
  if (!btn || !root.contains(btn)) return;
  const flag = btn.getAttribute('data-flag-filter');
  if (!flag) return;
  const current = calendarHeatmapActiveFlagByRoot.get(root) || null;
  const next = current === flag ? null : flag;
  calendarHeatmapActiveFlagByRoot.set(root, next);
  syncCalendarHeatmapFlagFilters(root);
}

function bindCalendarHeatmapFlagFilters(root, abortSignal) {
  if (!root || !abortSignal) return;
  const handler = (e) => {
    onCalendarHeatmapFlagFilterClick(root, e);
  };
  root.addEventListener('click', handler, { signal: abortSignal });
}

function clearCalendarHeatmapFlagFilterState(root) {
  if (root) calendarHeatmapActiveFlagByRoot.delete(root);
}

if (typeof window !== 'undefined') {
  window.__restoreBindCalendarHeatmapFlagFilters = bindCalendarHeatmapFlagFilters;
  window.__restoreSyncCalendarHeatmapFlagFilters = syncCalendarHeatmapFlagFilters;
  window.__restoreClearCalendarHeatmapFlagFilterState = clearCalendarHeatmapFlagFilterState;
}

// Render a single month block (for heatmap). large: true adds --large class for 2x size on dashboard.
/** @param {{ interactiveFlagFilters?: boolean, showLearningEmoji?: boolean }} [options] */
function renderMonthBlock(month, large, options) {
  const interactive = Boolean(options && options.interactiveFlagFilters);
  const showLearningEmoji = Boolean(options && options.showLearningEmoji);
  const flagSlots = [
    { emoji: '😴', count: month.flagCounts['😴'] },
    { emoji: '⌛', count: month.flagCounts['⌛'] },
    { emoji: '🌅', count: month.flagCounts['🌅'] },
    { emoji: '👁️', count: month.flagCounts['👁️'] }
  ];
  const flagHtml = interactive
    ? flagSlots
        .map((f) => {
          const hint = CALENDAR_FLAG_FILTER_ARIA[f.emoji] || 'this flag';
          const aria = escapeHtmlAttr(`Highlight days: ${hint}. ${f.count} in this month.`);
          const emojiAttr = escapeHtmlAttr(f.emoji);
          return `<button type="button" class="calendar-flag-slot calendar-flag-slot--filter" data-flag-filter="${emojiAttr}" aria-pressed="false" aria-label="${aria}"><span class="calendar-flag-emoji" aria-hidden="true">${f.emoji}</span><span class="calendar-flag-num">${f.count}</span></button>`;
        })
        .join('')
    : flagSlots
        .map((f) => `<span class="calendar-flag-slot"><span class="calendar-flag-emoji">${f.emoji}</span><span class="calendar-flag-num">${f.count}</span></span>`)
        .join('');
  const weekdayLabels = ['Su', 'M', 'T', 'W', 'R', 'F', 'Sa'].map(w => `<div class="calendar-weekday-label">${w}</div>`).join('');
  const blockClass = 'calendar-month-block' + (large ? ' calendar-month-block--large' : '');
  const monthHref = options && options.monthHref;
  const monthTitleHtml = monthHref
    ? `<div class="calendar-month-name"><a class="calendar-month-name__link" href="${escapeHtmlAttr(monthHref)}"><span class="calendar-month-name__emoji" aria-hidden="true">📅</span> ${month.name}</a></div>`
    : `<div class="calendar-month-name">${month.name}</div>`;
  return `
    <div class="${blockClass}">
      <div class="calendar-month-header">
        ${monthTitleHtml}
        <div class="calendar-month-flag-counter">${flagHtml}</div>
      </div>
      <div class="calendar-weekday-cells calendar-weekday-cells--in-block">${weekdayLabels}</div>
      ${month.weeks.map(weekRow => `
        <div class="calendar-month-row">
          <div class="calendar-days-row">
            ${weekRow.map((day) => {
              if (day === null) {
                return `<div class="calendar-square empty"></div>`;
              }
              const colorClass = getCalendarSquareColorClass(day);
              const tooltip = calendarSquareTooltip(day, { learningCopy: showLearningEmoji });
              // Padding days from other months stay out of the flag filter (counts are current month only).
              const outsideMonth = day.monthRel === 'prev' || day.monthRel === 'next';
              const typesAttr = interactive
                ? ` data-flag-types="${escapeHtmlAttr(JSON.stringify(day.isFuture || day.isNoData || outsideMonth ? [] : (day.flagTypes || [])))}"`
                : '';
              const tipAttr = tooltip ? ` data-tooltip="${escapeHtmlAttr(tooltip)}" title="${escapeHtmlAttr(tooltip)}"` : '';
              const learningClass = showLearningEmoji && day.insufficient ? ' calendar-square--learning' : '';
              const formingMark = showLearningEmoji && day.forming
                ? '<span class="calendar-square-forming-emoji" aria-hidden="true">🌿</span><span class="visually-hidden">Taking shape</span>'
                : '';
              const dayInner = showLearningEmoji && day.insufficient
                ? '<span class="calendar-square-learning-emoji" aria-hidden="true">🌱</span><span class="visually-hidden">Learning</span>'
                : `<span class="calendar-square-day">${day.day}</span>${formingMark}`;
              const inner = `<div class="calendar-square ${colorClass}${learningClass}"${typesAttr}${tipAttr}>${dayInner}</div>`;
              const slotClass =
                (outsideMonth ? ` calendar-day-slot--${day.monthRel}-month` : '') +
                (day.isToday ? ' calendar-day-slot--today' : '');
              const todayAttr = day.isToday ? ' aria-current="date"' : '';
              return `<div class="calendar-day-slot${slotClass}"${todayAttr}>${inner}</div>`;
            }).join('')}
          </div>
        </div>
      `).join('')}
    </div>
  `;
}

/** @param {{ qualityPage?: boolean }} [options] */
function renderCalendarHeatmapHeader(options) {
  const qualityPage = Boolean(options && options.qualityPage);
  const swatchLegend = qualityPage
    ? `
      <ul class="calendar-heatmap-swatch-legend" aria-label="Daily flag severity">
        <li><span class="quality-swatch quality-swatch--rested" aria-hidden="true"></span> <span><strong>Rested</strong> — on your recent pattern; no flag.</span></li>
        <li><span class="quality-swatch quality-swatch--slight" aria-hidden="true"></span> <span><strong>Slightly</strong> off pattern.</span></li>
        <li><span class="quality-swatch quality-swatch--moderate" aria-hidden="true"></span> <span><strong>Moderately</strong> off pattern.</span></li>
        <li><span class="quality-swatch quality-swatch--severe" aria-hidden="true"></span> <span><strong>Severely</strong> off pattern.</span></li>
      </ul>`
    : '';
  const aboutLink = qualityPage
    ? `<p class="calendar-heatmap-about"><a class="content-link" href="${restoreMpaHref('about.dailyFlags')}">About daily flags</a></p>`
    : '';
  const needDataLegend = qualityPage
    ? ''
    : '<span class="legend-label">need data</span><div class="legend-colors"><div class="legend-square flag-insufficient" title="Fewer than 7 nights logged"></div></div>';
  const needDataDivider = qualityPage ? '' : '<span class="legend-divider">·</span>';
  return `
    <div class="calendar-heatmap-header${qualityPage ? ' calendar-heatmap-header--quality-page' : ''}">
      <div class="calendar-heatmap-header-titles">
        <h3 class="calendar-heatmap-title">Sleep Quality history</h3>
        ${aboutLink}
      </div>
      <div class="calendar-heatmap-legend calendar-heatmap-legend--compact">
        <div class="legend-colors-row">
          ${needDataLegend}
          ${needDataDivider}
          <span class="legend-label">consistent</span>
          <div class="legend-colors">
            <div class="legend-square flag-none"></div>
          </div>
          <span class="legend-label">→</span>
          <div class="legend-colors">
            <div class="legend-square flag-one" title="Slightly"></div>
            <div class="legend-square flag-two" title="Moderately"></div>
            <div class="legend-square flag-three-plus" title="Severe"></div>
          </div>
          <span class="legend-label">off pattern</span>
        </div>
        <span class="legend-divider">·</span>
        <div class="legend-meaning legend-meaning--inline">
          <span class="legend-meaning-item"><span class="legend-learning-emoji" aria-hidden="true">🌱</span> learning</span>
          <span class="legend-meaning-item"><span class="legend-learning-emoji" aria-hidden="true">🌿</span> taking shape</span>
          <span class="legend-meaning-item">😴 sleep late vs avg</span>
          <span class="legend-meaning-item">⌛ shorter duration vs avg</span>
          <span class="legend-meaning-item">🌅 wake vs avg</span>
          <span class="legend-meaning-item">👁️ WASO</span>
        </div>
        <span class="legend-explanation legend-explanation--inline">(cell color from worst of 😴 ⌛ 👁️; 🌅 icon only)</span>
      </div>
      ${swatchLegend}
    </div>
  `;
}

// Dashboard inline: rolling 5-week calendar (no heading or legend); the month name links to the Quality page.
// Title and flag counts are the current month; padding days from adjacent months are faded.
function renderCalendarCurrentMonthOnlyBlock(flagMap, latestDataDate) {
  const windowMonth = generateRollingCalendarWindow(flagMap, latestDataDate);
  const currentMonthBlock = renderMonthBlock(windowMonth, true, {
    interactiveFlagFilters: true,
    monthHref: restoreMpaHref('tab.quality')
  });
  return `
    <div class="calendar-heatmap calendar-heatmap--inline calendar-heatmap--dashboard-month">
      <div class="calendar-current-month-row">${currentMonthBlock}</div>
    </div>
  `;
}

// Quality history page: all months in grid (no separate current-month row)
function renderCalendarHeatmapFullHistory(year, flagMap, latestDataDate) {
  const months = generateCalendarHeatmap(year, flagMap, latestDataDate);

  return `
    <div class="calendar-heatmap-container calendar-heatmap-container--quality-page">
      ${renderCalendarHeatmapHeader({ qualityPage: true })}
      <div class="calendar-heatmap">
        <div class="calendar-month-grid">
          ${months.map((month) => renderMonthBlock(month, false, { interactiveFlagFilters: true, showLearningEmoji: true })).join('')}
        </div>
      </div>
    </div>
  `;
}

/** One or more calendar years (newest first); each year gets its own month grid when multiple. */
function renderCalendarHeatmapFullHistoryMulti(years, flagMap, latestDataDate) {
  const yList =
    years && years.length ? years.slice() : [getAppDate().getFullYear()];
  const sections = yList
    .map(function (year) {
      const months = generateCalendarHeatmap(year, flagMap, latestDataDate);
      const yearHeading =
        yList.length > 1 ? `<h3 class="calendar-heatmap-year-heading">${year}</h3>` : '';
      const gridInner = months.map((m) => renderMonthBlock(m, false, { interactiveFlagFilters: true, showLearningEmoji: true })).join('');
      return `<div class="calendar-heatmap-year-block">${yearHeading}<div class="calendar-month-grid">${gridInner}</div></div>`;
    })
    .join('');
  return `
    <div class="calendar-heatmap-container calendar-heatmap-container--quality-page">
      ${renderCalendarHeatmapHeader({ qualityPage: true })}
      <div class="calendar-heatmap calendar-heatmap--multi-year">
        ${sections}
      </div>
    </div>
  `;
}

const TONIGHT_ADJUST_SCOPE_PAD_MINUTES = 180;
const TONIGHT_ADJUST_MIN_GAP_MINUTES = 1;
/** Painted width of Tonight emoji knobs (px); must match CSS range thumb width for fill inset math. */
const TONIGHT_KNOB_OUTER_PX = 40;

function normalizeClockMinutesNearReference(clockMinutes, referenceMinutes) {
  let value = modMinutes1440(clockMinutes);
  while (value - referenceMinutes > 720) value -= 1440;
  while (referenceMinutes - value > 720) value += 1440;
  return value;
}

function getTonightProjectionBaseState(recentAverages) {
  if (!recentAverages) {
    return getTonightProjectionBaseState(QUICK_ADD_FALLBACK_AVERAGES);
  }
  const sampleSize =
    recentAverages && typeof recentAverages.sampleSize === 'number' ? recentAverages.sampleSize : 0;
  // Learning stage (docs/recent-average.md): Natural shows from the first night; guidance waits for 🌿.
  const recentStage = getRecentAverageStage(sampleSize);
  const guidanceHeld = isTonightGuidanceHeld(sampleSize);
  const avgSleep = recentAverages.avgSleepStart;
  const avgWake = recentAverages.avgSleepEnd;
  // Natural (recent-average) times on the extended axis; always defined (fallback averages when no history).
  const naturalSleepNorm = normalizeTimeForAveraging(avgSleep);
  const naturalWakeNorm = normalizeWakeTimeForAveraging(avgSleep, avgWake);

  let committedSleep = avgSleep;
  let committedWake = avgWake;
  const savedTw = typeof getTonightTargetWindow === 'function' ? getTonightTargetWindow() : null;
  /** @type {'none'|'target'|'guided'} */
  let tonightGuidanceMode = 'none';
  let savedTargetSleep = null;
  let savedTargetWake = null;
  let savedTargetSleepNorm = null;
  let savedTargetWakeNorm = null;
  if (savedTw) {
    if (savedTw.sleep != null && typeof isValidClockMinute === 'function' && isValidClockMinute(savedTw.sleep)) {
      savedTargetSleep = modMinutes1440(savedTw.sleep);
    }
    if (savedTw.wake != null && typeof isValidClockMinute === 'function' && isValidClockMinute(savedTw.wake)) {
      savedTargetWake = modMinutes1440(savedTw.wake);
    }
    const resolved =
      typeof resolveTonightScheduledWindow === 'function'
        ? resolveTonightScheduledWindow(avgSleep, avgWake, savedTw, { holdGuidance: guidanceHeld })
        : {
            sleep: savedTargetSleep != null ? savedTargetSleep : avgSleep,
            wake: savedTargetWake != null ? savedTargetWake : avgWake,
            mode: 'target'
          };
    committedSleep = resolved.sleep;
    committedWake = resolved.wake;
    if (resolved.mode === 'guided') tonightGuidanceMode = 'guided';
    else if (resolved.mode === 'target') tonightGuidanceMode = 'target';
    else tonightGuidanceMode = 'none';
  }
  const committedSleepNorm = normalizeTimeForAveraging(committedSleep);
  const committedWakeNorm = normalizeWakeTimeForAveraging(committedSleep, committedWake);

  let scopeStartNorm = Math.min(naturalSleepNorm, committedSleepNorm) - TONIGHT_ADJUST_SCOPE_PAD_MINUTES;
  let scopeEndNorm = Math.max(naturalWakeNorm, committedWakeNorm) + TONIGHT_ADJUST_SCOPE_PAD_MINUTES;
  if (savedTw) {
    if (savedTargetSleep != null) {
      savedTargetSleepNorm = normalizeTimeForAveraging(savedTargetSleep);
      scopeStartNorm = Math.min(scopeStartNorm, savedTargetSleepNorm - TONIGHT_ADJUST_SCOPE_PAD_MINUTES);
    }
    if (savedTargetWake != null) {
      savedTargetWakeNorm = normalizeWakeTimeForAveraging(committedSleep, savedTargetWake);
      scopeEndNorm = Math.max(scopeEndNorm, savedTargetWakeNorm + TONIGHT_ADJUST_SCOPE_PAD_MINUTES);
    }
  }

  const adj = typeof getTonightProjectionAdjustment === 'function' ? getTonightProjectionAdjustment() : null;
  if (adj) {
    let sn = normalizeClockMinutesNearReference(adj.sleep, committedSleepNorm);
    let wn = normalizeClockMinutesNearReference(adj.wake, committedWakeNorm);
    if (wn <= sn) wn += 1440;
    scopeStartNorm = Math.min(scopeStartNorm, sn - TONIGHT_ADJUST_SCOPE_PAD_MINUTES);
    scopeEndNorm = Math.max(scopeEndNorm, wn + TONIGHT_ADJUST_SCOPE_PAD_MINUTES);
  }

  const paceId =
    typeof getTonightGuidancePaceId === 'function' ? getTonightGuidancePaceId() : 'gentle';
  const guidanceSleepEnabled =
    typeof getTonightGuidanceSleepEnabled === 'function' ? getTonightGuidanceSleepEnabled() : false;
  const guidanceWakeEnabled =
    typeof getTonightGuidanceWakeEnabled === 'function' ? getTonightGuidanceWakeEnabled() : false;
  const naturalSleepMinutes = sampleSize > 0 ? avgSleep : null;
  const naturalWakeMinutes = sampleSize > 0 ? avgWake : null;

  return {
    sampleSize,
    recentStage,
    guidanceHeld,
    naturalSleepMinutes,
    naturalWakeMinutes,
    paceId,
    /** Saved guidance preferences (Settings toggles). */
    guidanceSleepEnabled,
    guidanceWakeEnabled,
    /** Guidance actually applied tonight: preference and not held by the learning stage. */
    guidanceSleepActive: guidanceSleepEnabled && !guidanceHeld,
    guidanceWakeActive: guidanceWakeEnabled && !guidanceHeld,
    avgSleepStart: avgSleep,
    avgSleepEnd: avgWake,
    sleepTarget: committedSleep,
    wakeTarget: committedWake,
    committedSleep,
    committedWake,
    committedSleepNorm,
    committedWakeNorm,
    hasSavedTonightTarget: Boolean(savedTw),
    naturalSleepNorm,
    naturalWakeNorm,
    scopeStartNorm,
    scopeEndNorm,
    tonightGuidanceMode,
    savedTargetSleep,
    savedTargetWake,
    savedTargetSleepNorm,
    savedTargetWakeNorm
  };
}

const TONIGHT_MATRIX_EM = '\u2014';

function tonightMatrixFormatCell(minutes) {
  if (minutes == null || !Number.isFinite(Number(minutes))) return TONIGHT_MATRIX_EM;
  return formatTime(modMinutes1440(Number(minutes)));
}

function tonightInterpolateTemplate(str, vars) {
  return String(str).replace(/\{(\w+)\}/g, function (_, k) {
    return Object.prototype.hasOwnProperty.call(vars, k) && vars[k] != null ? String(vars[k]) : '';
  });
}

function clampTonightProjectionNorms(base, sleepNorm, wakeNorm) {
  const min = base.scopeStartNorm;
  const max = base.scopeEndNorm;
  let clampedSleep = Math.min(max - TONIGHT_ADJUST_MIN_GAP_MINUTES, Math.max(min, sleepNorm));
  let clampedWake = Math.max(min + TONIGHT_ADJUST_MIN_GAP_MINUTES, Math.min(max, wakeNorm));
  if (clampedSleep >= clampedWake) {
    if (sleepNorm <= wakeNorm) {
      clampedSleep = clampedWake - TONIGHT_ADJUST_MIN_GAP_MINUTES;
    } else {
      clampedWake = clampedSleep + TONIGHT_ADJUST_MIN_GAP_MINUTES;
    }
  }
  clampedSleep = Math.min(max - TONIGHT_ADJUST_MIN_GAP_MINUTES, Math.max(min, clampedSleep));
  clampedWake = Math.max(min + TONIGHT_ADJUST_MIN_GAP_MINUTES, Math.min(max, clampedWake));
  return { sleepNorm: clampedSleep, wakeNorm: clampedWake };
}

/** Next local instant at `wakeM` clock time strictly after `now` (today or tomorrow). */
function getNextWakeInstantAfterNow(now, wakeM) {
  const w = modMinutes1440(wakeM);
  const hh = Math.floor(w / 60);
  const mm = w % 60;
  const y = now.getFullYear();
  const mo = now.getMonth();
  const d = now.getDate();
  let cand = new Date(y, mo, d, hh, mm, 0, 0);
  if (cand.getTime() <= now.getTime()) {
    cand = new Date(y, mo, d + 1, hh, mm, 0, 0);
  }
  return cand;
}

/**
 * Start of the sleep episode that ends on `nextWake` morning, using committed sleep/wake clock geometry
 * (same rules as `durationMinutes`).
 */
function inferSleepStartInstantForScheduledWake(nextWake, sleepM, wakeM) {
  const s = modMinutes1440(sleepM);
  const w = modMinutes1440(wakeM);
  const y = nextWake.getFullYear();
  const mo = nextWake.getMonth();
  const day = nextWake.getDate();
  if (w > s) {
    return new Date(y, mo, day, Math.floor(s / 60), s % 60, 0, 0);
  }
  return new Date(y, mo, day - 1, Math.floor(s / 60), s % 60, 0, 0);
}

/**
 * When wall-clock is past the active (committed) sleep start but before the slider wake time,
 * show remaining time until that wake. Uses committed schedule for “past bedtime”; slider wake for countdown.
 * Hides when fell-asleep / sleep intent is logged for the current wake-day row (same rules as nav).
 * @returns {{ show: boolean, minutes: number }}
 */
function getTonightDashboardLiveSleepRemaining(now, stateWakeClock, committedSleep, committedWake, liveDays) {
  const days = Array.isArray(liveDays) ? liveDays : [];
  if (
    days.length &&
    typeof getCurrentNightKey === 'function' &&
    typeof isNightSleepOrIntentLoggedNav === 'function'
  ) {
    const nightKey = getCurrentNightKey(now, days);
    const averagesFallback =
      typeof QUICK_ADD_FALLBACK_AVERAGES !== 'undefined' ? QUICK_ADD_FALLBACK_AVERAGES : null;
    if (nightKey && isNightSleepOrIntentLoggedNav(nightKey, days, now, averagesFallback)) {
      return { show: false, minutes: 0 };
    }
  }

  const ws = modMinutes1440(stateWakeClock);
  const cs = modMinutes1440(committedSleep);
  const cw = modMinutes1440(committedWake);
  if (cs === cw) return { show: false, minutes: 0 };
  const plannedSpan = durationMinutes(cs, cw);
  if (plannedSpan <= 0) return { show: false, minutes: 0 };

  const nextWake = getNextWakeInstantAfterNow(now, ws);
  const committedStart = inferSleepStartInstantForScheduledWake(nextWake, cs, cw);
  const t = now.getTime();
  if (t <= committedStart.getTime() || t >= nextWake.getTime()) {
    return { show: false, minutes: 0 };
  }
  const minutes = Math.max(0, Math.round((nextWake.getTime() - t) / 60000));
  return { show: true, minutes };
}

/** Default “recent average” when there is no history (minutes from midnight). */
const QUICK_ADD_FALLBACK_AVERAGES = {
  sampleSize: 0,
  avgSleepStart: 22 * 60 + 30,
  avgSleepEnd: 7 * 60,
  avgSleepDuration: Math.round(8.5 * 60),
  avgLongestUninterrupted: Math.round(7.5 * 60),
  avgWakeLag: null
};

/**
 * Log page night form: wake date, bed / fell-asleep / wake, and additional fields.
 * Times start blank; entry-modal.js loads the selected night's saved values into the form.
 */
function renderLogNightForm() {

  const mainTimeSpin = (suffix) =>
    `<div class="quick-add-time-spin">
                          <button type="button" class="quick-add-time-spin-btn quick-add-time-spin-btn--up" aria-label="${suffix} one minute later">▲</button>
                          <button type="button" class="quick-add-time-spin-btn quick-add-time-spin-btn--down" aria-label="${suffix} one minute earlier">▼</button>
                        </div>`;

  const bathAlarmActions = `<div class="quick-add-time-inline-actions">
                      <button type="button" class="quick-add-time-add-btn" id="quick-add-bathroom-add" data-i18n-aria-label="log.addTimeAria" aria-label="Add time">+</button>
                    </div>`;

  const alarmActions = `<div class="quick-add-time-inline-actions">
                      <button type="button" class="quick-add-time-add-btn" id="quick-add-alarm-add" data-i18n-aria-label="log.addTimeAria" aria-label="Add time">+</button>
                    </div>`;

  const labelsRow = `<div class="quick-add-adv-row quick-add-labels-row quick-add-log-pair">
                    <span class="quick-add-label quick-add-label--emoji-line" id="quick-add-labels-legend"><span class="quick-add-log-emoji" aria-hidden="true">🏷️</span><span class="quick-add-label-text" data-i18n="log.nightLabels">Night notes</span></span>
                    <div class="quick-add-label-chips-wrap">
                      <div class="quick-add-label-chips" id="quick-add-label-chips" role="group" aria-labelledby="quick-add-labels-legend" data-i18n-aria-label="log.nightLabelsAria" aria-label="Optional emoji labels for this night"></div>
                    </div>
                  </div>`;

  const advancedBlocks = `
                <div class="quick-add-advanced-blocks">
                  <div class="quick-add-adv-row quick-add-log-pair">
                    <button type="button" class="quick-add-label quick-add-label--emoji-line quick-add-label--bathroom quick-add-label-hit" id="quick-add-bathroom-legend" data-i18n-aria-label="log.bathroomLabelNowAria" aria-label="Add bathroom time now"><span class="quick-add-log-emoji" aria-hidden="true">🧻</span><span class="quick-add-label-text" data-i18n="log.bathroom">Bathroom</span></button>
                    <div class="quick-add-log-pair__right quick-add-log-pair__right--with-add quick-add-log-pair__right--inline-actions">
                      <div class="quick-add-time-list" id="quick-add-bathroom-list" aria-labelledby="quick-add-bathroom-legend"></div>
                      ${bathAlarmActions}
                    </div>
                  </div>
                  <div class="quick-add-adv-row quick-add-log-pair">
                    <button type="button" class="quick-add-label quick-add-label--emoji-line quick-add-label--alarm quick-add-label-hit" id="quick-add-alarm-legend" data-i18n-aria-label="log.alarmLabelNowAria" aria-label="Add alarm time now"><span class="quick-add-log-emoji" aria-hidden="true">🕐</span><span class="quick-add-label-text" data-i18n="log.alarms">Alarm(s)</span></button>
                    <div class="quick-add-log-pair__right quick-add-log-pair__right--with-add quick-add-log-pair__right--inline-actions">
                      <div class="quick-add-time-list" id="quick-add-alarm-list" aria-labelledby="quick-add-alarm-legend"></div>
                      ${alarmActions}
                    </div>
                  </div>
                  <div class="quick-add-adv-row quick-add-log-pair">
                    <button type="button" class="quick-add-label quick-add-label--emoji-line quick-add-label--nap quick-add-label-hit" id="quick-add-nap-start-legend" data-i18n-aria-label="log.napStartNowAria" aria-label="Set nap start to current time"><span class="quick-add-log-emoji" aria-hidden="true">😴</span><span class="quick-add-label-text" data-i18n="log.napStartLine">Nap start</span></button>
                    <div class="quick-add-time-row quick-add-time-row--nap">
                      <input class="quick-add-input quick-add-time-native" id="quick-add-nap-start" type="time" step="60" value="" aria-labelledby="quick-add-nap-start-legend" data-i18n-aria-label="log.napStartAria" aria-label="Nap start">
                      <div class="quick-add-time-spin">
                        <button type="button" class="quick-add-time-spin-btn quick-add-time-spin-btn--up" data-i18n-aria-label="log.napStartLaterAria" aria-label="Nap start one minute later">▲</button>
                        <button type="button" class="quick-add-time-spin-btn quick-add-time-spin-btn--down" data-i18n-aria-label="log.napStartEarlierAria" aria-label="Nap start one minute earlier">▼</button>
                      </div>
                    </div>
                  </div>
                  <div class="quick-add-adv-row quick-add-log-pair">
                    <button type="button" class="quick-add-label quick-add-label--emoji-line quick-add-label--nap quick-add-label--nap-end quick-add-label-hit" id="quick-add-nap-end-legend" data-i18n-aria-label="log.napEndNowAria" aria-label="Set nap end to current time"><span class="quick-add-log-emoji" aria-hidden="true">🥱</span><span class="quick-add-label-text" data-i18n="log.napEndLine">Nap end</span></button>
                    <div class="quick-add-time-row quick-add-time-row--nap">
                      <input class="quick-add-input quick-add-time-native" id="quick-add-nap-end" type="time" step="60" value="" aria-labelledby="quick-add-nap-end-legend" data-i18n-aria-label="log.napEndAria" aria-label="Nap end">
                      <div class="quick-add-time-spin">
                        <button type="button" class="quick-add-time-spin-btn quick-add-time-spin-btn--up" data-i18n-aria-label="log.napEndLaterAria" aria-label="Nap end one minute later">▲</button>
                        <button type="button" class="quick-add-time-spin-btn quick-add-time-spin-btn--down" data-i18n-aria-label="log.napEndEarlierAria" aria-label="Nap end one minute earlier">▼</button>
                      </div>
                    </div>
                  </div>
                  <div class="quick-add-adv-row quick-add-adv-row--waso quick-add-log-pair">
                    <span class="quick-add-label quick-add-label--emoji-line quick-add-label--waso" id="quick-add-waso-legend"><span class="quick-add-log-emoji" aria-hidden="true">👁️</span><span class="quick-add-label-text" data-i18n="log.wasoCount">WASO count</span></span>
                    <div class="quick-add-time-row quick-add-time-row--nap quick-add-waso-row" aria-labelledby="quick-add-waso-legend">
                      <input class="quick-add-input quick-add-waso-value" id="quick-add-waso" type="number" min="0" step="1" value="0" inputmode="numeric" aria-labelledby="quick-add-waso-legend">
                      <div class="quick-add-time-spin quick-add-waso-spin">
                        <button type="button" class="quick-add-time-spin-btn quick-add-time-spin-btn--up" data-i18n-aria-label="log.wasoUpAria" aria-label="Increase WASO count">▲</button>
                        <button type="button" class="quick-add-time-spin-btn quick-add-time-spin-btn--down" data-i18n-aria-label="log.wasoDownAria" aria-label="Decrease WASO count">▼</button>
                      </div>
                    </div>
                  </div>
                </div>`;
  const advancedSection =
    `<div class="quick-add-advanced quick-add-advanced--page" data-i18n-aria-label="log.advancedAria" aria-label="Additional fields">
                ${advancedBlocks}
              </div>`;

  const undoConfirmDialog = `<dialog class="dashboard-tonight-clear-target-dialog" id="quick-add-undo-confirm-dialog" aria-labelledby="quick-add-undo-confirm-title">
      <div class="dashboard-tonight-clear-target-dialog-inner">
        <p class="dashboard-tonight-clear-target-dialog-message" id="quick-add-undo-confirm-title" data-i18n="log.undoConfirmTitle">Discard your unsaved changes?</p>
        <div class="dashboard-tonight-clear-target-dialog-actions">
          <button type="button" class="about-theme-option dashboard-tonight-confirm-dialog-btn-primary" id="quick-add-undo-confirm-yes" data-i18n="log.undoConfirmYes">Discard</button>
          <button type="button" class="about-theme-option" id="quick-add-undo-confirm-no" data-i18n="log.undoConfirmNo">Keep editing</button>
        </div>
      </div>
    </dialog>`;

  const pageTopToolbar = `<div class="quick-add-page-toolbar">
              <div class="quick-add-page-toolbar__bar" id="quick-add-toolbar-bar" data-i18n-aria-label="log.commitBarAria" aria-label="Save, undo, or review changes">
                <div class="quick-add-toolbar-changes-head" data-i18n-aria-label="log.changesPanelAria" aria-label="Unsaved edits">
                  <p class="quick-add-changes-caption" data-i18n="log.changesCaption">Changes</p>
                  <p class="quick-add-save-dirty-hint" id="quick-add-save-dirty-hint" aria-live="polite" data-i18n-aria-label="log.dirtyHintAria" aria-label="Which parts of the form have unsaved edits"></p>
                </div>
                <div class="quick-add-page-toolbar__commit">
                  <button type="button" class="quick-add-toolbar-btn quick-add-toolbar-btn--undo" id="quick-add-cancel" data-i18n="log.undoCancel" data-i18n-title="log.cancelHint" title="Restore the default night and clear your edits.">Undo / Cancel</button>
                  <button type="submit" class="quick-add-toolbar-btn quick-add-toolbar-btn--save" id="quick-add-save" data-i18n="log.save">Save</button>
                </div>
              </div>
            </div>`;
  const dateFieldRow = `<div class="quick-add-date-row quick-add-date-row--page" role="group" data-i18n-aria-label="log.dateRowAria" aria-label="Wake date">
                <span class="quick-add-date-context" id="quick-add-date-context">Waking on</span>
                <div class="quick-add-date-controls">
                  <button type="button" class="quick-add-date-step quick-add-date-step--prev" id="quick-add-date-prev" data-i18n-aria-label="log.datePrevAria" aria-label="Previous day">◀</button>
                  <input class="quick-add-input quick-add-input--date" id="quick-add-date" type="date" data-i18n-aria-label="log.dateInputAria" aria-label="Wake date">
                  <button type="button" class="quick-add-date-step quick-add-date-step--next" id="quick-add-date-next" data-i18n-aria-label="log.dateNextAria" aria-label="Next day">▶</button>
                </div>
              </div>`;

  const formHtml = `
            <form id="quick-add-form" class="quick-add-form">
              ${pageTopToolbar}
              ${dateFieldRow}
              ${labelsRow}
              <div class="quick-add-main-times" role="group" data-i18n-aria-label="log.mainTimesAria" aria-label="Bed, sleep, and wake">
                <div class="quick-add-adv-row quick-add-log-pair">
                  <button type="button" class="quick-add-label quick-add-label--emoji-line quick-add-label--bed quick-add-label-hit" id="quick-add-bed-legend" data-i18n-aria-label="log.bedNowAria" aria-label="Set bed time to current time"><span class="quick-add-log-emoji" aria-hidden="true">🛏️</span><span class="quick-add-label-text" data-i18n="log.bed">Bed</span></button>
                  <div class="quick-add-time-row quick-add-time-row--nap">
                    <input class="quick-add-input quick-add-time-native" id="quick-add-bed" type="time" step="60" value="" aria-labelledby="quick-add-bed-legend" aria-label="Bed time">
                    ${mainTimeSpin('Bed time')}
                  </div>
                </div>
                <div class="quick-add-adv-row quick-add-log-pair">
                  <button type="button" class="quick-add-label quick-add-label--emoji-line quick-add-label--sleep quick-add-label-hit" id="quick-add-sleep-legend" data-i18n-aria-label="log.sleepNowAria" aria-label="Set sleep time to current time"><span class="quick-add-log-emoji" aria-hidden="true">🌙</span><span class="quick-add-label-text" data-i18n="log.sleep">Sleep</span></button>
                  <div class="quick-add-time-row quick-add-time-row--nap">
                    <input class="quick-add-input quick-add-time-native" id="quick-add-sleep" type="time" step="60" value="" aria-labelledby="quick-add-sleep-legend" aria-label="Fell asleep">
                    ${mainTimeSpin('Fell asleep')}
                  </div>
                </div>
                <div class="quick-add-adv-row quick-add-log-pair">
                  <button type="button" class="quick-add-label quick-add-label--emoji-line quick-add-label--wake quick-add-label-hit" id="quick-add-wake-legend" data-i18n-aria-label="log.wakeNowAria" aria-label="Set wake time to current time"><span class="quick-add-log-emoji" aria-hidden="true">🌅</span><span class="quick-add-label-text" data-i18n="log.wake">Wake</span></button>
                  <div class="quick-add-time-row quick-add-time-row--nap">
                    <input class="quick-add-input quick-add-time-native" id="quick-add-wake" type="time" step="60" value="" aria-labelledby="quick-add-wake-legend" aria-label="Wake up">
                    ${mainTimeSpin('Wake up')}
                  </div>
                </div>
              </div>
              ${advancedSection}
              <p class="quick-add-status" id="quick-add-status"></p>
            </form>`;

  return `
    <div class="quick-add-drawer quick-add-drawer--page" id="quick-add-drawer">
      <div class="quick-add-drawer-body-inner quick-add-drawer-body-inner--page">
        ${undoConfirmDialog}
        ${formHtml}
      </div>
    </div>`;
}

function renderQuickActionsSection() {
  const showHint =
    typeof getHintQuickActionsAbout === 'function' ? getHintQuickActionsAbout() : true;
  const quickActionsInfoHtml = showHint
    ? `<a class="dashboard-quick-actions-info-link content-link" href="${restoreMpaHref('about.quickActions')}" data-i18n-aria-label="dashboard.quickActions.aboutAria" aria-label="About quick actions"><span class="dashboard-quick-actions-info-letter" aria-hidden="true">i</span></a>`
    : '';
  return `
    <div class="dashboard-quick-actions quick-add-drawer" aria-label="Quick actions">
      <div class="dashboard-quick-actions-inner">
        <div class="dashboard-quick-actions-label-row">
          <p class="dashboard-quick-actions-label"><span class="dashboard-quick-actions-label-sparkle" aria-hidden="true">✨</span> Quick actions</p>
          ${quickActionsInfoHtml}
        </div>
        <div class="dashboard-quick-actions-row" id="dashboard-quick-actions-buttons" role="group" aria-label="Suggested actions"></div>
      </div>
    </div>
  `;
}

/** Brief non-blocking message (e.g. after resetting Tonight targets). */
function showAppToast(message) {
  if (typeof document === 'undefined') return;
  let host = document.getElementById('app-toast-host');
  if (!host) {
    host = document.createElement('div');
    host.id = 'app-toast-host';
    host.className = 'app-toast-host';
    host.setAttribute('aria-live', 'polite');
    host.setAttribute('aria-atomic', 'true');
    document.body.appendChild(host);
  }
  const el = document.createElement('div');
  el.className = 'app-toast';
  el.textContent = message;
  host.appendChild(el);
  requestAnimationFrame(function () {
    el.classList.add('app-toast--visible');
  });
  window.setTimeout(function () {
    el.classList.remove('app-toast--visible');
    window.setTimeout(function () {
      el.remove();
    }, 280);
  }, 2600);
}

function getTonightProjectionState(recentAverages) {
  const base = getTonightProjectionBaseState(recentAverages);
  const override = typeof getTonightProjectionAdjustment === 'function' ? getTonightProjectionAdjustment() : null;

  let sleepNorm = base.committedSleepNorm;
  let wakeNorm = base.committedWakeNorm;
  if (override) {
    sleepNorm = normalizeClockMinutesNearReference(override.sleep, base.committedSleepNorm);
    wakeNorm = normalizeClockMinutesNearReference(override.wake, base.committedWakeNorm);
    if (wakeNorm <= sleepNorm) wakeNorm += 1440;
  }

  const clamped = clampTonightProjectionNorms(base, sleepNorm, wakeNorm);
  const sleepClock = modMinutes1440(clamped.sleepNorm);
  const wakeClock = modMinutes1440(clamped.wakeNorm);
  const isAdjusted = sleepClock !== base.committedSleep || wakeClock !== base.committedWake;
  const scopeSpan = base.scopeEndNorm - base.scopeStartNorm;
  const sleepPct = ((clamped.sleepNorm - base.scopeStartNorm) / scopeSpan) * 100;
  const wakePct = ((clamped.wakeNorm - base.scopeStartNorm) / scopeSpan) * 100;
  const committedSleepPct = ((base.committedSleepNorm - base.scopeStartNorm) / scopeSpan) * 100;
  const committedWakePct = ((base.committedWakeNorm - base.scopeStartNorm) / scopeSpan) * 100;
  let savedTargetSleepPct = null;
  let savedTargetWakePct = null;
  if (base.hasSavedTonightTarget) {
    if (base.savedTargetSleepNorm != null) {
      savedTargetSleepPct = ((base.savedTargetSleepNorm - base.scopeStartNorm) / scopeSpan) * 100;
    }
    if (base.savedTargetWakeNorm != null) {
      savedTargetWakePct = ((base.savedTargetWakeNorm - base.scopeStartNorm) / scopeSpan) * 100;
    }
  }
  return {
    base,
    scopeSpan,
    sleepNorm: clamped.sleepNorm,
    wakeNorm: clamped.wakeNorm,
    sleepClock,
    wakeClock,
    isAdjusted,
    sleepPct,
    wakePct,
    committedSleepPct,
    committedWakePct,
    savedTargetSleepPct,
    savedTargetWakePct
  };
}

/** One pace option row for the Tonight pace dialog (mini three-arrow icon animates at that pace while open). */
function renderTonightPaceOptionHtml(paceId, fallbackName) {
  return `
            <button type="button" class="dashboard-tonight-pace-option" data-pace="${paceId}" aria-pressed="false">
              <span class="dashboard-tonight-pace-option-ico" aria-hidden="true">
                <svg class="dashboard-tonight-pace-arrows-svg" viewBox="0 0 38 12" preserveAspectRatio="xMidYMid meet" xmlns="http://www.w3.org/2000/svg" focusable="false">
                  <polygon class="dashboard-tonight-pace-arrow" data-index="0" points="0,0 11,6 0,12 3,6" />
                  <polygon class="dashboard-tonight-pace-arrow" data-index="1" points="13,0 24,6 13,12 16,6" />
                  <polygon class="dashboard-tonight-pace-arrow" data-index="2" points="26,0 37,6 26,12 29,6" />
                </svg>
              </span>
              <span class="dashboard-tonight-pace-option-text">
                <span class="dashboard-tonight-pace-option-name" data-i18n="dashboard.tonight.pace.name.${paceId}">${fallbackName}</span>
                <span class="dashboard-tonight-pace-option-rate"></span>
              </span>
              <span class="dashboard-tonight-pace-option-preview"></span>
            </button>`;
}

function renderDashboardProjection(recentAverages) {
  const projection = getTonightProjectionState(recentAverages);
  const base = projection.base;
  const durationMins = durationMinutes(projection.sleepClock, projection.wakeClock);
  const trackWaveBars = Array.from({ length: 160 }, (_, i) => {
    const x = i * 5;
    return `<rect class="dashboard-tonight-track-wave-bar" x="${x}" y="6" width="2" height="12" rx="1" style="--i:${i}"></rect>`;
  }).join('');
  const trackWaveSvg = `<svg class="dashboard-tonight-track-wave-svg" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 24" preserveAspectRatio="xMinYMid slice" aria-hidden="true"><defs><linearGradient id="dashboardTonightTrackWaveGradient" gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="200" y2="0"><stop class="dashboard-tonight-track-wave-stop dashboard-tonight-track-wave-stop--sleep" offset="0"></stop><stop class="dashboard-tonight-track-wave-stop dashboard-tonight-track-wave-stop--wake" offset="1"></stop></linearGradient></defs>${trackWaveBars}</svg>`;
  const savedSleepPct =
    projection.savedTargetSleepPct != null ? `${projection.savedTargetSleepPct}%` : `${projection.committedSleepPct}%`;
  const savedWakePct =
    projection.savedTargetWakePct != null ? `${projection.savedTargetWakePct}%` : `${projection.committedWakePct}%`;
  const showTonightHint = typeof getHintTonightAbout === 'function' ? getHintTonightAbout() : true;
  const tonightInfoHtml = showTonightHint
    ? `<a class="dashboard-quick-actions-info-link content-link" href="${restoreMpaHref('about.tonightBarSymbols')}" data-i18n-aria-label="dashboard.tonight.aboutSectionAria" aria-label="About Tonight on the Dashboard"><span class="dashboard-quick-actions-info-letter" aria-hidden="true">i</span></a>`
    : '';
  return `
    <div class="dashboard-projection" id="dashboard-tonight-projection" data-rec-sleep="${base.avgSleepStart}" data-rec-wake="${base.avgSleepEnd}">
      <div class="dashboard-projection-title-row">
        <h2 class="dashboard-section-title"><span class="dashboard-section-title__static"><span class="dashboard-section-title__emoji" aria-hidden="true">🛌</span> <span data-i18n="dashboard.sectionTonight">Tonight</span></span></h2>
        ${tonightInfoHtml}
      </div>
      <p class="dashboard-tonight-estimated-sleep" id="dashboard-tonight-estimated-sleep">
        <span class="dashboard-tonight-estimated-sleep-ico" aria-hidden="true">⏳</span>
        <span class="dashboard-tonight-estimated-sleep-main">
          <span class="dashboard-tonight-estimated-sleep-label" data-i18n="dashboard.tonight.sleepDurationLabel">Sleep duration:</span>
          <span class="dashboard-tonight-estimated-sleep-values">
            <span class="dashboard-tonight-estimated-sleep-line">
              <span class="dashboard-tonight-estimated-sleep-value" id="dashboard-tonight-estimated-sleep-value">~${formatDuration(durationMins)}</span>
              <span class="dashboard-tonight-estimated-sleep-planned-paren" id="dashboard-tonight-estimated-sleep-planned-paren" hidden data-i18n="dashboard.tonight.sleepDurationPlannedParen">(planned)</span>
            </span>
            <span class="dashboard-tonight-estimated-sleep-live-wrap" id="dashboard-tonight-estimated-sleep-live-wrap" hidden>
              <span class="dashboard-tonight-estimated-sleep-live-value" id="dashboard-tonight-estimated-sleep-live-value"></span>
              <span class="dashboard-tonight-estimated-sleep-live-paren" data-i18n="dashboard.tonight.sleepDurationBasedOnNowParen">(from now)</span>
            </span>
            <span class="dashboard-tonight-estimated-sleep-live-wrap dashboard-tonight-estimated-sleep-from-start-wrap" id="dashboard-tonight-estimated-sleep-from-start-wrap" hidden>
              <span class="dashboard-tonight-estimated-sleep-live-value" id="dashboard-tonight-estimated-sleep-from-start-value"></span>
              <span class="dashboard-tonight-estimated-sleep-live-paren" data-i18n="dashboard.tonight.sleepDurationFromSleepStartParen">(from sleep start)</span>
            </span>
          </span>
        </span>
      </p>
      <p class="dashboard-tonight-logged" id="dashboard-tonight-logged" hidden></p>
      <div class="dashboard-tonight-adjust">
        <div class="dashboard-tonight-adjust-panel" id="dashboard-tonight-adjust-panel">
          <div
            class="dashboard-tonight-adjust-slider dashboard-tonight-adjust-slider--main"
            id="dashboard-tonight-adjust-slider"
            role="group"
            aria-label="Tonight sleep and wake schedule."
            style="--tonight-sleep-pct:${projection.sleepPct}%;--tonight-wake-pct:${projection.wakePct}%;--tonight-mid-pct:${(projection.sleepPct + projection.wakePct) / 2}%;--tonight-committed-sleep-pct:${projection.committedSleepPct}%;--tonight-committed-wake-pct:${projection.committedWakePct}%;--tonight-saved-target-sleep-pct:${savedSleepPct};--tonight-saved-target-wake-pct:${savedWakePct};">
            <div class="dashboard-tonight-adjust-top-band">
              <div
                class="dashboard-tonight-adjust-committed-ghost dashboard-tonight-adjust-committed-ghost--sleep dashboard-tonight-adjust-committed-ghost--hidden"
                id="dashboard-tonight-committed-sleep-top"></div>
              <div
                class="dashboard-tonight-adjust-committed-ghost dashboard-tonight-adjust-committed-ghost--wake dashboard-tonight-adjust-committed-ghost--hidden"
                id="dashboard-tonight-committed-wake-top"></div>
              <button
                type="button"
                class="dashboard-tonight-saved-target-btn dashboard-tonight-saved-target-btn--sleep dashboard-tonight-saved-target-btn--hidden"
                id="dashboard-tonight-saved-target-sleep-btn"
                data-i18n-aria-label="dashboard.tonight.savedTargetSleepAria"
                aria-label="Saved sleep target. Tap to clear."></button>
              <button
                type="button"
                class="dashboard-tonight-saved-target-btn dashboard-tonight-saved-target-btn--wake dashboard-tonight-saved-target-btn--hidden"
                id="dashboard-tonight-saved-target-wake-btn"
                data-i18n-aria-label="dashboard.tonight.savedTargetWakeAria"
                aria-label="Saved wake target. Tap to clear."></button>
            </div>
            <div class="dashboard-tonight-adjust-slider-core">
              <div class="dashboard-tonight-adjust-track">
                <div class="dashboard-tonight-adjust-range-fill" aria-hidden="true">${trackWaveSvg}</div>
              </div>
              <input type="range" id="dashboard-tonight-sleep-slider" min="${base.scopeStartNorm}" max="${base.scopeEndNorm}" step="1" value="${projection.sleepNorm}" aria-label="Tonight sleep target" title="Sleep" data-i18n-title="dashboard.tonight.sleepKnobTooltip">
              <input type="range" id="dashboard-tonight-wake-slider" min="${base.scopeStartNorm}" max="${base.scopeEndNorm}" step="1" value="${projection.wakeNorm}" aria-label="Tomorrow wake target" title="Wake" data-i18n-title="dashboard.tonight.wakeKnobTooltip">
              <div class="dashboard-tonight-adjust-overlay" id="dashboard-tonight-adjust-overlay" aria-hidden="true"></div>
              <div class="dashboard-tonight-adjust-thumb-pack dashboard-tonight-adjust-thumb-pack--sleep" id="dashboard-tonight-sleep-thumb-pack">
                <button
                  type="button"
                  class="dashboard-tonight-adjust-minute-step"
                  id="dashboard-tonight-sleep-minus"
                  data-i18n-aria-label="dashboard.tonight.sleepMinuteEarlierAria"
                  aria-label="Sleep time one minute earlier"
                >
                  ‹
                </button>
                <div class="dashboard-tonight-adjust-thumb-inner">
                  <span class="dashboard-tonight-adjust-thumb-emoji" id="dashboard-tonight-sleep-thumb-icon" aria-hidden="true">🍃</span>
                  <div class="dashboard-tonight-adjust-thumb-label dashboard-tonight-adjust-thumb-label--sleep" id="dashboard-tonight-sleep-thumb-label">${formatTime(projection.sleepClock)}</div>
                  <button type="button" class="dashboard-tonight-pace-arrows dashboard-tonight-pace-arrows--sleep dashboard-tonight-pace-arrows--hidden" id="dashboard-tonight-pace-arrows-sleep" data-pole="sleep" aria-haspopup="dialog" aria-expanded="false" aria-label="Guided pace. Tap to change.">
                    <svg class="dashboard-tonight-pace-arrows-svg" aria-hidden="true" viewBox="0 0 38 12" preserveAspectRatio="xMidYMid meet" xmlns="http://www.w3.org/2000/svg" focusable="false">
                      <polygon class="dashboard-tonight-pace-arrow" data-index="0" points="0,0 11,6 0,12 3,6" />
                      <polygon class="dashboard-tonight-pace-arrow" data-index="1" points="13,0 24,6 13,12 16,6" />
                      <polygon class="dashboard-tonight-pace-arrow" data-index="2" points="26,0 37,6 26,12 29,6" />
                    </svg>
                  </button>
                </div>
                <button
                  type="button"
                  class="dashboard-tonight-adjust-minute-step"
                  id="dashboard-tonight-sleep-plus"
                  data-i18n-aria-label="dashboard.tonight.sleepMinuteLaterAria"
                  aria-label="Sleep time one minute later"
                >
                  ›
                </button>
              </div>
              <div class="dashboard-tonight-adjust-thumb-pack dashboard-tonight-adjust-thumb-pack--wake" id="dashboard-tonight-wake-thumb-pack">
                <button
                  type="button"
                  class="dashboard-tonight-adjust-minute-step"
                  id="dashboard-tonight-wake-minus"
                  data-i18n-aria-label="dashboard.tonight.wakeMinuteEarlierAria"
                  aria-label="Wake time one minute earlier"
                >
                  ‹
                </button>
                <div class="dashboard-tonight-adjust-thumb-inner">
                  <span class="dashboard-tonight-adjust-thumb-emoji" id="dashboard-tonight-wake-thumb-icon" aria-hidden="true">🍃</span>
                  <div class="dashboard-tonight-adjust-thumb-label dashboard-tonight-adjust-thumb-label--wake" id="dashboard-tonight-wake-thumb-label">${formatTime(projection.wakeClock)}</div>
                  <button type="button" class="dashboard-tonight-pace-arrows dashboard-tonight-pace-arrows--wake dashboard-tonight-pace-arrows--hidden" id="dashboard-tonight-pace-arrows-wake" data-pole="wake" aria-haspopup="dialog" aria-expanded="false" aria-label="Guided pace. Tap to change.">
                    <svg class="dashboard-tonight-pace-arrows-svg" aria-hidden="true" viewBox="0 0 38 12" preserveAspectRatio="xMidYMid meet" xmlns="http://www.w3.org/2000/svg" focusable="false">
                      <polygon class="dashboard-tonight-pace-arrow" data-index="0" points="0,0 11,6 0,12 3,6" />
                      <polygon class="dashboard-tonight-pace-arrow" data-index="1" points="13,0 24,6 13,12 16,6" />
                      <polygon class="dashboard-tonight-pace-arrow" data-index="2" points="26,0 37,6 26,12 29,6" />
                    </svg>
                  </button>
                </div>
                <button
                  type="button"
                  class="dashboard-tonight-adjust-minute-step"
                  id="dashboard-tonight-wake-plus"
                  data-i18n-aria-label="dashboard.tonight.wakeMinuteLaterAria"
                  aria-label="Wake time one minute later"
                >
                  ›
                </button>
              </div>
              <div class="dashboard-tonight-knob-actions dashboard-tonight-knob-actions--sleep" id="dashboard-tonight-knob-actions-sleep">
                <button type="button" class="dashboard-tonight-knob-action-btn dashboard-tonight-knob-save-inline" id="dashboard-tonight-sleep-save-target" data-i18n="dashboard.tonight.saveTargetInline">🎯 Set target</button>
                <button type="button" class="dashboard-tonight-knob-action-btn dashboard-tonight-knob-save-inline dashboard-tonight-knob-save-guided" id="dashboard-tonight-sleep-save-guided" data-i18n="dashboard.tonight.saveGuidedInline">🧭 Set guided target</button>
                <button type="button" class="dashboard-tonight-knob-action-btn dashboard-tonight-knob-undo-pole" id="dashboard-tonight-sleep-undo" data-i18n="dashboard.tonight.undoPlain">Undo</button>
              </div>
              <div class="dashboard-tonight-knob-actions dashboard-tonight-knob-actions--wake" id="dashboard-tonight-knob-actions-wake">
                <button type="button" class="dashboard-tonight-knob-action-btn dashboard-tonight-knob-save-inline" id="dashboard-tonight-wake-save-target" data-i18n="dashboard.tonight.saveTargetInline">🎯 Set target</button>
                <button type="button" class="dashboard-tonight-knob-action-btn dashboard-tonight-knob-save-inline dashboard-tonight-knob-save-guided" id="dashboard-tonight-wake-save-guided" data-i18n="dashboard.tonight.saveGuidedInline">🧭 Set guided target</button>
                <button type="button" class="dashboard-tonight-knob-action-btn dashboard-tonight-knob-undo-pole" id="dashboard-tonight-wake-undo" data-i18n="dashboard.tonight.undoPlain">Undo</button>
              </div>
            </div>
          </div>
          <div class="dashboard-tonight-matrix">
            <div
              class="dashboard-tonight-matrix-grid"
              role="grid"
              data-i18n-aria-label="dashboard.tonight.matrix.ariaGrid"
              aria-label="Tonight schedule matrix: natural average, guided time, and saved target per pole."
            >
              <div class="dashboard-tonight-matrix-corner" aria-hidden="true"></div>
              <div class="dashboard-tonight-matrix-h" data-i18n="dashboard.tonight.matrix.headerNatural"><span class="dashboard-tonight-matrix-h-ico" aria-hidden="true">🍃</span> Natural</div>
              <div class="dashboard-tonight-matrix-h" data-i18n="dashboard.tonight.matrix.headerGuided"><span class="dashboard-tonight-matrix-h-ico" aria-hidden="true">🧭</span> Guided</div>
              <div class="dashboard-tonight-matrix-h" data-i18n="dashboard.tonight.matrix.headerTarget"><span class="dashboard-tonight-matrix-h-ico" aria-hidden="true">🎯</span> Target</div>
              <div class="dashboard-tonight-matrix-rh dashboard-tonight-matrix-rh--sleep">
                <span class="dashboard-tonight-matrix-rh-emoji" aria-hidden="true">🌙</span>
                <span class="proj-keyword proj-sleep" data-i18n="dashboard.tonight.sleepKnobTooltip">Sleep</span>
              </div>
              <div class="dashboard-tonight-matrix-cell" id="dashboard-tonight-matrix-sleep-natural"></div>
              <div class="dashboard-tonight-matrix-cell" id="dashboard-tonight-matrix-sleep-guided"></div>
              <button type="button" class="dashboard-tonight-matrix-cell dashboard-tonight-matrix-cell--tap" id="dashboard-tonight-matrix-sleep-target" data-pole="sleep"></button>
              <div class="dashboard-tonight-matrix-rh dashboard-tonight-matrix-rh--wake">
                <span class="dashboard-tonight-matrix-rh-emoji" aria-hidden="true">🌅</span>
                <span class="proj-keyword proj-wake" data-i18n="dashboard.tonight.wakeKnobTooltip">Wake</span>
              </div>
              <div class="dashboard-tonight-matrix-cell" id="dashboard-tonight-matrix-wake-natural"></div>
              <div class="dashboard-tonight-matrix-cell" id="dashboard-tonight-matrix-wake-guided"></div>
              <button type="button" class="dashboard-tonight-matrix-cell dashboard-tonight-matrix-cell--tap" id="dashboard-tonight-matrix-wake-target" data-pole="wake"></button>
            </div>
            <div class="dashboard-tonight-matrix-callouts" id="dashboard-tonight-matrix-callouts"></div>
          </div>
        </div>
      </div>
      <dialog class="dashboard-tonight-clear-target-dialog" id="dashboard-tonight-clear-target-dialog" aria-labelledby="dashboard-tonight-confirm-dialog-title">
        <div class="dashboard-tonight-clear-target-dialog-inner" id="dashboard-tonight-clear-target-dialog-inner">
          <p class="dashboard-tonight-clear-target-dialog-message" id="dashboard-tonight-confirm-dialog-title"></p>
          <div class="dashboard-tonight-confirm-dialog-skp" id="dashboard-tonight-confirm-dialog-skp" hidden></div>
          <div class="dashboard-tonight-clear-target-dialog-actions dashboard-tonight-clear-target-dialog-actions--stack" id="dashboard-tonight-clear-target-actions">
            <button type="button" class="about-theme-option dashboard-tonight-confirm-dialog-btn-primary" id="dashboard-tonight-dlg-clear-yes" hidden></button>
            <button type="button" class="about-theme-option" id="dashboard-tonight-clear-target-cancel"></button>
          </div>
        </div>
      </dialog>
      <dialog class="dashboard-tonight-pace-dialog" id="dashboard-tonight-pace-dialog" aria-labelledby="dashboard-tonight-pace-dialog-title">
        <div class="dashboard-tonight-pace-dialog-inner">
          <p class="dashboard-tonight-pace-dialog-title" id="dashboard-tonight-pace-dialog-title" data-i18n="dashboard.tonight.pace.title">Guided pace</p>
          <p class="dashboard-tonight-pace-dialog-sub" data-i18n="dashboard.tonight.pace.shared">One pace for both sleep and wake.</p>
          <div class="dashboard-tonight-pace-options" id="dashboard-tonight-pace-options">${renderTonightPaceOptionHtml('gentle', 'Gentle')}${renderTonightPaceOptionHtml('normal', 'Even')}${renderTonightPaceOptionHtml('steady', 'Steady')}
          </div>
          <button type="button" class="dashboard-tonight-pace-off" id="dashboard-tonight-pace-off"></button>
          <p class="dashboard-tonight-pace-off-note" data-i18n="dashboard.tonight.pace.offNote">Tonight then uses your full target.</p>
        </div>
      </dialog>
      <dialog class="dashboard-tonight-clear-target-dialog dashboard-tonight-target-editor" id="dashboard-tonight-target-editor" aria-labelledby="dashboard-tonight-target-editor-title">
        <div class="dashboard-tonight-clear-target-dialog-inner">
          <p class="dashboard-tonight-target-editor-title" id="dashboard-tonight-target-editor-title"></p>
          <div class="dashboard-tonight-target-editor-time-row">
            <button type="button" class="dashboard-tonight-target-editor-step" id="dashboard-tonight-target-editor-minus" data-i18n-aria-label="dashboard.tonight.targetEdit.minuteEarlierAria" aria-label="One minute earlier">‹</button>
            <span class="dashboard-tonight-target-editor-time-wrap">
              <button type="button" class="dashboard-tonight-target-editor-time" id="dashboard-tonight-target-editor-time"></button>
              <input type="time" class="dashboard-tonight-target-editor-native" id="dashboard-tonight-target-editor-native" tabindex="-1" aria-hidden="true">
            </span>
            <button type="button" class="dashboard-tonight-target-editor-step" id="dashboard-tonight-target-editor-plus" data-i18n-aria-label="dashboard.tonight.targetEdit.minuteLaterAria" aria-label="One minute later">›</button>
          </div>
          <p class="dashboard-tonight-target-editor-hint" data-i18n="dashboard.tonight.targetEdit.pickerHint">Tap the time for a bigger change. Hold an arrow to keep going.</p>
          <label class="dashboard-tonight-target-editor-guidance">
            <input type="checkbox" id="dashboard-tonight-target-editor-guidance">
            <span data-i18n="dashboard.tonight.targetEdit.guidanceLabel">🧭 Ease toward it with guidance</span>
          </label>
          <p class="dashboard-tonight-target-editor-preview" id="dashboard-tonight-target-editor-preview"></p>
          <div class="dashboard-tonight-clear-target-dialog-actions">
            <button type="button" class="about-theme-option dashboard-tonight-target-editor-save" id="dashboard-tonight-target-editor-save"></button>
            <button type="button" class="about-theme-option" id="dashboard-tonight-target-editor-clear" data-i18n="dashboard.tonight.saveOptionClearPoleShort">Clear target</button>
            <button type="button" class="about-theme-option" id="dashboard-tonight-target-editor-cancel" data-i18n="dashboard.tonight.saveOptionCancel">Cancel</button>
          </div>
        </div>
      </dialog>
    </div>
  `;
}

/**
 * Tonight panel: values already logged on tonight's unpromoted draft (bed / sleep start), with the
 * sleep start compared to the current plan (slider sleep time). Neutral wording — a reading, not a grade.
 * @param {{ bed: string, sleepStart: string } | null} pending
 * @param {number} planSleepClock minutes from midnight
 */
function buildTonightLoggedHtml(pending, planSleepClock, tdT) {
  if (!pending) return '';
  const parts = [];
  const bedM = pending.bed ? timeToMinutes(pending.bed) : NaN;
  if (Number.isFinite(bedM)) {
    parts.push(
      `<span class="dashboard-tonight-logged-item"><span class="proj-keyword proj-bed">${tdT('dashboard.tonight.logged.bed', 'Bed')}</span> <span class="dashboard-tonight-logged-time">${formatTime(bedM)}</span></span>`
    );
  }
  const ssM = pending.sleepStart ? timeToMinutes(pending.sleepStart) : NaN;
  if (Number.isFinite(ssM)) {
    let delta = '';
    if (Number.isFinite(planSleepClock)) {
      let diff = modMinutes1440(ssM - planSleepClock);
      if (diff > 720) diff -= 1440;
      const abs = Math.abs(Math.round(diff));
      let deltaText;
      if (abs < 5) {
        deltaText = tdT('dashboard.tonight.logged.onPlan', 'on plan');
      } else if (diff > 0) {
        deltaText = tdT('dashboard.tonight.logged.afterPlan', '{delta} after plan').replace('{delta}', formatDuration(abs));
      } else {
        deltaText = tdT('dashboard.tonight.logged.beforePlan', '{delta} before plan').replace('{delta}', formatDuration(abs));
      }
      delta = ` <span class="dashboard-tonight-logged-delta">(${deltaText})</span>`;
    }
    parts.push(
      `<span class="dashboard-tonight-logged-item"><span class="proj-keyword proj-sleep">${tdT('dashboard.tonight.logged.asleep', 'Asleep')}</span> <span class="dashboard-tonight-logged-time">${formatTime(ssM)}</span>${delta}</span>`
    );
  }
  if (!parts.length) return '';
  return (
    `<span class="dashboard-tonight-logged-ico" aria-hidden="true">📝</span>` +
    `<span class="dashboard-tonight-logged-label">${tdT('dashboard.tonight.logged.label', 'Logged:')}</span>` +
    `<span class="dashboard-tonight-logged-items">${parts.join('<span class="dashboard-tonight-logged-sep" aria-hidden="true">·</span>')}</span>`
  );
}

function initDashboardTonightAdjuster(recentAverages, onChange, getLiveDays, getPendingNight) {
  function tdT(key, fallback) {
    return typeof t === 'function' ? t(key, fallback) : fallback;
  }

  const root = document.getElementById('dashboard-tonight-projection');
  const panel = document.getElementById('dashboard-tonight-adjust-panel');
  const sliderWrap = document.getElementById('dashboard-tonight-adjust-slider');
  const sliderOverlay = document.getElementById('dashboard-tonight-adjust-overlay');
  const sleepSlider = document.getElementById('dashboard-tonight-sleep-slider');
  const wakeSlider = document.getElementById('dashboard-tonight-wake-slider');
  const sleepLabel = document.getElementById('dashboard-tonight-sleep-thumb-label');
  const wakeLabel = document.getElementById('dashboard-tonight-wake-thumb-label');
  const sleepThumbIcon = document.getElementById('dashboard-tonight-sleep-thumb-icon');
  const wakeThumbIcon = document.getElementById('dashboard-tonight-wake-thumb-icon');
  const sleepThumbPack = document.getElementById('dashboard-tonight-sleep-thumb-pack');
  const wakeThumbPack = document.getElementById('dashboard-tonight-wake-thumb-pack');
  const sleepMinusBtn = document.getElementById('dashboard-tonight-sleep-minus');
  const sleepPlusBtn = document.getElementById('dashboard-tonight-sleep-plus');
  const wakeMinusBtn = document.getElementById('dashboard-tonight-wake-minus');
  const wakePlusBtn = document.getElementById('dashboard-tonight-wake-plus');
  const estimatedSleepBlock = document.getElementById('dashboard-tonight-estimated-sleep');
  const estimatedSleepValueEl = document.getElementById('dashboard-tonight-estimated-sleep-value');
  const estimatedSleepPlannedParenEl = document.getElementById('dashboard-tonight-estimated-sleep-planned-paren');
  const estimatedSleepLiveWrap = document.getElementById('dashboard-tonight-estimated-sleep-live-wrap');
  const estimatedSleepLiveValueEl = document.getElementById('dashboard-tonight-estimated-sleep-live-value');
  const estimatedSleepFromStartWrap = document.getElementById('dashboard-tonight-estimated-sleep-from-start-wrap');
  const estimatedSleepFromStartValueEl = document.getElementById('dashboard-tonight-estimated-sleep-from-start-value');
  const tonightLoggedEl = document.getElementById('dashboard-tonight-logged');
  const trackWaveGradientEl = document.getElementById('dashboardTonightTrackWaveGradient');
  const trackRangeFillEl = document.querySelector('#dashboard-tonight-adjust-slider .dashboard-tonight-adjust-range-fill');
  const knobActionsSleep = document.getElementById('dashboard-tonight-knob-actions-sleep');
  const knobActionsWake = document.getElementById('dashboard-tonight-knob-actions-wake');
  const sleepSaveTargetBtn = document.getElementById('dashboard-tonight-sleep-save-target');
  const sleepSaveGuidedBtn = document.getElementById('dashboard-tonight-sleep-save-guided');
  const sleepUndoBtn = document.getElementById('dashboard-tonight-sleep-undo');
  const wakeSaveTargetBtn = document.getElementById('dashboard-tonight-wake-save-target');
  const wakeSaveGuidedBtn = document.getElementById('dashboard-tonight-wake-save-guided');
  const wakeUndoBtn = document.getElementById('dashboard-tonight-wake-undo');
  const matrixCallouts = document.getElementById('dashboard-tonight-matrix-callouts');
  const clearTargetDialogInner = document.getElementById('dashboard-tonight-clear-target-dialog-inner');
  const committedSleepTop = document.getElementById('dashboard-tonight-committed-sleep-top');
  const committedWakeTop = document.getElementById('dashboard-tonight-committed-wake-top');
  const savedTargetSleepBtn = document.getElementById('dashboard-tonight-saved-target-sleep-btn');
  const savedTargetWakeBtn = document.getElementById('dashboard-tonight-saved-target-wake-btn');
  const clearTargetDialog = document.getElementById('dashboard-tonight-clear-target-dialog');
  const dlgClearYes = document.getElementById('dashboard-tonight-dlg-clear-yes');
  const clearTargetCancel = document.getElementById('dashboard-tonight-clear-target-cancel');
  const confirmDialogTitle = document.getElementById('dashboard-tonight-confirm-dialog-title');
  const confirmDialogSkp = document.getElementById('dashboard-tonight-confirm-dialog-skp');
  const paceArrowsSleep = document.getElementById('dashboard-tonight-pace-arrows-sleep');
  const paceArrowsWake = document.getElementById('dashboard-tonight-pace-arrows-wake');
  const paceDialog = document.getElementById('dashboard-tonight-pace-dialog');
  const paceOptionsWrap = document.getElementById('dashboard-tonight-pace-options');
  const paceOffBtn = document.getElementById('dashboard-tonight-pace-off');
  const matrixSleepTargetBtn = document.getElementById('dashboard-tonight-matrix-sleep-target');
  const matrixWakeTargetBtn = document.getElementById('dashboard-tonight-matrix-wake-target');
  const editorTitle = document.getElementById('dashboard-tonight-target-editor-title');
  const editorMinusBtn = document.getElementById('dashboard-tonight-target-editor-minus');
  const editorPlusBtn = document.getElementById('dashboard-tonight-target-editor-plus');
  const editorTimeBtn = document.getElementById('dashboard-tonight-target-editor-time');
  const editorNative = document.getElementById('dashboard-tonight-target-editor-native');
  const editorGuidanceCb = document.getElementById('dashboard-tonight-target-editor-guidance');
  const editorPreview = document.getElementById('dashboard-tonight-target-editor-preview');
  const editorSaveBtn = document.getElementById('dashboard-tonight-target-editor-save');
  const editorClearBtn = document.getElementById('dashboard-tonight-target-editor-clear');
  const editorCancelBtn = document.getElementById('dashboard-tonight-target-editor-cancel');
  const targetEditorEl = document.getElementById('dashboard-tonight-target-editor');
  /** Null unless every part of the editor is present. */
  const targetEditor =
    targetEditorEl &&
    editorTitle &&
    editorMinusBtn &&
    editorPlusBtn &&
    editorTimeBtn &&
    editorNative &&
    editorGuidanceCb &&
    editorPreview &&
    editorSaveBtn &&
    editorClearBtn &&
    editorCancelBtn
      ? targetEditorEl
      : null;
  if (
    !root ||
    !panel ||
    !sliderWrap ||
    !sliderOverlay ||
    !sleepSlider ||
    !wakeSlider ||
    !sleepLabel ||
    !wakeLabel ||
    !sleepThumbPack ||
    !wakeThumbPack ||
    !sleepMinusBtn ||
    !sleepPlusBtn ||
    !wakeMinusBtn ||
    !wakePlusBtn ||
    !knobActionsSleep ||
    !knobActionsWake ||
    !sleepSaveTargetBtn ||
    !sleepSaveGuidedBtn ||
    !sleepUndoBtn ||
    !wakeSaveTargetBtn ||
    !wakeSaveGuidedBtn ||
    !wakeUndoBtn ||
    !committedSleepTop ||
    !committedWakeTop ||
    !savedTargetSleepBtn ||
    !savedTargetWakeBtn ||
    !clearTargetDialog ||
    !dlgClearYes ||
    !clearTargetCancel ||
    !confirmDialogTitle ||
    !confirmDialogSkp
  ) {
    return;
  }

  let base = getTonightProjectionBaseState(recentAverages);
  let state = getTonightProjectionState(recentAverages);
  /** @type {'clearPole'|null} */
  let pendingConfirmKind = null;
  /** @type {'sleep'|'wake'|null} */
  let pendingClearPole = null;

  function previewPoleMinuteChange(pole, delta) {
    let sleepNorm = state.sleepNorm;
    let wakeNorm = state.wakeNorm;
    if (pole === 'sleep') sleepNorm += delta;
    else wakeNorm += delta;
    if (pole === 'sleep' && sleepNorm >= wakeNorm) {
      sleepNorm = wakeNorm - TONIGHT_ADJUST_MIN_GAP_MINUTES;
    } else if (pole === 'wake' && wakeNorm <= sleepNorm) {
      wakeNorm = sleepNorm + TONIGHT_ADJUST_MIN_GAP_MINUTES;
    }
    const clamped = clampTonightProjectionNorms(base, sleepNorm, wakeNorm);
    return pole === 'sleep' ? clamped.sleepNorm !== state.sleepNorm : clamped.wakeNorm !== state.wakeNorm;
  }

  function applySliderBoundsFromBase() {
    sleepSlider.min = String(base.scopeStartNorm);
    sleepSlider.max = String(base.scopeEndNorm);
    wakeSlider.min = String(base.scopeStartNorm);
    wakeSlider.max = String(base.scopeEndNorm);
  }

  const TONIGHT_PACE_ARROW_OFF = 0.12;
  const TONIGHT_PACE_ARROW_RESTING = 0.55;
  const TONIGHT_PACE_ARROW_PEAK = 1.0;
  const TONIGHT_PACE_BEAT_FAST = 280;
  const TONIGHT_PACE_BEAT_MED = TONIGHT_PACE_BEAT_FAST * 2;
  const TONIGHT_PACE_BEAT_SLOW = TONIGHT_PACE_BEAT_FAST * 3;
  const TONIGHT_PACE_FRAMES = {
    gentle: [
      { states: [TONIGHT_PACE_ARROW_PEAK, TONIGHT_PACE_ARROW_OFF, TONIGHT_PACE_ARROW_OFF], hold: TONIGHT_PACE_BEAT_SLOW },
      { states: [TONIGHT_PACE_ARROW_RESTING, TONIGHT_PACE_ARROW_OFF, TONIGHT_PACE_ARROW_OFF], hold: TONIGHT_PACE_BEAT_SLOW }
    ],
    normal: [
      { states: [TONIGHT_PACE_ARROW_PEAK, TONIGHT_PACE_ARROW_OFF, TONIGHT_PACE_ARROW_OFF], hold: TONIGHT_PACE_BEAT_MED },
      { states: [TONIGHT_PACE_ARROW_RESTING, TONIGHT_PACE_ARROW_PEAK, TONIGHT_PACE_ARROW_OFF], hold: TONIGHT_PACE_BEAT_MED },
      { states: [TONIGHT_PACE_ARROW_RESTING, TONIGHT_PACE_ARROW_RESTING, TONIGHT_PACE_ARROW_OFF], hold: TONIGHT_PACE_BEAT_MED * 1.6 },
      { states: [TONIGHT_PACE_ARROW_OFF, TONIGHT_PACE_ARROW_OFF, TONIGHT_PACE_ARROW_OFF], hold: TONIGHT_PACE_BEAT_MED * 0.9 }
    ],
    steady: [
      { states: [TONIGHT_PACE_ARROW_PEAK, TONIGHT_PACE_ARROW_OFF, TONIGHT_PACE_ARROW_OFF], hold: TONIGHT_PACE_BEAT_FAST },
      { states: [TONIGHT_PACE_ARROW_RESTING, TONIGHT_PACE_ARROW_PEAK, TONIGHT_PACE_ARROW_OFF], hold: TONIGHT_PACE_BEAT_FAST },
      { states: [TONIGHT_PACE_ARROW_RESTING, TONIGHT_PACE_ARROW_RESTING, TONIGHT_PACE_ARROW_PEAK], hold: TONIGHT_PACE_BEAT_FAST },
      { states: [TONIGHT_PACE_ARROW_RESTING, TONIGHT_PACE_ARROW_RESTING, TONIGHT_PACE_ARROW_RESTING], hold: TONIGHT_PACE_BEAT_FAST * 1.6 },
      { states: [TONIGHT_PACE_ARROW_OFF, TONIGHT_PACE_ARROW_OFF, TONIGHT_PACE_ARROW_OFF], hold: TONIGHT_PACE_BEAT_FAST * 0.9 }
    ]
  };

  let tonightPaceArrowTimer = null;
  let tonightPaceArrowFrameIdx = 0;
  let tonightPaceArrowActivePace = null;

  function getTonightPaceArrowGroups() {
    const groups = [];
    if (paceArrowsSleep && !paceArrowsSleep.classList.contains('dashboard-tonight-pace-arrows--hidden')) {
      groups.push(paceArrowsSleep.querySelectorAll('.dashboard-tonight-pace-arrow'));
    }
    if (paceArrowsWake && !paceArrowsWake.classList.contains('dashboard-tonight-pace-arrows--hidden')) {
      groups.push(paceArrowsWake.querySelectorAll('.dashboard-tonight-pace-arrow'));
    }
    return groups;
  }

  function applyTonightPaceArrowFrame(frame) {
    const groups = getTonightPaceArrowGroups();
    for (let g = 0; g < groups.length; g++) {
      const arrows = groups[g];
      for (let i = 0; i < arrows.length && i < frame.states.length; i++) {
        arrows[i].style.opacity = String(frame.states[i]);
      }
    }
  }

  function tickTonightPaceArrows() {
    const sleepConnected = paceArrowsSleep && paceArrowsSleep.isConnected;
    const wakeConnected = paceArrowsWake && paceArrowsWake.isConnected;
    if (!sleepConnected && !wakeConnected) {
      stopTonightPaceArrowAnimator();
      return;
    }
    const cfg = TONIGHT_PACE_FRAMES[tonightPaceArrowActivePace] || TONIGHT_PACE_FRAMES.gentle;
    const frame = cfg[tonightPaceArrowFrameIdx % cfg.length];
    applyTonightPaceArrowFrame(frame);
    tonightPaceArrowFrameIdx++;
    tonightPaceArrowTimer = setTimeout(tickTonightPaceArrows, frame.hold);
  }

  function stopTonightPaceArrowAnimator() {
    if (tonightPaceArrowTimer) {
      clearTimeout(tonightPaceArrowTimer);
      tonightPaceArrowTimer = null;
    }
    tonightPaceArrowActivePace = null;
  }

  function syncTonightPaceArrowAnimator(paceId) {
    const anyVisible =
      (paceArrowsSleep && !paceArrowsSleep.classList.contains('dashboard-tonight-pace-arrows--hidden')) ||
      (paceArrowsWake && !paceArrowsWake.classList.contains('dashboard-tonight-pace-arrows--hidden'));
    if (!anyVisible) {
      stopTonightPaceArrowAnimator();
      return;
    }
    const pid = paceId === 'normal' || paceId === 'steady' ? paceId : 'gentle';
    if (tonightPaceArrowActivePace === pid && tonightPaceArrowTimer) return;
    if (tonightPaceArrowTimer) {
      clearTimeout(tonightPaceArrowTimer);
      tonightPaceArrowTimer = null;
    }
    tonightPaceArrowActivePace = pid;
    tonightPaceArrowFrameIdx = 0;
    tickTonightPaceArrows();
  }

  function updateTonightPaceArrowIndicator(host, mergeDirty, poleGuided, savedTargetMinutes, guidedClockMinutes) {
    if (!host) return;
    const show =
      !mergeDirty &&
      poleGuided &&
      savedTargetMinutes != null &&
      guidedClockMinutes != null &&
      typeof shortestSignedClockDelta === 'function';
    if (!show) {
      host.classList.add('dashboard-tonight-pace-arrows--hidden');
      host.classList.remove('dashboard-tonight-pace-arrows--earlier', 'dashboard-tonight-pace-arrows--later');
      const arrows = host.querySelectorAll('.dashboard-tonight-pace-arrow');
      for (let i = 0; i < arrows.length; i++) arrows[i].style.opacity = '';
      return;
    }
    const signed = shortestSignedClockDelta(guidedClockMinutes, savedTargetMinutes);
    if (signed === 0) {
      host.classList.add('dashboard-tonight-pace-arrows--hidden');
      host.classList.remove('dashboard-tonight-pace-arrows--earlier', 'dashboard-tonight-pace-arrows--later');
      const arrows = host.querySelectorAll('.dashboard-tonight-pace-arrow');
      for (let i = 0; i < arrows.length; i++) arrows[i].style.opacity = '';
      return;
    }
    host.classList.remove('dashboard-tonight-pace-arrows--hidden');
    if (signed < 0) {
      host.classList.add('dashboard-tonight-pace-arrows--earlier');
      host.classList.remove('dashboard-tonight-pace-arrows--later');
    } else {
      host.classList.add('dashboard-tonight-pace-arrows--later');
      host.classList.remove('dashboard-tonight-pace-arrows--earlier');
    }
  }

  /** Target cells are buttons: a saved time opens the editor; an empty cell offers to set one. */
  function decorateTonightMatrixTargetCell(id, pole, savedMinutes) {
    const el = document.getElementById(id);
    if (!el || el.tagName !== 'BUTTON') return;
    const isSleep = pole === 'sleep';
    if (savedMinutes == null) {
      el.textContent = tdT('dashboard.tonight.matrix.setTarget', '+ Set');
      el.classList.add('dashboard-tonight-matrix-cell--tap-empty');
      el.setAttribute(
        'aria-label',
        isSleep
          ? tdT('dashboard.tonight.matrix.setSleepTargetAria', 'Set a sleep target')
          : tdT('dashboard.tonight.matrix.setWakeTargetAria', 'Set a wake target')
      );
    } else {
      el.classList.remove('dashboard-tonight-matrix-cell--tap-empty');
      el.setAttribute(
        'aria-label',
        tonightInterpolateTemplate(
          isSleep
            ? tdT('dashboard.tonight.matrix.changeSleepTargetAria', 'Sleep target {time}. Tap to change.')
            : tdT('dashboard.tonight.matrix.changeWakeTargetAria', 'Wake target {time}. Tap to change.'),
          { time: formatTime(savedMinutes) }
        )
      );
    }
  }

  function syncTonightMatrix() {
    if (typeof buildTonightMatrixViewModel !== 'function' || !matrixCallouts) return;
    const elSleepNat = document.getElementById('dashboard-tonight-matrix-sleep-natural');
    if (!elSleepNat) return;

    const paceIdLive = base.paceId || 'gentle';
    const sleepVm = buildTonightMatrixViewModel({
      pole: 'sleep',
      naturalMinutes: base.naturalSleepMinutes,
      savedTargetMinutes: base.savedTargetSleep,
      guidanceEnabled: base.guidanceSleepActive,
      guidedMinutes: state.sleepClock,
      paceId: paceIdLive
    });
    const wakeVm = buildTonightMatrixViewModel({
      pole: 'wake',
      naturalMinutes: base.naturalWakeMinutes,
      savedTargetMinutes: base.savedTargetWake,
      guidanceEnabled: base.guidanceWakeActive,
      guidedMinutes: state.wakeClock,
      paceId: paceIdLive
    });

    function applyTonightMatrixTimeHighlight(vm, natEl, guidedEl, tgtEl) {
      const ac = vm.activeColumn === 'guided' || vm.activeColumn === 'target' ? vm.activeColumn : 'natural';
      const poleSleep = vm.pole === 'sleep';
      const cols = [natEl, guidedEl, tgtEl];
      const keys = ['natural', 'guided', 'target'];
      for (let i = 0; i < 3; i++) {
        const el = cols[i];
        const isActive = keys[i] === ac;
        el.classList.toggle('dashboard-tonight-matrix-cell--active', isActive);
        el.classList.toggle('dashboard-tonight-matrix-cell--muted', !isActive);
        el.classList.toggle('dashboard-tonight-matrix-cell--pole-sleep', isActive && poleSleep);
        el.classList.toggle('dashboard-tonight-matrix-cell--pole-wake', isActive && !poleSleep);
      }
    }

    /** 🌱 / 🌿 after a Natural time while the recent average is still learning or taking shape. */
    function appendTonightStageMark(cell) {
      const stage = base.recentStage;
      if (stage !== 'learning' && stage !== 'forming') return;
      const mark = document.createElement('span');
      mark.className = 'dashboard-tonight-matrix-stage-mark';
      mark.setAttribute('aria-hidden', 'true');
      mark.textContent = stage === 'learning' ? '🌱' : '🌿';
      cell.appendChild(mark);
    }

    function appendTonightMatrixNote(className, text) {
      const row = document.createElement('div');
      row.className = 'dashboard-tonight-matrix-callout dashboard-tonight-matrix-callout--note ' + className;
      const body = document.createElement('p');
      body.className = 'dashboard-tonight-matrix-callout-body';
      body.textContent = text;
      row.appendChild(body);
      matrixCallouts.appendChild(row);
    }

    function fillRow(vm, ids) {
      const nat = document.getElementById(ids.nat);
      const guided = document.getElementById(ids.guided);
      const tgt = document.getElementById(ids.target);
      if (!nat || !guided || !tgt) return;

      if (vm.rowMode === 'empty') {
        nat.textContent = TONIGHT_MATRIX_EM;
        guided.textContent = TONIGHT_MATRIX_EM;
        tgt.textContent = TONIGHT_MATRIX_EM;
        applyTonightMatrixTimeHighlight(vm, nat, guided, tgt);
        return;
      }
      nat.textContent = tonightMatrixFormatCell(vm.cellNatural);
      appendTonightStageMark(nat);
      if (vm.rowMode === 'no_target') {
        guided.textContent = TONIGHT_MATRIX_EM;
        tgt.textContent = TONIGHT_MATRIX_EM;
        applyTonightMatrixTimeHighlight(vm, nat, guided, tgt);
        return;
      }
      if (vm.rowMode === 'target_no_guidance') {
        const poleGuidanceHeld =
          base.guidanceHeld && (vm.pole === 'sleep' ? base.guidanceSleepEnabled : base.guidanceWakeEnabled);
        if (poleGuidanceHeld) {
          guided.textContent = '';
          const held = document.createElement('span');
          held.className = 'dashboard-tonight-matrix-held';
          held.textContent = tonightInterpolateTemplate(
            tdT('dashboard.tonight.matrix.guidedHeldCell', '🌱 Starts at {min} nights'),
            { min: String(RECENT_AVERAGE_FORMING_MIN) }
          );
          guided.appendChild(held);
        } else {
          guided.textContent = TONIGHT_MATRIX_EM;
        }
        tgt.textContent = tonightMatrixFormatCell(vm.cellTarget);
        applyTonightMatrixTimeHighlight(vm, nat, guided, tgt);
        return;
      }
      guided.textContent = tonightMatrixFormatCell(vm.cellGuided);
      tgt.textContent = tonightMatrixFormatCell(vm.cellTarget);
      applyTonightMatrixTimeHighlight(vm, nat, guided, tgt);
    }

    fillRow(sleepVm, {
      nat: 'dashboard-tonight-matrix-sleep-natural',
      guided: 'dashboard-tonight-matrix-sleep-guided',
      target: 'dashboard-tonight-matrix-sleep-target'
    });
    fillRow(wakeVm, {
      nat: 'dashboard-tonight-matrix-wake-natural',
      guided: 'dashboard-tonight-matrix-wake-guided',
      target: 'dashboard-tonight-matrix-wake-target'
    });

    decorateTonightMatrixTargetCell('dashboard-tonight-matrix-sleep-target', 'sleep', base.savedTargetSleep);
    decorateTonightMatrixTargetCell('dashboard-tonight-matrix-wake-target', 'wake', base.savedTargetWake);

    matrixCallouts.textContent = '';
    const stageTotal = String(RECENT_AVERAGE_WINDOW);
    const stageCount = String(Math.min(base.sampleSize || 0, RECENT_AVERAGE_WINDOW));
    if (base.recentStage === 'learning' || base.recentStage === 'forming') {
      appendTonightMatrixNote(
        'dashboard-tonight-matrix-callout--stage',
        tonightInterpolateTemplate(
          base.recentStage === 'learning'
            ? tdT('dashboard.tonight.matrix.stageLearning', '🌱 Learning · {n} of {total} nights')
            : tdT('dashboard.tonight.matrix.stageForming', '🌿 Taking shape · {n} of {total} nights'),
          { n: stageCount, total: stageTotal }
        )
      );
    }
    const guidanceHeldWithTarget =
      base.guidanceHeld &&
      ((base.savedTargetSleep != null && base.guidanceSleepEnabled) ||
        (base.savedTargetWake != null && base.guidanceWakeEnabled));
    if (guidanceHeldWithTarget) {
      appendTonightMatrixNote(
        'dashboard-tonight-matrix-callout--held',
        tonightInterpolateTemplate(
          tdT(
            'dashboard.tonight.matrix.guidanceHeldNote',
            'Using your target directly while Restore learns your rhythm ({n} of {total}).'
          ),
          { n: stageCount, total: stageTotal }
        )
      );
    }
  }

  function updateVisualState(persistOverride) {
    const scopeSpan = base.scopeEndNorm - base.scopeStartNorm;
    const sleepPct = ((state.sleepNorm - base.scopeStartNorm) / scopeSpan) * 100;
    const wakePct = ((state.wakeNorm - base.scopeStartNorm) / scopeSpan) * 100;
    const midPct = (sleepPct + wakePct) / 2;
    sliderWrap.style.setProperty('--tonight-sleep-pct', `${sleepPct}%`);
    sliderWrap.style.setProperty('--tonight-wake-pct', `${wakePct}%`);
    sliderWrap.style.setProperty('--tonight-mid-pct', `${midPct}%`);

    const wrapW = sliderWrap.getBoundingClientRect().width;
    const loPct = Math.min(sleepPct, wakePct);
    const hiPct = Math.max(sleepPct, wakePct);
    let fillStartPct = loPct;
    let fillEndPct = hiPct;
    if (wrapW > 0) {
      const insetPct = (TONIGHT_KNOB_OUTER_PX / 2 / wrapW) * 100;
      const spanPct = hiPct - loPct;
      const half = spanPct / 2;
      const eps = 0.02;
      const insetLeft = Math.min(insetPct, Math.max(0, half - eps));
      const insetRight = Math.min(insetPct, Math.max(0, half - eps));
      if (spanPct > 0) {
        fillStartPct = loPct + insetLeft;
        fillEndPct = hiPct - insetRight;
      }
    }
    sliderWrap.style.setProperty('--tonight-fill-start-pct', `${fillStartPct}%`);
    sliderWrap.style.setProperty('--tonight-fill-end-pct', `${fillEndPct}%`);

    const committedSleepPct = ((base.committedSleepNorm - base.scopeStartNorm) / scopeSpan) * 100;
    const committedWakePct = ((base.committedWakeNorm - base.scopeStartNorm) / scopeSpan) * 100;
    sliderWrap.style.setProperty('--tonight-committed-sleep-pct', `${committedSleepPct}%`);
    sliderWrap.style.setProperty('--tonight-committed-wake-pct', `${committedWakePct}%`);

    if (base.savedTargetSleepNorm != null) {
      const stSp = ((base.savedTargetSleepNorm - base.scopeStartNorm) / scopeSpan) * 100;
      sliderWrap.style.setProperty('--tonight-saved-target-sleep-pct', `${stSp}%`);
    } else {
      sliderWrap.style.setProperty('--tonight-saved-target-sleep-pct', `${sleepPct}%`);
    }
    if (base.savedTargetWakeNorm != null) {
      const stWp = ((base.savedTargetWakeNorm - base.scopeStartNorm) / scopeSpan) * 100;
      sliderWrap.style.setProperty('--tonight-saved-target-wake-pct', `${stWp}%`);
    } else {
      sliderWrap.style.setProperty('--tonight-saved-target-wake-pct', `${wakePct}%`);
    }

    sleepSlider.value = String(state.sleepNorm);
    wakeSlider.value = String(state.wakeNorm);

    const sleepGuidanceOn =
      typeof getTonightGuidanceSleepEnabled === 'function' ? getTonightGuidanceSleepEnabled() : false;
    const wakeGuidanceOn =
      typeof getTonightGuidanceWakeEnabled === 'function' ? getTonightGuidanceWakeEnabled() : false;
    const sleepPoleGuided =
      sleepGuidanceOn &&
      base.savedTargetSleep != null &&
      modMinutes1440(base.committedSleep) !== modMinutes1440(base.savedTargetSleep);
    const wakePoleGuided =
      wakeGuidanceOn &&
      base.savedTargetWake != null &&
      modMinutes1440(base.committedWake) !== modMinutes1440(base.savedTargetWake);
    const sleepTxt = formatTime(state.sleepClock);
    const wakeTxt = formatTime(state.wakeClock);
    const sleepFromAverage = base.savedTargetSleep == null;
    const wakeFromAverage = base.savedTargetWake == null;
    sleepLabel.textContent = sleepTxt;
    wakeLabel.textContent = wakeTxt;
    const sleepThumbCompass = base.savedTargetSleep != null && base.guidanceSleepActive;
    const wakeThumbCompass = base.savedTargetWake != null && base.guidanceWakeActive;
    if (sleepThumbIcon) sleepThumbIcon.textContent = sleepThumbCompass ? '🧭' : '🍃';
    if (wakeThumbIcon) wakeThumbIcon.textContent = wakeThumbCompass ? '🧭' : '🍃';
    syncTonightMatrix();

    let scheduleAria = tdT('dashboard.tonight.ariaScheduleBase', 'Tonight sleep and wake schedule.');
    if (base.tonightGuidanceMode === 'guided') {
      scheduleAria +=
        ' ' +
        tdT(
          'dashboard.tonight.ariaGuidedHint',
          'Compass on a time is tonight’s guided schedule. Lighter markers above the bar show saved targets where they still differ.'
        );
    }
    if (sleepFromAverage || wakeFromAverage) {
      const naturalBits = [];
      if (sleepFromAverage) {
        naturalBits.push(
          tdT('dashboard.tonight.ariaSleepFromAverage', 'Sleep time follows your recent average (no saved sleep target).')
        );
      }
      if (wakeFromAverage) {
        naturalBits.push(
          tdT('dashboard.tonight.ariaWakeFromAverage', 'Wake time follows your recent average (no saved wake target).')
        );
      }
      if (naturalBits.length) scheduleAria += ' ' + naturalBits.join(' ');
    }
    sliderWrap.setAttribute('aria-label', scheduleAria);

    const duration = durationMinutes(state.sleepClock, state.wakeClock);
    const durationLabel = `~${formatDuration(duration)}`;
    if (estimatedSleepValueEl) {
      estimatedSleepValueEl.textContent = durationLabel;
    }

    const nowForLive = getAppDate();
    const liveDaysForRow = typeof getLiveDays === 'function' ? getLiveDays() : null;
    const live = getTonightDashboardLiveSleepRemaining(
      nowForLive,
      state.wakeClock,
      base.committedSleep,
      base.committedWake,
      liveDaysForRow
    );
    // Tonight's draft (bed / sleep start already logged, night not promoted yet).
    const pendingNight = typeof getPendingNight === 'function' ? getPendingNight() : null;
    const loggedSleepStartM =
      pendingNight && pendingNight.sleepStart ? timeToMinutes(pendingNight.sleepStart) : NaN;
    let fromStartMinutes = 0;
    if (Number.isFinite(loggedSleepStartM)) {
      const m = durationMinutes(loggedSleepStartM, modMinutes1440(state.wakeClock));
      if (m > 0 && m <= 16 * 60) fromStartMinutes = m;
    }
    const showFromStart = fromStartMinutes > 0;
    // A logged sleep start supersedes the "from now" estimate.
    const showLive = Boolean(live.show) && !showFromStart;

    if (estimatedSleepPlannedParenEl) {
      estimatedSleepPlannedParenEl.hidden = !(showLive || showFromStart);
    }
    if (estimatedSleepLiveWrap && estimatedSleepLiveValueEl) {
      estimatedSleepLiveWrap.hidden = !showLive;
      if (showLive) {
        estimatedSleepLiveValueEl.textContent = `~${formatDuration(live.minutes)}`;
      } else {
        estimatedSleepLiveValueEl.textContent = '';
      }
    }
    if (estimatedSleepFromStartWrap && estimatedSleepFromStartValueEl) {
      estimatedSleepFromStartWrap.hidden = !showFromStart;
      estimatedSleepFromStartValueEl.textContent = showFromStart ? `~${formatDuration(fromStartMinutes)}` : '';
    }
    if (estimatedSleepBlock) {
      estimatedSleepBlock.classList.toggle('dashboard-tonight-estimated-sleep--from-now-active', showLive);
      estimatedSleepBlock.classList.toggle('dashboard-tonight-estimated-sleep--from-start-active', showFromStart);
    }
    if (tonightLoggedEl) {
      const loggedHtml = buildTonightLoggedHtml(pendingNight, modMinutes1440(state.sleepClock), tdT);
      if (tonightLoggedEl.innerHTML !== loggedHtml) tonightLoggedEl.innerHTML = loggedHtml;
      tonightLoggedEl.hidden = loggedHtml === '';
    }

    if (trackWaveGradientEl && trackRangeFillEl) {
      const fillW = Math.round(trackRangeFillEl.getBoundingClientRect().width);
      if (fillW > 0) trackWaveGradientEl.setAttribute('x2', String(fillW));
    }

    root.classList.toggle('dashboard-tonight-projection--adjusted', state.isAdjusted);

    const sleepMergeDirty = modMinutes1440(state.sleepClock) !== modMinutes1440(base.committedSleep);
    const wakeMergeDirty = modMinutes1440(state.wakeClock) !== modMinutes1440(base.committedWake);
    const mergeDirty = sleepMergeDirty || wakeMergeDirty;

    if (committedSleepTop && committedWakeTop) {
      const showSleepCommittedGhost = sleepMergeDirty && base.savedTargetSleep == null;
      const showWakeCommittedGhost = wakeMergeDirty && base.savedTargetWake == null;
      committedSleepTop.innerHTML = showSleepCommittedGhost
        ? '<span class="dashboard-tonight-committed-ghost-time">' + formatTime(base.committedSleep) + '</span>'
        : '';
      committedWakeTop.innerHTML = showWakeCommittedGhost
        ? '<span class="dashboard-tonight-committed-ghost-time">' + formatTime(base.committedWake) + '</span>'
        : '';
      committedSleepTop.classList.toggle('dashboard-tonight-adjust-committed-ghost--hidden', !showSleepCommittedGhost);
      committedWakeTop.classList.toggle('dashboard-tonight-adjust-committed-ghost--hidden', !showWakeCommittedGhost);
    }

    const canTapTargets = !state.isAdjusted;
    const showSleepSavedBtn = base.savedTargetSleep != null;
    const showWakeSavedBtn = base.savedTargetWake != null;
    if (savedTargetSleepBtn && savedTargetWakeBtn) {
      savedTargetSleepBtn.innerHTML = showSleepSavedBtn
        ? '<span class="dashboard-tonight-saved-target-ico" aria-hidden="true">🎯</span><span class="dashboard-tonight-saved-target-time">' +
          formatTime(base.savedTargetSleep) +
          '</span>'
        : '';
      savedTargetWakeBtn.innerHTML = showWakeSavedBtn
        ? '<span class="dashboard-tonight-saved-target-ico" aria-hidden="true">🎯</span><span class="dashboard-tonight-saved-target-time">' +
          formatTime(base.savedTargetWake) +
          '</span>'
        : '';
      savedTargetSleepBtn.classList.toggle('dashboard-tonight-saved-target-btn--hidden', !showSleepSavedBtn);
      savedTargetWakeBtn.classList.toggle('dashboard-tonight-saved-target-btn--hidden', !showWakeSavedBtn);
      savedTargetSleepBtn.disabled = !canTapTargets;
      savedTargetWakeBtn.disabled = !canTapTargets;
      savedTargetSleepBtn.classList.toggle('dashboard-tonight-saved-target-btn--dim', !canTapTargets && showSleepSavedBtn);
      savedTargetWakeBtn.classList.toggle('dashboard-tonight-saved-target-btn--dim', !canTapTargets && showWakeSavedBtn);
    }

    knobActionsSleep.classList.toggle('dashboard-tonight-knob-actions--visible', sleepMergeDirty);
    knobActionsWake.classList.toggle('dashboard-tonight-knob-actions--visible', wakeMergeDirty);
    if (sleepMergeDirty) knobActionsSleep.removeAttribute('inert');
    else knobActionsSleep.setAttribute('inert', '');
    if (wakeMergeDirty) knobActionsWake.removeAttribute('inert');
    else knobActionsWake.setAttribute('inert', '');
    sleepUndoBtn.disabled = !sleepMergeDirty;
    wakeUndoBtn.disabled = !wakeMergeDirty;

    sleepThumbPack.classList.toggle('dashboard-tonight-adjust-thumb-pack--dirty', sleepMergeDirty);
    wakeThumbPack.classList.toggle('dashboard-tonight-adjust-thumb-pack--dirty', wakeMergeDirty);
    sleepMinusBtn.disabled = !sleepMergeDirty || !previewPoleMinuteChange('sleep', -1);
    sleepPlusBtn.disabled = !sleepMergeDirty || !previewPoleMinuteChange('sleep', 1);
    wakeMinusBtn.disabled = !wakeMergeDirty || !previewPoleMinuteChange('wake', -1);
    wakePlusBtn.disabled = !wakeMergeDirty || !previewPoleMinuteChange('wake', 1);

    sleepSaveGuidedBtn.hidden = sleepGuidanceOn;
    wakeSaveGuidedBtn.hidden = wakeGuidanceOn;
    if (sleepGuidanceOn) sleepSaveGuidedBtn.setAttribute('inert', '');
    else sleepSaveGuidedBtn.removeAttribute('inert');
    if (wakeGuidanceOn) wakeSaveGuidedBtn.setAttribute('inert', '');
    else wakeSaveGuidedBtn.removeAttribute('inert');

    updateTonightPaceArrowIndicator(
      paceArrowsSleep,
      sleepMergeDirty,
      sleepPoleGuided,
      base.savedTargetSleep,
      state.sleepClock
    );
    updateTonightPaceArrowIndicator(
      paceArrowsWake,
      wakeMergeDirty,
      wakePoleGuided,
      base.savedTargetWake,
      state.wakeClock
    );
    syncTonightPaceArrowAnimator(base.paceId);
    syncTonightPaceButtonLabels();
    if (matrixSleepTargetBtn) matrixSleepTargetBtn.disabled = sleepMergeDirty;
    if (matrixWakeTargetBtn) matrixWakeTargetBtn.disabled = wakeMergeDirty;

    if (persistOverride && typeof setTonightProjectionAdjustment === 'function' && typeof clearTonightProjectionAdjustment === 'function') {
      if (state.isAdjusted) {
        setTonightProjectionAdjustment(state.sleepClock, state.wakeClock);
      } else {
        clearTonightProjectionAdjustment();
      }
    }

    if (typeof onChange === 'function') {
      onChange({ sleepTarget: state.sleepClock, wakeTarget: state.wakeClock, isAdjusted: state.isAdjusted });
    }
  }

  function updateFromSliders(changedSide) {
    let sleepNorm = parseInt(sleepSlider.value, 10);
    let wakeNorm = parseInt(wakeSlider.value, 10);
    if (changedSide !== 'both') {
      if (changedSide === 'sleep' && sleepNorm >= wakeNorm) {
        sleepNorm = wakeNorm - TONIGHT_ADJUST_MIN_GAP_MINUTES;
      } else if (changedSide === 'wake' && wakeNorm <= sleepNorm) {
        wakeNorm = sleepNorm + TONIGHT_ADJUST_MIN_GAP_MINUTES;
      }
    }
    const clamped = clampTonightProjectionNorms(base, sleepNorm, wakeNorm);
    state = {
      ...state,
      sleepNorm: clamped.sleepNorm,
      wakeNorm: clamped.wakeNorm,
      sleepClock: modMinutes1440(clamped.sleepNorm),
      wakeClock: modMinutes1440(clamped.wakeNorm)
    };
    state.isAdjusted = state.sleepClock !== base.committedSleep || state.wakeClock !== base.committedWake;
    updateVisualState(true);
  }

  function applyPoleMinuteDelta(pole, delta) {
    let sleepNorm = state.sleepNorm;
    let wakeNorm = state.wakeNorm;
    if (pole === 'sleep') sleepNorm += delta;
    else wakeNorm += delta;
    if (pole === 'sleep' && sleepNorm >= wakeNorm) {
      sleepNorm = wakeNorm - TONIGHT_ADJUST_MIN_GAP_MINUTES;
    } else if (pole === 'wake' && wakeNorm <= sleepNorm) {
      wakeNorm = sleepNorm + TONIGHT_ADJUST_MIN_GAP_MINUTES;
    }
    const clamped = clampTonightProjectionNorms(base, sleepNorm, wakeNorm);
    state = {
      ...state,
      sleepNorm: clamped.sleepNorm,
      wakeNorm: clamped.wakeNorm,
      sleepClock: modMinutes1440(clamped.sleepNorm),
      wakeClock: modMinutes1440(clamped.wakeNorm)
    };
    state.isAdjusted = state.sleepClock !== base.committedSleep || state.wakeClock !== base.committedWake;
    sleepSlider.value = String(state.sleepNorm);
    wakeSlider.value = String(state.wakeNorm);
    updateVisualState(true);
  }

  function getNormFromPointer(e) {
    const rect = sliderWrap.getBoundingClientRect();
    const clientX = e.touches ? e.touches[0].clientX : e.clientX;
    const frac = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    return Math.round(base.scopeStartNorm + frac * (base.scopeEndNorm - base.scopeStartNorm));
  }

  const TONIGHT_OVERLAY_THUMB_PAD_PX = 16;
  let dragging = null;
  let panDragStartNorm = 0;
  let panDragStartSleepNorm = 0;
  let panDragStartWakeNorm = 0;

  function onPointerDown(e) {
    if (e.button !== undefined && e.button !== 0) return;
    if (e.touches && e.touches.length > 1) return;
    if (e.cancelable) e.preventDefault();
    const rect = sliderWrap.getBoundingClientRect();
    const clientX = e.touches ? e.touches[0].clientX : e.clientX;
    const x = clientX - rect.left;
    const scopeSpan = base.scopeEndNorm - base.scopeStartNorm;
    let usePan = false;
    if (rect.width > 0 && scopeSpan > 0) {
      const sleepX = ((state.sleepNorm - base.scopeStartNorm) / scopeSpan) * rect.width;
      const wakeX = ((state.wakeNorm - base.scopeStartNorm) / scopeSpan) * rect.width;
      const lo = Math.min(sleepX, wakeX);
      const hi = Math.max(sleepX, wakeX);
      const innerLeft = lo + TONIGHT_OVERLAY_THUMB_PAD_PX;
      const innerRight = hi - TONIGHT_OVERLAY_THUMB_PAD_PX;
      if (innerLeft <= innerRight && x >= innerLeft && x <= innerRight) {
        usePan = true;
      }
    }
    if (usePan) {
      dragging = 'both';
      panDragStartNorm = getNormFromPointer(e);
      panDragStartSleepNorm = state.sleepNorm;
      panDragStartWakeNorm = state.wakeNorm;
      sliderOverlay.style.cursor = 'grabbing';
      return;
    }
    const norm = getNormFromPointer(e);
    const distToSleep = Math.abs(norm - state.sleepNorm);
    const distToWake = Math.abs(norm - state.wakeNorm);
    dragging = distToSleep <= distToWake ? 'sleep' : 'wake';
    if (dragging === 'sleep') {
      sleepSlider.value = String(norm);
    } else {
      wakeSlider.value = String(norm);
    }
    updateFromSliders(dragging);
  }

  function onPointerMove(e) {
    if (!dragging) return;
    if (e.cancelable) e.preventDefault();
    if (dragging === 'both') {
      const deltaNorm = getNormFromPointer(e) - panDragStartNorm;
      const nextSleep = panDragStartSleepNorm + deltaNorm;
      const nextWake = panDragStartWakeNorm + deltaNorm;
      sleepSlider.value = String(nextSleep);
      wakeSlider.value = String(nextWake);
      updateFromSliders('both');
      return;
    }
    const norm = getNormFromPointer(e);
    if (dragging === 'sleep') {
      sleepSlider.value = String(norm);
    } else {
      wakeSlider.value = String(norm);
    }
    updateFromSliders(dragging);
  }

  function onPointerUp() {
    if (dragging === 'both') {
      sliderOverlay.style.cursor = '';
    }
    dragging = null;
  }

  sleepSlider.addEventListener('input', function () {
    updateFromSliders('sleep');
  });
  wakeSlider.addEventListener('input', function () {
    updateFromSliders('wake');
  });

  function revertPoleToCommitted(pole) {
    if (typeof clearTonightProjectionAdjustment === 'function') clearTonightProjectionAdjustment();
    const sleepNorm = pole === 'sleep' ? base.committedSleepNorm : state.sleepNorm;
    const wakeNorm = pole === 'wake' ? base.committedWakeNorm : state.wakeNorm;
    const clamped = clampTonightProjectionNorms(base, sleepNorm, wakeNorm);
    state = {
      ...state,
      sleepNorm: clamped.sleepNorm,
      wakeNorm: clamped.wakeNorm,
      sleepClock: modMinutes1440(clamped.sleepNorm),
      wakeClock: modMinutes1440(clamped.wakeNorm)
    };
    state.isAdjusted = state.sleepClock !== base.committedSleep || state.wakeClock !== base.committedWake;
    updateVisualState(true);
  }

  function saveTonightDirtyAdjustments(mode) {
    const sleepMergeDirty = modMinutes1440(state.sleepClock) !== modMinutes1440(base.committedSleep);
    const wakeMergeDirty = modMinutes1440(state.wakeClock) !== modMinutes1440(base.committedWake);
    if (!sleepMergeDirty && !wakeMergeDirty) return;
    const prevSleepG =
      typeof getTonightGuidanceSleepEnabled === 'function' ? getTonightGuidanceSleepEnabled() : false;
    const prevWakeG =
      typeof getTonightGuidanceWakeEnabled === 'function' ? getTonightGuidanceWakeEnabled() : false;
    if (mode === 'enable') {
      if (sleepMergeDirty && typeof setTonightGuidanceSleepEnabled === 'function') setTonightGuidanceSleepEnabled(true);
      if (wakeMergeDirty && typeof setTonightGuidanceWakeEnabled === 'function') setTonightGuidanceWakeEnabled(true);
    }
    runTonightMergeSave(sleepMergeDirty, wakeMergeDirty);
    if (mode === 'preserve') {
      if (sleepMergeDirty && typeof setTonightGuidanceSleepEnabled === 'function') setTonightGuidanceSleepEnabled(prevSleepG);
      if (wakeMergeDirty && typeof setTonightGuidanceWakeEnabled === 'function') setTonightGuidanceWakeEnabled(prevWakeG);
    }
    requestAnimationFrame(function () {
      updateVisualState(false);
    });
    sleepSlider.focus();
  }

  function refreshAfterTonightStorageChange() {
    if (typeof clearTonightProjectionAdjustment === 'function') clearTonightProjectionAdjustment();
    base = getTonightProjectionBaseState(recentAverages);
    state = getTonightProjectionState(recentAverages);
    applySliderBoundsFromBase();
    updateVisualState(false);
  }

  function performClearPole(pole) {
    if (pole === 'sleep' && typeof clearTonightTargetPole === 'function') clearTonightTargetPole('sleep');
    else if (pole === 'wake' && typeof clearTonightTargetPole === 'function') clearTonightTargetPole('wake');
    refreshAfterTonightStorageChange();
    showAppToast(tdT('dashboard.tonight.toastCleared', 'Tonight target cleared'));
  }

  function hideAllDialogActions() {
    dlgClearYes.hidden = true;
    if (clearTargetDialogInner) clearTargetDialogInner.classList.remove('dashboard-tonight-clear-target-dialog-inner--save-menu');
  }

  function openTonightClearPoleDialog(pole) {
    pendingConfirmKind = 'clearPole';
    pendingClearPole = pole;
    hideAllDialogActions();
    confirmDialogSkp.hidden = true;
    confirmDialogSkp.innerHTML = '';
    while (confirmDialogTitle.firstChild) confirmDialogTitle.removeChild(confirmDialogTitle.firstChild);
    const lead = tdT('dashboard.tonight.clearPoleLead', 'Clear your ');
    confirmDialogTitle.appendChild(document.createTextNode(lead));
    const skpSpan = document.createElement('span');
    skpSpan.className = pole === 'sleep' ? 'proj-keyword proj-sleep' : 'proj-keyword proj-wake';
    skpSpan.textContent =
      pole === 'sleep' ? tdT('dashboard.tonight.sleepTargetSkp', '🌙 Sleep') : tdT('dashboard.tonight.wakeTargetSkp', '🌅 Wake');
    confirmDialogTitle.appendChild(skpSpan);
    confirmDialogTitle.appendChild(document.createTextNode(tdT('dashboard.tonight.clearPoleTrail', ' target?')));
    dlgClearYes.hidden = false;
    dlgClearYes.textContent = tdT('dashboard.tonight.clearTargetYesShort', 'Yes, clear my target');
    clearTargetCancel.textContent = tdT('dashboard.tonight.clearLeaveSingle', 'No, leave my target');
    clearTargetDialog.removeAttribute('aria-label');
    clearTargetDialog.setAttribute('aria-labelledby', 'dashboard-tonight-confirm-dialog-title');
    clearTargetDialog.showModal();
  }

  clearTargetDialog.addEventListener('close', function () {
    pendingConfirmKind = null;
    pendingClearPole = null;
    clearTargetDialog.removeAttribute('aria-label');
    clearTargetDialog.setAttribute('aria-labelledby', 'dashboard-tonight-confirm-dialog-title');
  });

  function finishTonightSave(toastKey, toastFallback) {
    refreshAfterTonightStorageChange();
    showAppToast(tdT(toastKey, toastFallback));
  }

  function runTonightMergeSave(sleepPole, wakePole) {
    const partial = {};
    if (sleepPole) partial.sleep = state.sleepClock;
    if (wakePole) partial.wake = state.wakeClock;
    if (typeof mergeTonightTargetWindow === 'function') {
      mergeTonightTargetWindow(partial);
    } else if (typeof setTonightTargetWindow === 'function' && sleepPole && wakePole) {
      setTonightTargetWindow(state.sleepClock, state.wakeClock);
    }
    const hadTarget = base.hasSavedTonightTarget;
    const isUpdate = hadTarget && (sleepPole || wakePole);
    finishTonightSave(
      isUpdate ? 'dashboard.tonight.toastUpdated' : 'dashboard.tonight.toastSaved',
      isUpdate ? 'Tonight target updated' : 'Tonight target saved'
    );
  }

  dlgClearYes.addEventListener('click', function () {
    if (pendingConfirmKind !== 'clearPole' || !pendingClearPole) return;
    const pole = pendingClearPole;
    performClearPole(pole);
    clearTargetDialog.close();
    if (pole === 'sleep' && savedTargetSleepBtn) savedTargetSleepBtn.focus();
    else if (savedTargetWakeBtn) savedTargetWakeBtn.focus();
  });

  clearTargetCancel.addEventListener('click', function () {
    clearTargetDialog.close();
  });

  function bindTargetClearClick(btn, pole) {
    function tryOpenClear(e) {
      if (state.isAdjusted) return;
      if (pole === 'sleep' && base.savedTargetSleep == null) return;
      if (pole === 'wake' && base.savedTargetWake == null) return;
      if (e.type === 'keydown') e.preventDefault();
      if (targetEditor) openTonightTargetEditor(pole, false);
      else openTonightClearPoleDialog(pole);
    }
    btn.addEventListener('click', tryOpenClear);
    btn.addEventListener('keydown', function (e) {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      tryOpenClear(e);
    });
  }
  if (!savedTargetSleepBtn.dataset.tonightClearClickBound) {
    savedTargetSleepBtn.dataset.tonightClearClickBound = '1';
    bindTargetClearClick(savedTargetSleepBtn, 'sleep');
  }
  if (!savedTargetWakeBtn.dataset.tonightClearClickBound) {
    savedTargetWakeBtn.dataset.tonightClearClickBound = '1';
    bindTargetClearClick(savedTargetWakeBtn, 'wake');
  }

  sleepSaveTargetBtn.addEventListener('click', function () {
    saveTonightDirtyAdjustments('preserve');
  });
  sleepSaveTargetBtn.addEventListener('keydown', function (e) {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    e.preventDefault();
    saveTonightDirtyAdjustments('preserve');
  });
  sleepSaveGuidedBtn.addEventListener('click', function () {
    if (typeof getTonightGuidanceSleepEnabled === 'function' && getTonightGuidanceSleepEnabled()) return;
    saveTonightDirtyAdjustments('enable');
  });
  sleepSaveGuidedBtn.addEventListener('keydown', function (e) {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    e.preventDefault();
    if (typeof getTonightGuidanceSleepEnabled === 'function' && getTonightGuidanceSleepEnabled()) return;
    saveTonightDirtyAdjustments('enable');
  });
  sleepUndoBtn.addEventListener('click', function () {
    revertPoleToCommitted('sleep');
  });
  sleepUndoBtn.addEventListener('keydown', function (e) {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    e.preventDefault();
    revertPoleToCommitted('sleep');
  });
  wakeSaveTargetBtn.addEventListener('click', function () {
    saveTonightDirtyAdjustments('preserve');
  });
  wakeSaveTargetBtn.addEventListener('keydown', function (e) {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    e.preventDefault();
    saveTonightDirtyAdjustments('preserve');
  });
  wakeSaveGuidedBtn.addEventListener('click', function () {
    if (typeof getTonightGuidanceWakeEnabled === 'function' && getTonightGuidanceWakeEnabled()) return;
    saveTonightDirtyAdjustments('enable');
  });
  wakeSaveGuidedBtn.addEventListener('keydown', function (e) {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    e.preventDefault();
    if (typeof getTonightGuidanceWakeEnabled === 'function' && getTonightGuidanceWakeEnabled()) return;
    saveTonightDirtyAdjustments('enable');
  });
  wakeUndoBtn.addEventListener('click', function () {
    revertPoleToCommitted('wake');
  });
  wakeUndoBtn.addEventListener('keydown', function (e) {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    e.preventDefault();
    revertPoleToCommitted('wake');
  });

  // --- Shared: refresh after a storage change while keeping an unsaved drag on the other pole ---
  function refreshTonightKeepingDrag() {
    const keepSleep =
      modMinutes1440(state.sleepClock) !== modMinutes1440(base.committedSleep) ? state.sleepClock : null;
    const keepWake =
      modMinutes1440(state.wakeClock) !== modMinutes1440(base.committedWake) ? state.wakeClock : null;
    if (typeof clearTonightProjectionAdjustment === 'function') clearTonightProjectionAdjustment();
    base = getTonightProjectionBaseState(recentAverages);
    if ((keepSleep != null || keepWake != null) && typeof setTonightProjectionAdjustment === 'function') {
      setTonightProjectionAdjustment(
        Math.round(keepSleep != null ? keepSleep : base.committedSleep),
        Math.round(keepWake != null ? keepWake : base.committedWake)
      );
      base = getTonightProjectionBaseState(recentAverages);
    }
    state = getTonightProjectionState(recentAverages);
    applySliderBoundsFromBase();
    updateVisualState(false);
  }

  const TONIGHT_PACE_NAME_FALLBACK = { gentle: 'Gentle', normal: 'Even', steady: 'Steady' };

  function tonightPaceName(paceId) {
    return tdT('dashboard.tonight.pace.name.' + paceId, TONIGHT_PACE_NAME_FALLBACK[paceId] || paceId);
  }

  function tonightPaceCapMinutes(paceId) {
    const caps =
      typeof TONIGHT_GUIDANCE_PACE_MAX_MINUTES !== 'undefined'
        ? TONIGHT_GUIDANCE_PACE_MAX_MINUTES
        : { gentle: 6, normal: 10, steady: 15 };
    const n = caps[paceId];
    return Number.isFinite(n) ? n : 10;
  }

  /**
   * Guided clock time a pole would get tonight at `paceId` (same step rule as resolveTonightScheduledWindow).
   * `targetMinutes` defaults to the saved target for that pole. Null when there is no target.
   */
  function previewTonightGuidedClock(pole, paceId, targetMinutes) {
    const avg = pole === 'sleep' ? base.avgSleepStart : base.avgSleepEnd;
    const target =
      targetMinutes != null ? targetMinutes : pole === 'sleep' ? base.savedTargetSleep : base.savedTargetWake;
    if (target == null || typeof shortestSignedClockDelta !== 'function') return null;
    const cap = tonightPaceCapMinutes(paceId);
    const d = shortestSignedClockDelta(avg, target);
    return modMinutes1440(avg + Math.max(-cap, Math.min(cap, d)));
  }

  function syncTonightPaceButtonLabels() {
    const label = tonightInterpolateTemplate(
      tdT('dashboard.tonight.pace.buttonAria', 'Guided pace: {pace}. Tap to change.'),
      { pace: tonightPaceName(base.paceId || 'gentle') }
    );
    [paceArrowsSleep, paceArrowsWake].forEach(function (btn) {
      if (!btn) return;
      btn.setAttribute('aria-label', label);
      btn.setAttribute('title', label);
    });
  }

  // --- Pace dialog (opened from the pace arrows) ---
  /** @type {'sleep'|'wake'|null} */
  let paceDialogPole = null;
  let paceMiniStops = [];

  function stopTonightPaceMiniAnimators() {
    for (let i = 0; i < paceMiniStops.length; i++) paceMiniStops[i]();
    paceMiniStops = [];
  }

  function startTonightPaceMiniAnimators() {
    stopTonightPaceMiniAnimators();
    if (!paceOptionsWrap) return;
    const reduceMotion =
      typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const options = paceOptionsWrap.querySelectorAll('.dashboard-tonight-pace-option');
    options.forEach(function (opt, optIdx) {
      const arrows = opt.querySelectorAll('.dashboard-tonight-pace-arrow');
      if (reduceMotion) {
        // Still frame: one, two or three arrows lit.
        for (let i = 0; i < arrows.length; i++) {
          arrows[i].style.opacity = String(i <= optIdx ? TONIGHT_PACE_ARROW_PEAK : TONIGHT_PACE_ARROW_OFF);
        }
        return;
      }
      const frames = TONIGHT_PACE_FRAMES[opt.getAttribute('data-pace')] || TONIGHT_PACE_FRAMES.gentle;
      let idx = 0;
      let timer = null;
      (function tick() {
        const frame = frames[idx % frames.length];
        for (let i = 0; i < arrows.length && i < frame.states.length; i++) {
          arrows[i].style.opacity = String(frame.states[i]);
        }
        idx++;
        timer = setTimeout(tick, frame.hold);
      })();
      paceMiniStops.push(function () {
        if (timer) clearTimeout(timer);
        timer = null;
      });
    });
  }

  function fillTonightPaceDialog(pole) {
    const current = base.paceId || 'gentle';
    const guidedPoles = [];
    if (base.guidanceSleepActive && base.savedTargetSleep != null) guidedPoles.push('sleep');
    if (base.guidanceWakeActive && base.savedTargetWake != null) guidedPoles.push('wake');
    paceOptionsWrap.querySelectorAll('.dashboard-tonight-pace-option').forEach(function (opt) {
      const id = opt.getAttribute('data-pace');
      const isCurrent = id === current;
      opt.setAttribute('aria-pressed', isCurrent ? 'true' : 'false');
      opt.classList.toggle('dashboard-tonight-pace-option--current', isCurrent);
      const rate = opt.querySelector('.dashboard-tonight-pace-option-rate');
      if (rate) {
        rate.textContent = tonightInterpolateTemplate(
          tdT('dashboard.tonight.pace.perNight', 'up to {n} min a night'),
          { n: tonightPaceCapMinutes(id) }
        );
      }
      const preview = opt.querySelector('.dashboard-tonight-pace-option-preview');
      if (preview) {
        preview.textContent = '';
        guidedPoles.forEach(function (p) {
          const m = previewTonightGuidedClock(p, id, null);
          if (m == null) return;
          const chip = document.createElement('span');
          chip.className = 'proj-keyword ' + (p === 'sleep' ? 'proj-sleep' : 'proj-wake');
          chip.textContent = (p === 'sleep' ? '🌙 ' : '🌅 ') + formatTime(m);
          preview.appendChild(chip);
        });
      }
    });
    paceOffBtn.textContent =
      pole === 'sleep'
        ? tdT('dashboard.tonight.pace.offSleep', 'Turn off sleep guidance')
        : tdT('dashboard.tonight.pace.offWake', 'Turn off wake guidance');
    const invoker = pole === 'sleep' ? paceArrowsSleep : paceArrowsWake;
    paceDialog.classList.toggle(
      'dashboard-tonight-pace-dialog--earlier',
      Boolean(invoker && invoker.classList.contains('dashboard-tonight-pace-arrows--earlier'))
    );
    paceDialog.classList.toggle('dashboard-tonight-pace-dialog--wake', pole === 'wake');
  }

  /** Anchor the dialog under (or above) the arrows it was opened from. Page coordinates, so it scrolls with the page. */
  function positionTonightPaceDialog(invoker) {
    const r = invoker.getBoundingClientRect();
    const vw = document.documentElement.clientWidth || window.innerWidth;
    const vh = window.innerHeight;
    const w = Math.min(300, vw - 24);
    paceDialog.style.width = w + 'px';
    const h = paceDialog.getBoundingClientRect().height;
    let left = r.left + r.width / 2 - w / 2;
    left = Math.max(12, Math.min(vw - 12 - w, left));
    let top = r.bottom + 10;
    if (top + h > vh - 8 && r.top - 10 - h >= 8) top = r.top - 10 - h;
    paceDialog.style.left = Math.round(left + window.scrollX) + 'px';
    paceDialog.style.top = Math.round(top + window.scrollY) + 'px';
  }

  function openTonightPaceDialog(pole) {
    if (!paceDialog || !paceOptionsWrap || !paceOffBtn || paceDialog.open) return;
    const invoker = pole === 'sleep' ? paceArrowsSleep : paceArrowsWake;
    if (!invoker) return;
    paceDialogPole = pole;
    fillTonightPaceDialog(pole);
    paceDialog.showModal();
    positionTonightPaceDialog(invoker);
    invoker.setAttribute('aria-expanded', 'true');
    startTonightPaceMiniAnimators();
    const currentOpt = paceOptionsWrap.querySelector('.dashboard-tonight-pace-option--current');
    if (currentOpt) currentOpt.focus();
  }

  function closeOnBackdropClick(dialog) {
    dialog.addEventListener('click', function (e) {
      if (e.target === dialog) dialog.close();
    });
  }

  if (paceDialog && paceOptionsWrap && paceOffBtn) {
    [paceArrowsSleep, paceArrowsWake].forEach(function (btn) {
      if (!btn) return;
      btn.addEventListener('click', function () {
        openTonightPaceDialog(btn.getAttribute('data-pole') === 'wake' ? 'wake' : 'sleep');
      });
    });
    closeOnBackdropClick(paceDialog);
    paceDialog.addEventListener('close', function () {
      stopTonightPaceMiniAnimators();
      if (paceArrowsSleep) paceArrowsSleep.setAttribute('aria-expanded', 'false');
      if (paceArrowsWake) paceArrowsWake.setAttribute('aria-expanded', 'false');
      paceDialogPole = null;
    });
    paceOptionsWrap.addEventListener('click', function (e) {
      const opt = e.target.closest('.dashboard-tonight-pace-option');
      if (!opt) return;
      const id = opt.getAttribute('data-pace');
      const changed = id !== (base.paceId || 'gentle');
      paceDialog.close();
      if (!changed || typeof setTonightGuidancePaceId !== 'function') return;
      setTonightGuidancePaceId(id);
      refreshTonightKeepingDrag();
      showAppToast(
        tonightInterpolateTemplate(tdT('dashboard.tonight.pace.toastSet', 'Pace set to {pace}'), {
          pace: tonightPaceName(id)
        })
      );
    });
    paceOffBtn.addEventListener('click', function () {
      const pole = paceDialogPole;
      paceDialog.close();
      if (pole === 'sleep' && typeof setTonightGuidanceSleepEnabled === 'function') {
        setTonightGuidanceSleepEnabled(false);
      } else if (pole === 'wake' && typeof setTonightGuidanceWakeEnabled === 'function') {
        setTonightGuidanceWakeEnabled(false);
      } else {
        return;
      }
      refreshTonightKeepingDrag();
      showAppToast(
        pole === 'sleep'
          ? tdT('dashboard.tonight.pace.toastOffSleep', 'Sleep guidance off. Using your full target.')
          : tdT('dashboard.tonight.pace.toastOffWake', 'Wake guidance off. Using your full target.')
      );
    });
  }

  // --- Target editor (🎯 marker above the bar, or a Target cell in the matrix) ---
  /** @type {'sleep'|'wake'|null} */
  let editorPole = null;
  let editorMinutes = 0;
  let editorIsNew = false;
  let editorHoldDelay = null;
  let editorHoldRepeat = null;
  const TONIGHT_EDITOR_HOLD_DELAY_MS = 400;
  const TONIGHT_EDITOR_HOLD_REPEAT_MS = 70;

  function editorSavedMinutes() {
    return editorPole === 'sleep' ? base.savedTargetSleep : base.savedTargetWake;
  }

  function editorPoleGuidanceOn() {
    return editorPole === 'sleep' ? Boolean(base.guidanceSleepEnabled) : Boolean(base.guidanceWakeEnabled);
  }

  function syncTonightTargetEditor() {
    if (!targetEditor || !editorPole) return;
    editorTimeBtn.textContent = formatTime(editorMinutes);
    const hh = String(Math.floor(editorMinutes / 60)).padStart(2, '0');
    const mm = String(editorMinutes % 60).padStart(2, '0');
    if (editorNative.value !== hh + ':' + mm) editorNative.value = hh + ':' + mm;
    const saved = editorSavedMinutes();
    const other = editorPole === 'sleep' ? base.savedTargetWake : base.savedTargetSleep;
    // A sleep target and a wake target cannot be the same minute.
    const clash = other != null && modMinutes1440(other) === editorMinutes;
    const wantGuidance = editorGuidanceCb.checked;
    const unchanged =
      !editorIsNew && saved != null && modMinutes1440(saved) === editorMinutes && wantGuidance === editorPoleGuidanceOn();
    editorSaveBtn.disabled = clash || unchanged;
    const tonightClock = wantGuidance
      ? previewTonightGuidedClock(editorPole, base.paceId || 'gentle', editorMinutes)
      : editorMinutes;
    if (wantGuidance && tonightClock != null && tonightClock !== editorMinutes) {
      editorPreview.textContent = tonightInterpolateTemplate(
        tdT('dashboard.tonight.targetEdit.previewGuided', 'Tonight: {time}, easing toward {target} at {pace} pace.'),
        { time: formatTime(tonightClock), target: formatTime(editorMinutes), pace: tonightPaceName(base.paceId || 'gentle') }
      );
    } else {
      editorPreview.textContent = tonightInterpolateTemplate(
        tdT('dashboard.tonight.targetEdit.previewDirect', 'Tonight: {time}.'),
        { time: formatTime(editorMinutes) }
      );
    }
  }

  function stepTonightTargetEditor(delta) {
    editorMinutes = modMinutes1440(editorMinutes + delta);
    syncTonightTargetEditor();
  }

  function stopTonightEditorHold() {
    if (editorHoldDelay) clearTimeout(editorHoldDelay);
    if (editorHoldRepeat) clearInterval(editorHoldRepeat);
    editorHoldDelay = null;
    editorHoldRepeat = null;
  }

  function bindTonightEditorStep(btn, delta) {
    btn.addEventListener('pointerdown', function (e) {
      if (e.button !== undefined && e.button !== 0) return;
      stopTonightEditorHold();
      stepTonightTargetEditor(delta);
      editorHoldDelay = setTimeout(function () {
        editorHoldRepeat = setInterval(function () {
          stepTonightTargetEditor(delta);
        }, TONIGHT_EDITOR_HOLD_REPEAT_MS);
      }, TONIGHT_EDITOR_HOLD_DELAY_MS);
    });
    // No blur here: pressing one arrow blurs the other, which would cancel the hold that just started.
    ['pointerup', 'pointerleave', 'pointercancel'].forEach(function (type) {
      btn.addEventListener(type, stopTonightEditorHold);
    });
    btn.addEventListener('contextmenu', function (e) {
      e.preventDefault();
    });
    // Keyboard activation (pointer presses are handled on pointerdown above).
    btn.addEventListener('click', function (e) {
      if (e.detail === 0) stepTonightTargetEditor(delta);
    });
  }

  function openTonightNativeTimePicker() {
    try {
      if (typeof editorNative.showPicker === 'function') {
        editorNative.showPicker();
        return;
      }
    } catch (_) {
      /* fall through */
    }
    try {
      editorNative.focus();
      editorNative.click();
    } catch (_) {
      /* ignore */
    }
  }

  /**
   * @param {'sleep'|'wake'} pole
   * @param {boolean} openPicker open the device time picker straight away (matrix taps)
   */
  function openTonightTargetEditor(pole, openPicker) {
    if (!targetEditor || targetEditor.open) return;
    editorPole = pole;
    const saved = editorSavedMinutes();
    editorIsNew = saved == null;
    const start = saved != null ? saved : pole === 'sleep' ? state.sleepClock : state.wakeClock;
    editorMinutes = modMinutes1440(Math.round(start));
    editorGuidanceCb.checked = editorPoleGuidanceOn();
    while (editorTitle.firstChild) editorTitle.removeChild(editorTitle.firstChild);
    const skp = document.createElement('span');
    skp.className = pole === 'sleep' ? 'proj-keyword proj-sleep' : 'proj-keyword proj-wake';
    skp.textContent =
      pole === 'sleep' ? tdT('dashboard.tonight.sleepTargetSkp', '🌙 Sleep') : tdT('dashboard.tonight.wakeTargetSkp', '🌅 Wake');
    editorTitle.appendChild(skp);
    editorTitle.appendChild(document.createTextNode(tdT('dashboard.tonight.targetEdit.titleTrail', ' target')));
    editorTimeBtn.setAttribute('aria-label', tdT('dashboard.tonight.targetEdit.timeAria', 'Target time. Opens the time picker.'));
    editorSaveBtn.textContent = editorIsNew
      ? tdT('dashboard.tonight.targetEdit.saveNew', 'Set target')
      : tdT('dashboard.tonight.targetEdit.save', 'Save target');
    editorClearBtn.hidden = editorIsNew;
    syncTonightTargetEditor();
    targetEditor.showModal();
    if (openPicker) openTonightNativeTimePicker();
  }

  if (targetEditor) {
    bindTonightEditorStep(editorMinusBtn, -1);
    bindTonightEditorStep(editorPlusBtn, 1);
    closeOnBackdropClick(targetEditor);
    editorTimeBtn.addEventListener('click', openTonightNativeTimePicker);
    editorTimeBtn.addEventListener('keydown', function (e) {
      if (e.key === 'ArrowUp' || e.key === 'ArrowRight') {
        e.preventDefault();
        stepTonightTargetEditor(1);
      } else if (e.key === 'ArrowDown' || e.key === 'ArrowLeft') {
        e.preventDefault();
        stepTonightTargetEditor(-1);
      }
    });
    function onEditorNativeInput() {
      const m = /^(\d{1,2}):(\d{2})/.exec(editorNative.value || '');
      if (!m) return;
      const mins = Number(m[1]) * 60 + Number(m[2]);
      if (!Number.isFinite(mins) || mins < 0 || mins > 1439) return;
      editorMinutes = mins;
      syncTonightTargetEditor();
    }
    editorNative.addEventListener('input', onEditorNativeInput);
    editorNative.addEventListener('change', onEditorNativeInput);
    editorGuidanceCb.addEventListener('change', syncTonightTargetEditor);
    editorCancelBtn.addEventListener('click', function () {
      targetEditor.close();
    });
    editorClearBtn.addEventListener('click', function () {
      const pole = editorPole;
      targetEditor.close();
      if (pole) openTonightClearPoleDialog(pole);
    });
    editorSaveBtn.addEventListener('click', function () {
      const pole = editorPole;
      if (!pole || editorSaveBtn.disabled || typeof mergeTonightTargetWindow !== 'function') return;
      const wasNew = editorIsNew;
      const wantGuidance = editorGuidanceCb.checked;
      const hadGuidance = editorPoleGuidanceOn();
      const partial = {};
      partial[pole] = editorMinutes;
      mergeTonightTargetWindow(partial);
      if (wantGuidance !== hadGuidance) {
        if (pole === 'sleep' && typeof setTonightGuidanceSleepEnabled === 'function') setTonightGuidanceSleepEnabled(wantGuidance);
        if (pole === 'wake' && typeof setTonightGuidanceWakeEnabled === 'function') setTonightGuidanceWakeEnabled(wantGuidance);
      }
      targetEditor.close();
      refreshTonightKeepingDrag();
      showAppToast(
        wasNew
          ? tdT('dashboard.tonight.toastSaved', 'Tonight target saved')
          : tdT('dashboard.tonight.toastUpdated', 'Tonight target updated')
      );
    });
    targetEditor.addEventListener('close', function () {
      stopTonightEditorHold();
      editorPole = null;
    });
    [matrixSleepTargetBtn, matrixWakeTargetBtn].forEach(function (btn) {
      if (!btn) return;
      btn.addEventListener('click', function () {
        openTonightTargetEditor(btn.getAttribute('data-pole') === 'wake' ? 'wake' : 'sleep', true);
      });
    });
  }

  function bindMinuteStep(btn, pole, delta) {
    btn.addEventListener('mousedown', function (e) {
      e.stopPropagation();
    });
    btn.addEventListener('click', function () {
      const mergeDirty =
        pole === 'sleep'
          ? modMinutes1440(state.sleepClock) !== modMinutes1440(base.committedSleep)
          : modMinutes1440(state.wakeClock) !== modMinutes1440(base.committedWake);
      if (!mergeDirty) return;
      applyPoleMinuteDelta(pole, delta);
    });
  }
  bindMinuteStep(sleepMinusBtn, 'sleep', -1);
  bindMinuteStep(sleepPlusBtn, 'sleep', 1);
  bindMinuteStep(wakeMinusBtn, 'wake', -1);
  bindMinuteStep(wakePlusBtn, 'wake', 1);

  sliderOverlay.addEventListener('mousedown', onPointerDown);
  var tonightPointerTouchStartOpts = { passive: false };
  sliderOverlay.addEventListener('touchstart', onPointerDown, tonightPointerTouchStartOpts);
  document.addEventListener('mousemove', onPointerMove);
  var tonightPointerTouchMoveOpts = { passive: false };
  document.addEventListener('touchmove', onPointerMove, tonightPointerTouchMoveOpts);
  document.addEventListener('mouseup', onPointerUp);
  document.addEventListener('touchend', onPointerUp);
  document.addEventListener('touchcancel', onPointerUp);

  let tonightEstimatedSleepTimer = null;
  function clearTonightEstimatedSleepTimer() {
    if (tonightEstimatedSleepTimer) {
      clearInterval(tonightEstimatedSleepTimer);
      tonightEstimatedSleepTimer = null;
    }
  }
  function onTonightEstimatedSleepTick() {
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
    updateVisualState(false);
  }
  clearTonightEstimatedSleepTimer();
  tonightEstimatedSleepTimer = setInterval(onTonightEstimatedSleepTick, 60000);

  function onTonightVisibilityChange() {
    if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
      updateVisualState(false);
    }
  }
  document.addEventListener('visibilitychange', onTonightVisibilityChange);

  /** Re-run the panel render (e.g. after the dashboard fetches tonight's draft). */
  window.__dashboardTonightAdjusterRefresh = function () {
    updateVisualState(false);
  };

  window.__dashboardTonightAdjusterTeardown = function () {
    window.__dashboardTonightAdjusterRefresh = null;
    document.removeEventListener('visibilitychange', onTonightVisibilityChange);
    clearTonightEstimatedSleepTimer();
    stopTonightPaceArrowAnimator();
    stopTonightPaceMiniAnimators();
    stopTonightEditorHold();
    document.removeEventListener('mousemove', onPointerMove);
    document.removeEventListener('touchmove', onPointerMove, tonightPointerTouchMoveOpts);
    document.removeEventListener('mouseup', onPointerUp);
    document.removeEventListener('touchend', onPointerUp);
    document.removeEventListener('touchcancel', onPointerUp);
    sliderOverlay.removeEventListener('mousedown', onPointerDown);
    sliderOverlay.removeEventListener('touchstart', onPointerDown, tonightPointerTouchStartOpts);
    onPointerUp();
  };

  applySliderBoundsFromBase();
  updateVisualState(false);
  requestAnimationFrame(function () {
    updateVisualState(false);
  });
}

// Render dashboard content: projection, recent average, lifetime average, recent nightlies (timeline rows), sleep quality history.
// Used by dashboard.html; kept here to share calculation/render helpers.
/** t() with `{name}` placeholders. */
function recentStatsT(key, fallback, vars) {
  let s = typeof t === 'function' ? t(key, fallback) : fallback;
  if (vars) {
    Object.keys(vars).forEach(function (k) {
      s = s.split('{' + k + '}').join(String(vars[k]));
    });
  }
  return s;
}

const RECENT_STATS_LABELS = {
  bed: { key: 'dashboard.recentStats.bed', en: 'Bed', emoji: '🛏️' },
  asleep: { key: 'dashboard.recentStats.asleep', en: 'Asleep', emoji: '😴' },
  wake: { key: 'dashboard.recentStats.wake', en: 'Wake', emoji: '🌅' },
  totalSleep: { key: 'dashboard.recentStats.totalSleep', en: 'Total sleep', emoji: '💤' },
  sleepLag: { key: 'dashboard.recentStats.sleepLag', en: 'Sleep lag', emoji: '🛌' },
  wakeLag: { key: 'dashboard.recentStats.wakeLag', en: 'Snooze', emoji: '⏰' }
};

/** Direction words per metric kind: [increase, decrease]. */
const RECENT_STATS_DIRECTION_WORDS = {
  bed: ['later', 'earlier'],
  asleep: ['later', 'earlier'],
  wake: ['later', 'earlier'],
  totalSleep: ['more', 'less'],
  sleepLag: ['longer', 'shorter'],
  wakeLag: ['longer', 'shorter']
};

/** Status view word per tone (docs/math.md § Recent stats → Display). */
const RECENT_STATS_STATUS_WORDS = {
  stable: { key: 'dashboard.recentStats.status.stable', en: 'Stable' },
  shifted: { key: 'dashboard.recentStats.status.shifted', en: 'Shifted' },
  slight: { key: 'dashboard.recentStats.status.slight', en: 'Slightly off' },
  moderate: { key: 'dashboard.recentStats.status.moderate', en: 'Unstable' },
  severe: { key: 'dashboard.recentStats.status.severe', en: 'Very unstable' }
};

/**
 * Pulse line per tone (viewBox 0 0 48 16, baseline y = 8). Calm → one small beat; worse → more, taller beats.
 * Shifted uses the stable trace in a neutral color.
 */
const RECENT_STATS_PULSE_PATHS = {
  stable: 'M0 8 H19 L21.5 6 L24 10 L26.5 8 H48',
  slight: 'M0 8 H10 L12.5 4.5 L15 11.5 L17.5 8 H28 L30.5 4.5 L33 11.5 L35.5 8 H48',
  moderate: 'M0 8 H6 L8 3 L10.5 13 L12.5 8 H19 L21 3 L23.5 13 L25.5 8 H32 L34 3 L36.5 13 L38.5 8 H48',
  severe: 'M0 8 H3 L5 1 L7 15 L9 8 H13 L15 1 L17 15 L19 8 H23 L25 1 L27 15 L29 8 H33 L35 1 L37 15 L39 8 H43 L44.5 2 L46 14 L48 8'
};

const RECENT_STATS_VIEW_KEY = 'dashboardRecentStatsView';
const RECENT_STATS_VIEWS = ['status', 'details'];

function readRecentStatsView() {
  try {
    const v = localStorage.getItem(RECENT_STATS_VIEW_KEY);
    return RECENT_STATS_VIEWS.indexOf(v) >= 0 ? v : 'status';
  } catch (e) {
    return 'status';
  }
}

function writeRecentStatsView(view) {
  try {
    localStorage.setItem(RECENT_STATS_VIEW_KEY, view);
  } catch (e) {
    /* ignore */
  }
}

/**
 * Status view tone: severity first, then a neutral "shifted" (change in the uncolored direction), else stable.
 * 'none' when there is nothing to judge (not enough nights / all natural wakes) and no absolute floor applies.
 */
function recentStatsTone(metric) {
  if (metric.severity) return metric.severity;
  if (metric.status !== 'ok') return 'none';
  return metric.shifted ? 'shifted' : 'stable';
}

function renderRecentStatPulse(tone) {
  const path = RECENT_STATS_PULSE_PATHS[tone === 'shifted' ? 'stable' : tone];
  if (!path) return '';
  return `<svg class="recent-stat__pulse" viewBox="0 0 48 16" aria-hidden="true" focusable="false"><path pathLength="100" d="${path}"/></svg>`;
}

/** Status view: one word + pulse (pulse at the right edge), or the muted reason there is nothing to judge. */
function renderRecentStatStatus(metric) {
  const tone = recentStatsTone(metric);
  if (tone === 'none') {
    const reason =
      metric.status === 'noAlarmCurrent'
        ? recentStatsT('dashboard.recentStats.allNatural', 'all natural wakes')
        : metric.status === 'noAlarmPrevious'
          ? recentStatsT('dashboard.recentStats.allNaturalBefore', 'all natural wakes the week before')
          : recentStatsT('dashboard.recentStats.notEnough', 'not enough nights yet');
    return `<span class="recent-stat__status recent-stat__status--none"><span class="recent-stat__reason">${escapeHtmlAttr(reason)}</span></span>`;
  }
  const word = RECENT_STATS_STATUS_WORDS[tone];
  return `<span class="recent-stat__status recent-stat__status--${tone}"><span class="recent-stat__word" data-i18n="${word.key}">${word.en}</span>${renderRecentStatPulse(tone)}</span>`;
}

/** Details view pill: the change and blended % (no clock times; see docs/math.md § Recent stats). */
function renderRecentStatPill(metric) {
  let text;
  if (metric.status === 'insufficient') {
    text = recentStatsT('dashboard.recentStats.notEnough', 'not enough nights yet');
  } else if (metric.status === 'noAlarmCurrent') {
    text = recentStatsT('dashboard.recentStats.allNatural', 'all natural wakes');
  } else if (metric.status === 'noAlarmPrevious') {
    text = recentStatsT('dashboard.recentStats.allNaturalBefore', 'all natural wakes the week before');
  } else {
    // Minutes shown = difference of the two rounded averages; the % and color come from the unrounded delta.
    const shownDelta =
      metric.kind === 'clock'
        ? shortestSignedClockDelta(metric.previous, metric.current)
        : metric.current - metric.previous;
    const mins = Math.abs(shownDelta);
    const pct = recentStatsDisplayPercent(metric.percent);
    if (mins === 0) {
      text = recentStatsT('dashboard.recentStats.noChange', 'no change');
    } else {
      const words = RECENT_STATS_DIRECTION_WORDS[metric.id];
      const up = shownDelta > 0;
      const dirKey = 'dashboard.recentStats.dir.' + (up ? words[0] : words[1]);
      const dir = recentStatsT(dirKey, up ? words[0] : words[1]);
      text = recentStatsT('dashboard.recentStats.delta', '{amount} {direction} · {pct}%', {
        amount: formatDuration(mins),
        direction: dir,
        pct: pct
      });
    }
  }
  if (metric.absoluteSeverity) {
    text +=
      ' · ' +
      recentStatsT('dashboard.recentStats.underAmount', 'average under {amount}', {
        amount: formatDuration(ABS_DURATION_FLOORS_BY_SEVERITY[metric.absoluteSeverity])
      });
  }
  const sev = metric.severity || 'neutral';
  return `<span class="recent-stat__pill recent-stat__pill--${sev}">${escapeHtmlAttr(text)}</span>`;
}

/** "Less than" minutes behind each absolute short-sleep tier (for the "average under …" note). */
const ABS_DURATION_FLOORS_BY_SEVERITY = {
  slight: ABS_DURATION_SLIGHT_LT_MIN,
  moderate: ABS_DURATION_MODERATE_LT_MIN,
  severe: ABS_DURATION_SEVERE_LT_MIN
};

/**
 * One borderless line per metric: emoji + label left; status word + pulse (or the change pill) right.
 * The whole line is a button that flips every row between the Status and Change-and-% views.
 */
function renderRecentStatRow(metric, tooltip) {
  const label = RECENT_STATS_LABELS[metric.id];
  return `
    <button type="button" class="recent-stat recent-stat--${metric.id}" data-recent-stats-toggle title="${escapeHtmlAttr(tooltip)}">
      <span class="recent-stat__label"><span class="recent-stat__emoji" aria-hidden="true">${label.emoji}</span><span data-i18n="${label.key}">${label.en}</span></span>
      <span class="recent-stat__view recent-stat__view--status">${renderRecentStatStatus(metric)}</span>
      <span class="recent-stat__view recent-stat__view--details">${renderRecentStatPill(metric)}</span>
    </button>`;
}

/**
 * Stability rows for one dashboard chart (docs/math.md § Recent stats). `cmp` is one
 * computeRecentStatsComparison result shared by every group; ids pick the metrics shown under that chart.
 */
function renderRecentStatsRows(cmp, ids) {
  if (!cmp) return '';
  const view = readRecentStatsView();
  const tooltip =
    recentStatsT(
      'dashboard.recentStats.caption',
      'Last {span} days vs the {span} before · equal-weight averages · {current} / {previous} nights logged',
      { span: cmp.spanDays, current: cmp.currentCount, previous: cmp.previousCount }
    ) +
    ' · ' +
    recentStatsT('dashboard.recentStats.toggleHint', 'Click to switch between status and change');
  return `
    <div class="dashboard-recent-stats" data-recent-stats-section data-view="${view}">
      ${ids
        .map(function (id) {
          return renderRecentStatRow(cmp.metrics[id], tooltip);
        })
        .join('')}
    </div>`;
}

/** Row click flips data-view on every stability group in place (both views are rendered); remembered in localStorage. */
function bindDashboardRecentStatsViewToggle(root, signal) {
  if (!root) return;
  root.addEventListener(
    'click',
    function (e) {
      const btn = e.target && e.target.closest ? e.target.closest('[data-recent-stats-toggle]') : null;
      if (!btn || !root.contains(btn)) return;
      const view = readRecentStatsView() === 'details' ? 'status' : 'details';
      writeRecentStatsView(view);
      root.querySelectorAll('[data-recent-stats-section]').forEach(function (section) {
        section.setAttribute('data-view', view);
      });
    },
    signal ? { signal: signal } : undefined
  );
}

function renderDashboardContent(days) {
  const quickActionsHtml = renderQuickActionsSection();

  if (!days || days.length === 0) {
    return `
    <div class="dashboard-content">
      ${quickActionsHtml}
      <p class="dashboard-empty-msg" data-i18n="dashboard.emptyLearning">🌱 Learning: log your first night</p>
    </div>`;
  }

  const recentAverages = computeRecentAverages(days);
  const flagMap = buildFlagCountMap(days);
  const latestDataDate = getLatestDataDate(days);
  const calendarBlockOnly = renderCalendarCurrentMonthOnlyBlock(flagMap, latestDataDate);
  const recentStats = computeRecentStatsComparison(days);

  const recentNightsCount = Math.min(3, days.length);
  const recentNightsHtml = recentNightsCount > 0
    ? `
    <section class="dashboard-past-nights">
      <div class="week-days">
        ${Array.from({ length: recentNightsCount }, (_, i) => renderDay(days[i], days, i, { showTicks: true, dateHref: restoreMpaHref('tab.timeline') })).join('')}
      </div>
    </section>
    `
    : '';

  const sevenDaySectionHtml = `
    <div class="dashboard-7d-row">
      <div class="dashboard-7d-col">
        <div class="dashboard-7d-time-stack">
          <div>
            <h3 class="dashboard-7d-subtitle dashboard-7d-subtitle--skp-bed-sleep">
              <a class="dashboard-7d-subtitle__link" href="${restoreMpaHref('charts.bedAsleepWake')}">Bed &amp; sleep start</a>
            </h3>
            <div class="dashboard-7d-graph-container" id="dashboard-7d-bed-sleep-graph"></div>
            ${renderRecentStatsRows(recentStats, ['bed', 'asleep', 'sleepLag'])}
          </div>
          <div>
            <h3 class="dashboard-7d-subtitle dashboard-7d-subtitle--skp-wake">
              <a class="dashboard-7d-subtitle__link" href="${restoreMpaHref('charts.bedAsleepWake')}">Wake time</a>
            </h3>
            <div class="dashboard-7d-graph-container" id="dashboard-7d-wake-graph"></div>
            ${renderRecentStatsRows(recentStats, ['wake', 'wakeLag'])}
          </div>
        </div>
      </div>
      <div class="dashboard-7d-col">
        <h3 class="dashboard-7d-subtitle dashboard-7d-subtitle--skp-sleep">
          <a class="dashboard-7d-subtitle__link" href="${restoreMpaHref('charts.sleepDuration')}">Total sleep time</a>
        </h3>
        <div class="dashboard-7d-graph-container" id="dashboard-7d-duration-graph"></div>
        ${renderRecentStatsRows(recentStats, ['totalSleep'])}
      </div>
    </div>
  `;

  return `
    <div class="dashboard-content">
      ${quickActionsHtml}
      <div class="dashboard-top-row">
        <div class="dashboard-top-col dashboard-top-col--tonight">
          ${renderDashboardProjection(recentAverages)}
        </div>
        <div class="dashboard-top-col dashboard-top-col--calendar">
          ${calendarBlockOnly}
        </div>
      </div>
      ${sevenDaySectionHtml}
      ${recentNightsHtml}
    </div>
  `;
}

// Render timeline legend and show/hide controls (full-width strip above weekly timelines)
function renderTimelineLegendControls() {
  return `
    <div class="timeline-legend-controls">
      <div class="timeline-legend-block">
        <div class="legend">
          <span class="sleep">sleep</span>
          <span class="nap">nap</span>
          <span class="bed">bed</span>
          <span class="alarm">alarm</span>
          <span class="bath">bathroom</span>
          <span class="up">get up</span>
        </div>
      </div>
      <div class="timeline-show-hide-block">
        <div class="show-hide-section">
          <div class="show-hide-title">show/hide</div>
          <label class="time-toggle">
            <input type="checkbox" id="show-time-ticks" checked>
            <span>time</span>
          </label>
          <label class="time-toggle">
            <input type="checkbox" id="show-daily-details" checked>
            <span>daily details</span>
          </label>
          <label class="time-toggle">
            <input type="checkbox" id="show-flags" checked>
            <span>flags</span>
          </label>
        </div>
      </div>
    </div>
  `;
}

// Toggle time tick visibility
function toggleTimeTicks(show) {
  document.querySelectorAll('.bar').forEach(bar => {
    bar.classList.toggle('show-ticks', show);
  });
}

// Toggle daily details visibility
function toggleDailyDetails(show) {
  document.querySelectorAll('.day-stats').forEach(stats => {
    stats.classList.toggle('hidden', !show);
  });
}

// Toggle deviation warnings/flags visibility
function toggleFlags(show) {
  document.querySelectorAll('.day-flags-content').forEach(el => {
    el.classList.toggle('hidden', !show);
  });
}

let deviationFlagChipListenersBound = false;

function onDeviationFlagDocumentClick(e) {
  const chip = e.target.closest('.deviation-flag-chip');
  if (chip) {
    const wasOpen = chip.classList.contains('is-expanded');
    document.querySelectorAll('.deviation-flag-chip.is-expanded').forEach(c => {
      c.classList.remove('is-expanded');
      c.setAttribute('aria-expanded', 'false');
    });
    if (!wasOpen) {
      chip.classList.add('is-expanded');
      chip.setAttribute('aria-expanded', 'true');
    }
    return;
  }
  document.querySelectorAll('.deviation-flag-chip.is-expanded').forEach(c => {
    c.classList.remove('is-expanded');
    c.setAttribute('aria-expanded', 'false');
  });
}

function onDeviationFlagEscape(e) {
  if (e.key !== 'Escape') return;
  document.querySelectorAll('.deviation-flag-chip.is-expanded').forEach(c => {
    c.classList.remove('is-expanded');
    c.setAttribute('aria-expanded', 'false');
  });
}

/** Tap/click to expand chips; click outside or Escape closes. Safe to call multiple times. */
function initDeviationFlagChips() {
  if (deviationFlagChipListenersBound) return;
  if (typeof document === 'undefined') return;
  deviationFlagChipListenersBound = true;
  document.addEventListener('click', onDeviationFlagDocumentClick);
  document.addEventListener('keydown', onDeviationFlagEscape);
}

// Toggle week collapse/expand
function toggleWeek(weekId) {
  const weekContent = document.getElementById(weekId);
  const weekHeader = document.querySelector(`[data-week-id="${weekId}"]`);
  const toggleIcon = weekHeader.querySelector('.week-toggle-icon');
  
  if (weekContent.classList.contains('collapsed')) {
    weekContent.classList.remove('collapsed');
    toggleIcon.textContent = '▼';
  } else {
    weekContent.classList.add('collapsed');
    toggleIcon.textContent = '▶';
  }
}

// Nightly timeline page: mount / unmount on #timeline-section — see docs/lifecycle-contract.md
// initDeviationFlagChips() below is an app singleton (document-level); not tied to timeline mount.
(function () {
  var nightlyTimelineMountGen = 0;
  /** @type {HTMLElement | null} */
  var nightlyTimelineSection = null;
  /** @type {AbortController | null} */
  var nightlyTimelineAbort = null;
  var nightlyTimelineStoreUnsubscribe = null;

  function renderNightlyTimelineFromData(sectionRoot, sig, sleepData) {
    var daysContainer = sectionRoot.querySelector('#days-container');
    var legendControlsEl = sectionRoot.querySelector('#timeline-legend-controls');
    if (!daysContainer) return;
    if (legendControlsEl) legendControlsEl.innerHTML = renderTimelineLegendControls();

    var weeks = groupDaysByWeek((sleepData && sleepData.days) || []);
    daysContainer.innerHTML = weeks.map(function (week, index) {
      return renderWeek(week, index, (sleepData && sleepData.days) || []);
    }).join('');

    document.querySelectorAll('.week-header').forEach(function (header) {
      header.addEventListener(
        'click',
        function () {
          var weekId = header.getAttribute('data-week-id');
          toggleWeek(weekId);
        },
        { signal: sig }
      );
    });

    function setupCheckbox(id, toggleFn) {
      var checkbox = document.getElementById(id);
      if (checkbox) {
        checkbox.addEventListener(
          'change',
          function (e) {
            toggleFn(e.target.checked);
          },
          { signal: sig }
        );
        toggleFn(checkbox.checked);
      }
    }
    setupCheckbox('show-time-ticks', toggleTimeTicks);
    setupCheckbox('show-daily-details', toggleDailyDetails);
    setupCheckbox('show-flags', toggleFlags);
  }

  function mountNightlyTimeline(sectionRoot, _ctx) {
    if (!sectionRoot) return;
    nightlyTimelineMountGen++;
    var g = nightlyTimelineMountGen;
    nightlyTimelineSection = sectionRoot;
    if (nightlyTimelineAbort) {
      try {
        nightlyTimelineAbort.abort();
      } catch (e) {
        /* ignore */
      }
      nightlyTimelineAbort = null;
    }
    nightlyTimelineAbort = new AbortController();
    var sig = nightlyTimelineAbort.signal;

    var daysContainer = sectionRoot.querySelector('#days-container');
    var legendControlsEl = sectionRoot.querySelector('#timeline-legend-controls');
    if (!daysContainer) return;

    if (legendControlsEl) legendControlsEl.innerHTML = '';
    daysContainer.innerHTML = '';

    if (nightlyTimelineStoreUnsubscribe) {
      nightlyTimelineStoreUnsubscribe();
      nightlyTimelineStoreUnsubscribe = null;
    }
    var store = window.__restoreSleepDataStore;
    if (store && typeof store.subscribe === 'function') {
      nightlyTimelineStoreUnsubscribe = store.subscribe(function (snapshot) {
        if (g !== nightlyTimelineMountGen || nightlyTimelineSection !== sectionRoot) return;
        if (snapshot && snapshot.data) {
          if (legendControlsEl) legendControlsEl.innerHTML = '';
          daysContainer.innerHTML = '';
          renderNightlyTimelineFromData(sectionRoot, sig, snapshot.data);
        }
      });
    }

    var loadPromise = store && typeof store.ensureLoaded === 'function'
      ? store.ensureLoaded()
      : loadSleepData();
    loadPromise
      .then(function (sleepData) {
        if (g !== nightlyTimelineMountGen || nightlyTimelineSection !== sectionRoot) return;
        renderNightlyTimelineFromData(sectionRoot, sig, sleepData);
      })
      .catch(function (error) {
        console.error('Error loading data:', error);
        if (g !== nightlyTimelineMountGen || nightlyTimelineSection !== sectionRoot) return;
        daysContainer.innerHTML = '<p>Error loading data</p>';
      });
  }

  function unmountNightlyTimeline() {
    nightlyTimelineMountGen++;
    if (nightlyTimelineStoreUnsubscribe) {
      nightlyTimelineStoreUnsubscribe();
      nightlyTimelineStoreUnsubscribe = null;
    }
    if (nightlyTimelineAbort) {
      try {
        nightlyTimelineAbort.abort();
      } catch (e) {
        /* ignore */
      }
      nightlyTimelineAbort = null;
    }
    if (nightlyTimelineSection) {
      var leg = nightlyTimelineSection.querySelector('#timeline-legend-controls');
      var days = nightlyTimelineSection.querySelector('#days-container');
      if (leg) leg.innerHTML = '';
      if (days) days.innerHTML = '';
    }
    nightlyTimelineSection = null;
  }

  window.__restoreNightlyTimelineLifecycle = {
    mount: mountNightlyTimeline,
    unmount: unmountNightlyTimeline,
  };
})();

initDeviationFlagChips();
