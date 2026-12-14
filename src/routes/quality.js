// Sleep Quality History: full calendar heatmap (all months).
// Uses renderCalendarHeatmapFullHistory() and shared helpers from nightly.js.
//
// Lifecycle (SPA prep): mount(root) / unmount() on #quality-container — see docs/lifecycle-contract.md

(function () {
  'use strict';

  var qualityMountGeneration = 0;
  var qualityMountedRoot = null;
  var qualityUnsubscribeStore = null;
  /** @type {AbortController | null} */
  var qualityCalendarFlagAbort = null;

  // ----- Flag totals chart (stacked by month / share / donut) -----

  var QUALITY_FLAG_CHART_MODE_KEY = 'qualityFlagChartMode';
  var QUALITY_FLAG_CHART_MODES = ['donut', 'count', 'share'];
  /** Bottom → top in the stacks; colors match the calendar heatmap (--flag-*). */
  var QUALITY_SEVERITIES = [
    { key: 'none', label: 'Rested', color: 'var(--flag-none)' },
    { key: 'slight', label: 'Slightly off', color: 'var(--flag-one)' },
    { key: 'moderate', label: 'Moderately off', color: 'var(--flag-two)' },
    { key: 'severe', label: 'Severely off', color: 'var(--flag-three-plus)' }
  ];
  var MONTH_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

  /** @type {{ months: Array<object>, totals: Record<string, number>, learning: number } | null} */
  var qualityFlagChartModel = null;

  function readQualityFlagChartMode() {
    try {
      var v = localStorage.getItem(QUALITY_FLAG_CHART_MODE_KEY);
      return QUALITY_FLAG_CHART_MODES.indexOf(v) >= 0 ? v : 'donut';
    } catch (e) {
      return 'donut';
    }
  }

  function writeQualityFlagChartMode(mode) {
    try {
      localStorage.setItem(QUALITY_FLAG_CHART_MODE_KEY, mode);
    } catch (e) {
      /* ignore */
    }
  }

  function esc(s) {
    return String(s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function emptySeverityCounts() {
    return { none: 0, slight: 0, moderate: 0, severe: 0 };
  }

  /** Per-month counts of each severity (by night row date), first logged month → latest. Learning nights are left out. */
  function buildQualityFlagChartModel(days, flagMap) {
    var byMonth = {};
    var totals = emptySeverityCounts();
    var learning = 0;
    var minKey = null;
    var maxKey = null;
    (days || []).forEach(function (day) {
      var f = flagMap.get(day.date);
      if (!f || typeof day.date !== 'string') return;
      var key = day.date.slice(0, 7);
      if (!/^\d{4}-\d{2}$/.test(key)) return;
      if (minKey === null || key < minKey) minKey = key;
      if (maxKey === null || key > maxKey) maxKey = key;
      if (f.insufficient) {
        learning++;
        return;
      }
      var sev = f.qualitySeverity || 'none';
      if (!totals.hasOwnProperty(sev)) return;
      if (!byMonth[key]) byMonth[key] = emptySeverityCounts();
      byMonth[key][sev]++;
      totals[sev]++;
    });
    var months = [];
    if (minKey) {
      var y = parseInt(minKey.slice(0, 4), 10);
      var m = parseInt(minKey.slice(5, 7), 10) - 1;
      for (var guard = 0; guard < 600; guard++) {
        var k = y + '-' + (m < 9 ? '0' : '') + (m + 1);
        var c = byMonth[k] || emptySeverityCounts();
        months.push({
          key: k,
          year: y,
          month: m,
          counts: c,
          total: c.none + c.slight + c.moderate + c.severe
        });
        if (k === maxKey) break;
        m++;
        if (m > 11) {
          m = 0;
          y++;
        }
      }
    }
    return { months: months, totals: totals, learning: learning };
  }

  function pct(n, total) {
    return total ? Math.round((n / total) * 100) : 0;
  }

  function renderStackedMonthsSvg(model, share) {
    var months = model.months;
    var W = 720;
    var H = 260;
    var padL = 40;
    var padR = 10;
    var padT = 14;
    var padB = 40;
    var plotW = W - padL - padR;
    var plotH = H - padT - padB;
    var maxTotal = 0;
    months.forEach(function (mo) {
      if (mo.total > maxTotal) maxTotal = mo.total;
    });
    var yMax = share ? 100 : Math.max(5, Math.ceil(maxTotal / 5) * 5);
    var yStep = share ? 25 : yMax <= 10 ? 2 : yMax <= 20 ? 5 : 10;
    var slot = plotW / Math.max(1, months.length);
    var barW = Math.max(3, Math.min(36, slot * 0.7));
    var labelEvery = Math.max(1, Math.ceil(months.length / 18));
    function yPos(v) {
      return padT + plotH - (v / yMax) * plotH;
    }
    var parts = [];
    for (var t = 0; t <= yMax; t += yStep) {
      var gy = yPos(t);
      parts.push(
        '<line class="stats-chart-grid" x1="' + padL + '" x2="' + (W - padR) + '" y1="' + gy + '" y2="' + gy + '"/>' +
          '<text class="stats-chart-axis-label" x="' + (padL - 6) + '" y="' + (gy + 4) + '" text-anchor="end">' +
          t + (share ? '%' : '') + '</text>'
      );
    }
    months.forEach(function (mo, i) {
      var cx = padL + slot * i + slot / 2;
      var x = cx - barW / 2;
      var base = 0;
      var tipLines = [MONTH_SHORT[mo.month] + ' ' + mo.year + ' — ' + mo.total + (mo.total === 1 ? ' night' : ' nights')];
      var rects = [];
      QUALITY_SEVERITIES.forEach(function (s) {
        var n = mo.counts[s.key];
        tipLines.push(s.label + ': ' + n + (mo.total ? ' (' + pct(n, mo.total) + '%)' : ''));
        if (!n) return;
        var v = share ? (n / mo.total) * 100 : n;
        var top = yPos(base + v);
        var h = yPos(base) - top;
        rects.push(
          '<rect x="' + x + '" y="' + top + '" width="' + barW + '" height="' + h + '" fill="' + s.color + '"/>'
        );
        base += v;
      });
      parts.push('<g class="quality-flag-chart__bar"><title>' + esc(tipLines.join('\n')) + '</title>' +
        '<rect class="quality-flag-chart__hit" x="' + (cx - slot / 2) + '" y="' + padT + '" width="' + slot + '" height="' + plotH + '"/>' +
        rects.join('') + '</g>');
      if (i % labelEvery === 0) {
        parts.push(
          '<text class="stats-chart-axis-label" x="' + cx + '" y="' + (H - padB + 16) + '" text-anchor="middle">' +
            MONTH_SHORT[mo.month] + '</text>'
        );
        if (mo.month === 0 || i === 0) {
          parts.push(
            '<text class="stats-chart-axis-label stats-chart-axis-label--sub" x="' + cx + '" y="' + (H - padB + 31) +
              '" text-anchor="middle">' + mo.year + '</text>'
          );
        }
      }
    });
    parts.push(
      '<line class="stats-chart-axis" x1="' + padL + '" x2="' + (W - padR) + '" y1="' + (padT + plotH) + '" y2="' + (padT + plotH) + '"/>'
    );
    var label = share ? 'Share of nights by flag severity, per month' : 'Nights by flag severity, per month';
    return '<svg class="stats-chart-svg" viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="' + label + '">' +
      parts.join('') + '</svg>';
  }

  function renderDonutSvg(model) {
    var totals = model.totals;
    var total = totals.none + totals.slight + totals.moderate + totals.severe;
    var size = 220;
    var c = size / 2;
    var r = 80;
    var stroke = 34;
    var circ = 2 * Math.PI * r;
    var offset = 0;
    var arcs = [];
    QUALITY_SEVERITIES.forEach(function (s) {
      var n = totals[s.key];
      if (!n || !total) return;
      var len = (n / total) * circ;
      arcs.push(
        '<circle cx="' + c + '" cy="' + c + '" r="' + r + '" fill="none" stroke="' + s.color + '" stroke-width="' + stroke +
          '" stroke-dasharray="' + len + ' ' + (circ - len) + '" stroke-dashoffset="' + -offset +
          '" transform="rotate(-90 ' + c + ' ' + c + ')"><title>' + esc(s.label + ': ' + n + ' (' + pct(n, total) + '%)') +
          '</title></circle>'
      );
      offset += len;
    });
    return (
      '<svg class="quality-flag-chart__donut" viewBox="0 0 ' + size + ' ' + size + '" role="img" aria-label="All nights by flag severity">' +
      '<circle cx="' + c + '" cy="' + c + '" r="' + r + '" fill="none" stroke="var(--grid)" stroke-width="' + stroke + '"/>' +
      arcs.join('') +
      '<text class="quality-flag-chart__donut-total" x="' + c + '" y="' + (c + 4) + '" text-anchor="middle">' + total + '</text>' +
      '<text class="stats-chart-axis-label" x="' + c + '" y="' + (c + 24) + '" text-anchor="middle">nights</text>' +
      '</svg>'
    );
  }

  function renderQualityFlagLegend(model) {
    var totals = model.totals;
    var total = totals.none + totals.slight + totals.moderate + totals.severe;
    return (
      '<ul class="quality-flag-chart__legend">' +
      QUALITY_SEVERITIES.map(function (s) {
        var n = totals[s.key];
        return (
          '<li><span class="quality-flag-chart__swatch" style="background:' + s.color + '" aria-hidden="true"></span>' +
          '<span class="quality-flag-chart__legend-label">' + esc(s.label) + '</span>' +
          '<span class="quality-flag-chart__legend-count">' + n + '</span>' +
          '<span class="quality-flag-chart__legend-pct">' + pct(n, total) + '%</span></li>'
        );
      }).join('') +
      '</ul>'
    );
  }

  var QUALITY_FLAG_MODE_BUTTONS = [
    {
      mode: 'donut',
      label: 'All-time totals (donut)',
      icon: '<path stroke-width="3" d="M12 2.5 A5.5 5.5 0 1 1 6.5 8"/><path stroke-width="3" opacity="0.55" d="M6.5 8 A5.5 5.5 0 0 1 12 2.5"/>'
    },
    {
      mode: 'count',
      label: 'Nights per month, stacked',
      icon: '<rect x="2" y="7" width="4" height="7" rx="0.5"/><rect x="2" y="3" width="4" height="3" rx="0.5" opacity="0.55"/><rect x="10" y="5" width="4" height="9" rx="0.5"/><rect x="10" y="1" width="4" height="3" rx="0.5" opacity="0.55"/><rect x="18" y="9" width="4" height="5" rx="0.5"/><rect x="18" y="6" width="4" height="2" rx="0.5" opacity="0.55"/>'
    },
    {
      mode: 'share',
      label: 'Share per month (100%)',
      icon: '<rect x="2" y="6" width="4" height="8" rx="0.5"/><rect x="2" y="1" width="4" height="4" rx="0.5" opacity="0.55"/><rect x="10" y="9" width="4" height="5" rx="0.5"/><rect x="10" y="1" width="4" height="7" rx="0.5" opacity="0.55"/><rect x="18" y="4" width="4" height="10" rx="0.5"/><rect x="18" y="1" width="4" height="2" rx="0.5" opacity="0.55"/>'
    },
  ];

  function renderQualityFlagChartSection(model, mode) {
    if (!model || !model.months.length) return '';
    var rocker =
      '<div class="graph-chart-mode-rocker" role="group" aria-label="Flag totals chart style">' +
      QUALITY_FLAG_MODE_BUTTONS.map(function (b) {
        var active = b.mode === mode;
        return (
          '<button type="button" class="graph-chart-mode-seg' + (active ? ' is-active' : '') +
          '" data-quality-flag-chart-mode="' + b.mode + '" aria-pressed="' + (active ? 'true' : 'false') +
          '" aria-label="' + esc(b.label) + '" title="' + esc(b.label) + '">' +
          '<svg class="graph-chart-mode-icon" viewBox="0 0 24 16" aria-hidden="true">' + b.icon + '</svg></button>'
        );
      }).join('') +
      '</div>';
    var body =
      mode === 'donut'
        ? '<div class="quality-flag-chart__donut-wrap">' + renderDonutSvg(model) + renderQualityFlagLegend(model) + '</div>'
        : '<div class="stats-chart-scroll">' + renderStackedMonthsSvg(model, mode === 'share') + '</div>' +
          renderQualityFlagLegend(model);
    var caption =
      mode === 'donut'
        ? 'Every night with a flag result, all time.'
        : mode === 'share'
          ? 'Each month as 100%: how its nights split by severity.'
          : 'Nights per month, stacked by severity.';
    if (model.learning > 0) {
      caption += ' ' + model.learning + (model.learning === 1 ? ' learning night' : ' learning nights') + ' 🌱 not counted.';
    }
    return (
      '<section class="quality-flag-chart" aria-labelledby="quality-flag-chart-title">' +
      '<div class="stats-chart-head">' +
      '<h3 id="quality-flag-chart-title" class="stats-chart-title">Flag totals</h3>' +
      rocker +
      '</div>' +
      '<p class="stats-chart-caption">' + esc(caption) + '</p>' +
      body +
      '</section>'
    );
  }

  function renderQualityFlagChartInto(root) {
    var host = root.querySelector('[data-quality-flag-chart-host]');
    if (!host) return;
    host.innerHTML = renderQualityFlagChartSection(qualityFlagChartModel, readQualityFlagChartMode());
  }

  function bindQualityFlagChartControls(root, signal) {
    root.addEventListener(
      'click',
      function (e) {
        var btn = e.target && e.target.closest ? e.target.closest('[data-quality-flag-chart-mode]') : null;
        if (!btn || !root.contains(btn)) return;
        var mode = btn.getAttribute('data-quality-flag-chart-mode');
        if (QUALITY_FLAG_CHART_MODES.indexOf(mode) < 0) return;
        writeQualityFlagChartMode(mode);
        renderQualityFlagChartInto(root);
      },
      signal ? { signal: signal } : undefined
    );
  }

  function applyLoadedData(root, sleepData, gen) {
    if (gen !== qualityMountGeneration || qualityMountedRoot !== root) return;
    var flagMap = buildFlagCountMap(sleepData.days);
    var latestDataDate = getLatestDataDate(sleepData.days);
    var years = getSleepDataYearsPresentDescending(sleepData.days);
    root.innerHTML = renderCalendarHeatmapFullHistoryMulti(years, flagMap, latestDataDate);
    qualityFlagChartModel = buildQualityFlagChartModel(sleepData.days, flagMap);
    // Two columns: title + legends on the left, Flag totals chart on the right.
    var header = root.querySelector('.calendar-heatmap-header');
    var host = document.createElement('div');
    host.className = 'quality-flag-chart-host';
    host.setAttribute('data-quality-flag-chart-host', '');
    if (header && header.parentNode) {
      var top = document.createElement('div');
      top.className = 'quality-page-top';
      header.parentNode.insertBefore(top, header);
      top.appendChild(header);
      top.appendChild(host);
    } else {
      root.appendChild(host);
    }
    renderQualityFlagChartInto(root);
    if (typeof window.__restoreSyncCalendarHeatmapFlagFilters === 'function') {
      window.__restoreSyncCalendarHeatmapFlagFilters(root);
    }
  }

  function applyError(root, gen) {
    if (gen !== qualityMountGeneration || qualityMountedRoot !== root) return;
    root.innerHTML = '<p>Error loading data.</p>';
  }

  function renderQualityFromStoreSnapshot(root, gen, snapshot) {
    if (gen !== qualityMountGeneration || qualityMountedRoot !== root) return;
    if (snapshot && snapshot.data) {
      applyLoadedData(root, snapshot.data, gen);
      return;
    }
    if (snapshot && snapshot.status === 'error') {
      applyError(root, gen);
    }
  }

  /**
   * @param {HTMLElement} root
   * @param {Record<string, unknown>} [_ctx] reserved for future SPA context (e.g. abortSignal)
   */
  function mount(root, _ctx) {
    if (!root) return;
    qualityMountGeneration++;
    var gen = qualityMountGeneration;
    qualityMountedRoot = root;
    root.innerHTML = '';
    if (qualityCalendarFlagAbort) {
      try {
        qualityCalendarFlagAbort.abort();
      } catch (e) {
        /* ignore */
      }
      qualityCalendarFlagAbort = null;
    }
    qualityCalendarFlagAbort = new AbortController();
    if (typeof window.__restoreBindCalendarHeatmapFlagFilters === 'function') {
      window.__restoreBindCalendarHeatmapFlagFilters(root, qualityCalendarFlagAbort.signal);
    }
    bindQualityFlagChartControls(root, qualityCalendarFlagAbort.signal);
    if (qualityUnsubscribeStore) {
      qualityUnsubscribeStore();
      qualityUnsubscribeStore = null;
    }
    var store = window.__restoreSleepDataStore;
    if (store && typeof store.subscribe === 'function') {
      qualityUnsubscribeStore = store.subscribe(function (snapshot) {
        renderQualityFromStoreSnapshot(root, gen, snapshot);
      });
      renderQualityFromStoreSnapshot(root, gen, store.getSnapshot());
      store.ensureLoaded()
        .then(function (sleepData) {
          applyLoadedData(root, sleepData, gen);
        })
        .catch(function (error) {
          console.error('Error loading quality history data:', error);
          applyError(root, gen);
        });
      return;
    }
    loadSleepData()
      .then(function (sleepData) {
        applyLoadedData(root, sleepData, gen);
      })
      .catch(function (error) {
        console.error('Error loading quality history data:', error);
        applyError(root, gen);
      });
  }

  function unmount() {
    qualityMountGeneration++;
    if (qualityCalendarFlagAbort) {
      try {
        qualityCalendarFlagAbort.abort();
      } catch (e) {
        /* ignore */
      }
      qualityCalendarFlagAbort = null;
    }
    if (qualityUnsubscribeStore) {
      qualityUnsubscribeStore();
      qualityUnsubscribeStore = null;
    }
    if (qualityMountedRoot) {
      if (typeof window.__restoreClearCalendarHeatmapFlagFilterState === 'function') {
        window.__restoreClearCalendarHeatmapFlagFilterState(qualityMountedRoot);
      }
      qualityMountedRoot.innerHTML = '';
    }
    qualityMountedRoot = null;
  }

  window.__restoreQualityLifecycle = {
    mount: mount,
    unmount: unmount
  };
})();
