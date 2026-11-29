/* try.js — efficacy-agent in the browser.
 *
 * A faithful port of efficacy_agent.py (v0.1.1) to JavaScript. The same
 * load/validate rules, the same Kaplan-Meier math, the same narration
 * wording, the same verification checks — only the figures are re-drawn
 * as SVG instead of matplotlib PNGs, and the files come from <input type=file>
 * / drag-and-drop instead of a study folder. Nothing is uploaded anywhere:
 * XPT.parseXPT runs on the file bytes in this browser.
 *
 * Deliberate differences from the CLI (documented, not accidental):
 *   1. Multiple PARAMCDs: the CLI errors and demands --param. Here the
 *      PARAMCD dropdown appears and the first (sorted) value is pre-selected;
 *      the user can change it before running.
 *   2. Study label: the CLI uses the study folder name. Here it is the
 *      ADTTE file name, since there is no folder.
 *   3. Number formatting for .0f/.1f uses Python's round-half-even
 *      (pyRound below), matching Python's format(). AVAL medians are real
 *      AVAL values, so ties are rare; this keeps the common cases exact.
 *   4. Missing (NaN) CNSR rows: the CLI's validation drops NaN before the
 *      0/1 check, so such rows pass validation and count as neither event
 *      nor censored. This port does the same.
 *   5. A row whose TRTP/TRT01P is missing gets ARM 'nan', exactly like
 *      pandas .astype(str) does in the CLI.
 *   6. Waterfall (web-only refinement): the CLI plots one bar per ADRS row,
 *      which is correct only for single-visit ADRS. Here the waterfall shows
 *      one bar per subject — the best (smallest) percent change — the
 *      standard best-response waterfall. For single-visit ADRS the two are
 *      identical, so this never changes a CLI result.
 *   7. Spider plot (web-only, no CLI equivalent): one line per subject
 *      from the same percent-change parameter the waterfall uses.
 *   8. Colour themes re-paint the plots only. They never change a number,
 *      the narration, or a verification result.
 *   9. KM arm picker, two-arm compare, style presets and the 95% CI band
 *      are web-only display controls; the CLI's matplotlib KM is unchanged.
 *      The narration and verification always cover ALL arms, whatever the
 *      plot is showing; the KM panel says which arms are shown.
 *  10. The 95% CI band is the confidence interval of each arm's own
 *      survival probability (Greenwood's variance, log-log transform —
 *      the same method R survival::survfit uses by default). It is NOT a
 *      between-arm comparison: no p-value, hazard ratio, or treatment-
 *      effect interval is computed anywhere.
 *  11. Bar charts (web-only, no CLI equivalent): response summary from
 *      ADRS best overall response, AE incidence from an optional
 *      ADAE.xpt (paneled by system organ class), and a stratified
 *      outcome from ADSL character columns. Percentages only; no
 *      p-value, hazard ratio, or between-arm interval is computed.
 *  12. Forest plots (web-only, no CLI equivalent): a computed mode that
 *      shows the response-rate difference (Newcombe 95% CI) or the odds
 *      ratio (Woolf 95% CI) by subgroup, and a table mode that draws
 *      user-pasted estimates. The tool never computes a hazard ratio or
 *      a p-value: hazard ratios appear only as user-supplied table
 *      values, labelled as such.
 *  13. ADTR support (web + CLI): tumour measurements live in ADTR
 *      (ADaM Tumor Results), not ADRS, so the waterfall and spider
 *      percent-change data now come from ADTR FIRST when it is
 *      provided, falling back to ADRS percent change when ADTR is
 *      absent or has no percent-change parameter. Response categories
 *      (AVALC CR/PR) for the waterfall colours, swimmer markers,
 *      response summary and forest plots still come from ADRS — ADTR
 *      has no response categories. The notes always state which
 *      dataset the percent change came from (ADTR or ADRS).
 *
 * KM style presets — grounded in published figures, not invented:
 *   - "Journal": the NEJM/Lancet look — thin 1.5px lines, no gridlines,
 *     left/bottom spines only, at-risk table tucked directly under the
 *     axis, small censor ticks. NEJM requires a numbers-at-risk row
 *     beneath the time axis and censoring tick marks as a condition of
 *     acceptance (SkillMD "NEJM Figures Tables"; GLE Insights, "Survival
 *     Curves and Kaplan-Meier Plots"; e.g. FLAURA2, N Engl J Med
 *     2026;394:27-38, Fig. 1 — two curves, tick marks, "No. at Risk"
 *     table under the axis).
 *   - "Classic": the original rendering of this page, unchanged.
 *   - "Minimal": ggplot2 theme_minimal() flavour — faint grid, thin
 *     lines, light spines (survminer::ggsurvplot with ggtheme =
 *     theme_minimal() is the field's usual route to this look).
 *   - "Bold": slide/presentation style — thick 3px lines, large fonts.
 *   survminer::ggsurvplot (Kassambara; Datanovia "ggsurvplot in R:
 *   Publication-Ready Survival Curves"; CRAN vignette "Survival plots
 *   have never been so informative") is the reference for the whole
 *   feature set: risk.table, conf.int bands, surv.median.line "hv",
 *   colourblind-safe palettes ("jco"/"npg" — our High contrast theme
 *   uses the Okabe-Ito palette on the same principle).
 *   Greenwood's variance: Greenwood (1926). The log-log interval is
 *   the standard approach (R survival::survfit conf.type="log-log").
 *
 * Classic script (no modules, no network). Depends on xpt.js (globalThis.XPT).
 * Exposes window.EffTool for the page and for tests.
 */
(function (global) {
  'use strict';

  var LONGER_BETTER = { PFS: 1, OS: 1, TTP: 1, EFS: 1, DFS: 1, RFS: 1, DOR: 1 };
  var EARLY_CENSOR_DAYS = 14;
  var AT_RISK_DAY = 30;
  var AT_RISK_DAYS = [0, 30, 60, 90, 120, 150, 180];
  /* Plot colour themes. Each theme re-paints arms, waterfall bars, spider
   * lines, KM curves and censor ticks — numbers and narration are untouched.
   * 'High contrast' uses the Okabe-Ito palette: distinct hues that stay
   * apart for most forms of colour vision. */
  var THEMES = {
    'Default': {
      arms: ['#2563eb', '#dc2626', '#059669', '#d97706', '#7c3aed', '#0891b2', '#be185d', '#65a30d'],
      placebo: '#6b7280',
      resp: { CR: '#059669', PR: '#2563eb', SD: '#d97706', PD: '#dc2626', NE: '#6b7280' }
    },
    'Ocean': {
      arms: ['#0369a1', '#0ea5a4', '#2563eb', '#0e7490', '#38bdf8', '#155e75', '#06b6d4', '#1d4ed8'],
      placebo: '#64748b',
      resp: { CR: '#14b8a6', PR: '#0284c7', SD: '#f59e0b', PD: '#e11d48', NE: '#64748b' }
    },
    'Sunset': {
      arms: ['#ea580c', '#dc2626', '#d97706', '#be185d', '#f59e0b', '#7c3aed', '#ef4444', '#b45309'],
      placebo: '#78716c',
      resp: { CR: '#65a30d', PR: '#ea580c', SD: '#d97706', PD: '#dc2626', NE: '#78716c' }
    },
    'Forest': {
      arms: ['#15803d', '#059669', '#65a30d', '#166534', '#16a34a', '#0d9488', '#4d7c0f', '#14532d'],
      placebo: '#57534e',
      resp: { CR: '#059669', PR: '#15803d', SD: '#d97706', PD: '#b91c1c', NE: '#57534e' }
    },
    'High contrast': {
      arms: ['#0072b2', '#e69f00', '#009e73', '#cc79a7', '#56b4e9', '#d55e00', '#f0e442', '#000000'],
      placebo: '#999999',
      resp: { CR: '#009e73', PR: '#0072b2', SD: '#e69f00', PD: '#d55e00', NE: '#999999' }
    }
  };
  var THEME_ORDER = ['Default', 'Ocean', 'Sunset', 'Forest', 'High contrast'];
  var currentTheme = 'Default'; // session-only; never stored, never sent anywhere

  /* KM style presets. A preset picks line weight, grid, spines, tick
   * size, fonts, legend position and at-risk spacing; the colour theme
   * still picks the palette. 'Classic' is the original rendering,
   * unchanged. See the header comment for the published figures each
   * preset is grounded in. */
  var KM_PRESETS = {
    'Classic': { lineWidth: 2.2, grid: 'normal', spine: 'full', tickH: 5, tickW: 1.6,
      fontScale: 1, medianLines: true, legend: 'lower-left', labelY: 38, riskGap: 58, rowH: 20, riskPad: 24 },
    'Journal': { lineWidth: 1.5, grid: 'none', spine: 'lb', tickH: 4, tickW: 1.2,
      fontScale: 0.92, medianLines: true, legend: 'upper-right', labelY: 34, riskGap: 52, rowH: 18, riskPad: 20 },
    'Minimal': { lineWidth: 1.5, grid: 'faint', spine: 'lb', tickH: 4, tickW: 1.2,
      fontScale: 0.92, medianLines: false, legend: 'lower-left', labelY: 38, riskGap: 58, rowH: 20, riskPad: 24 },
    'Bold': { lineWidth: 3, grid: 'normal', spine: 'full', tickH: 6, tickW: 2.2,
      fontScale: 1.15, medianLines: true, legend: 'lower-left', labelY: 40, riskGap: 62, rowH: 22, riskPad: 26 }
  };
  var KM_PRESET_ORDER = ['Journal', 'Classic', 'Minimal', 'Bold'];
  /* KM display state — display only, never touches numbers or narration.
   * Reset on every run (arms differ per dataset); preset and CI survive
   * re-renders and runs, since they are a viewing preference. */
  var kmPreset = 'Classic';
  var kmShowCI = false;
  var kmCompare = null; // {a, b} arm names, or null (all arms shown)
  var kmCompareDefault = null; // pre-filled pair for the current dataset
  var kmHidden = {}; // arm name -> true when its checkbox is unchecked
  var barMode = 'response'; // bar-chart mode: 'response' | 'ae' | 'stratified'
  var barOutcomeCol = null, barStratCol = null; // stratified mode selections
  var forestMode = 'computed'; // forest mode: 'computed' | 'table'
  var forestEst = 'diff'; // computed mode: 'diff' (Newcombe) | 'or' (Woolf)
  var forestSubgroup = null, forestRefArm = null; // computed mode, reset per dataset
  var forestMeasure = 'HR'; // table mode: 'HR' | 'OR' | 'RD'
  var forestScale = 'log'; // table mode: 'log' | 'linear'
  /* User-pasted estimates for the table mode. This is the user's own
   * data, not the study's — it survives runs, like the KM preset. */
  var forestTableRows = [
    { label: 'Overall', est: 0.65, lo: 0.48, hi: 0.88, n: 254 },
    { label: 'Age <65', est: 0.58, lo: 0.39, hi: 0.86, n: 150 },
    { label: 'Age ≥65', est: 0.78, lo: 0.49, hi: 1.24, n: 104 }
  ];

  function EffError(message) {
    this.name = 'EffError';
    this.message = message;
    if (Error.captureStackTrace) Error.captureStackTrace(this, EffError);
  }
  EffError.prototype = Object.create(Error.prototype);
  EffError.prototype.constructor = EffError;

  /* ---- small helpers (Python semantics) ---- */

  function esc(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;')
      .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  /* Python round(): round-half-even, on the same IEEE doubles. */
  function pyRound(x, nd) {
    var p = Math.pow(10, nd);
    var y = x * p;
    var f = Math.floor(y);
    var d = y - f;
    var r;
    if (d > 0.5) r = f + 1;
    else if (d < 0.5) r = f;
    else r = (f % 2 === 0) ? f : f + 1;
    return r / p;
  }
  function fmt0(x) { return String(pyRound(x, 0)); }
  function fmt1(x) { return pyRound(x, 1).toFixed(1); }

  /* Python str() of a float: 33.0 stays "33.0", 27.5 stays "27.5". */
  function pyStr(v) {
    if (v === null || v === undefined) return 'None';
    if (typeof v === 'number') {
      if (Number.isNaN(v)) return 'nan';
      return Number.isInteger(v) ? v + '.0' : String(v);
    }
    return String(v);
  }

  function isMissing(v) { return v === null || v === undefined || (typeof v === 'number' && Number.isNaN(v)); }

  /* statistics.median: sort, middle, or mean of the two middles. */
  function median(values) {
    if (!values.length) return null;
    var s = values.slice().sort(function (a, b) { return a - b; });
    var n = s.length, mid = Math.floor(n / 2);
    return n % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
  }

  function sortedUniqueStrings(values) {
    var seen = {};
    var out = [];
    values.forEach(function (v) {
      if (isMissing(v)) return;
      var s = String(v);
      if (!seen[s]) { seen[s] = true; out.push(s); }
    });
    out.sort();
    return out;
  }

  /* ---- load + validate (port of load_study / resolve_arm) ---- */

  function requireColumns(varNames, columns, dataset) {
    var missing = columns.filter(function (c) { return varNames.indexOf(c) < 0; });
    if (missing.length) {
      throw new EffError(dataset + ' is missing required column(s): ' + missing.join(', '));
    }
  }

  function parseOrThrow(buf, label) {
    try {
      return global.XPT.parseXPT(buf);
    } catch (e) {
      throw new EffError('could not read ' + label + ': ' + e.message);
    }
  }

  /* files: { adsl: ArrayBuffer|null, adtte: ArrayBuffer|null, adrs: ArrayBuffer|null,
   *          adae: ArrayBuffer|null }
   * paramcd: string|null. Returns { adtte, adsl, adrs, adae, paramcd, params }.
   * ADRS and ADAE are optional; an unreadable one is skipped (null, note kept). */
  function loadStudy(files, paramcd) {
    if (!files.adtte) throw new EffError('Choose an ADTTE.xpt file.');
    if (!files.adsl) throw new EffError('Choose an ADSL.xpt file.');
    var adtteParsed = parseOrThrow(files.adtte, 'ADTTE.xpt');
    var adslParsed = parseOrThrow(files.adsl, 'ADSL.xpt');
    var adtte = adtteParsed.rows;
    var adsl = adslParsed.rows;
    var adrs = null, adrsNote = null;
    if (files.adrs) {
      try {
        adrs = parseOrThrow(files.adrs, 'ADRS.xpt').rows;
      } catch (e) {
        adrs = null; // unreadable ADRS: skip the waterfall, do not fail
        adrsNote = 'ADRS.xpt could not be read: waterfall plot skipped.';
      }
    }
    var adtr = null, adtrNote = null;
    if (files.adtr) {
      try {
        var adtrParsed = parseOrThrow(files.adtr, 'ADTR.xpt');
        requireColumns(adtrParsed.variables.map(function (v) { return v.name; }),
          ['USUBJID', 'PARAMCD', 'AVAL'], 'ADTR');
        adtr = adtrParsed.rows;
      } catch (e) {
        adtr = null; // unreadable ADTR: fall back to ADRS, do not fail
        adtrNote = 'ADTR.xpt could not be read: ' + e.message +
          '. Waterfall and spider plots use ADRS instead.';
      }
    }
    var adae = null, adaeNote = null;
    if (files.adae) {
      try {
        var adaeParsed = parseOrThrow(files.adae, 'ADAE.xpt');
        requireColumns(adaeParsed.variables.map(function (v) { return v.name; }),
          ['USUBJID', 'AEDECOD'], 'ADAE');
        adae = adaeParsed.rows;
      } catch (e) {
        adae = null; // unreadable ADAE: skip AE incidence, do not fail
        adaeNote = 'ADAE.xpt could not be read: ' + e.message +
          '. AE incidence on the Bar charts tab is unavailable.';
      }
    }
    requireColumns(adtteParsed.variables.map(function (v) { return v.name; }),
      ['USUBJID', 'PARAM', 'PARAMCD', 'AVAL', 'CNSR'], 'ADTTE');
    requireColumns(adslParsed.variables.map(function (v) { return v.name; }), ['USUBJID'], 'ADSL');
    if (!adtte.length) throw new EffError('ADTTE has no rows');
    var params = sortedUniqueStrings(adtte.map(function (r) { return r.PARAMCD; }));
    if (!params.length) throw new EffError('ADTTE has no PARAMCD values');
    if (params.length > 1 && !paramcd) {
      throw new EffError('ADTTE has more than one endpoint (PARAMCD: ' + params.join(', ') +
        '). Choose one.');
    }
    if (paramcd) {
      if (params.indexOf(paramcd) < 0) {
        throw new EffError('PARAMCD ' + paramcd + ' not in ADTTE (found: ' + params.join(', ') + ')');
      }
    } else {
      paramcd = params[0];
    }
    var filtered = adtte.filter(function (r) { return String(r.PARAMCD) === paramcd; });
    if (!filtered.length) throw new EffError('no ADTTE rows for PARAMCD ' + paramcd);
    var badAval = filtered.some(function (r) { return isMissing(r.AVAL); });
    if (badAval) throw new EffError('ADTTE AVAL has missing values');
    var badCnsr = {};
    filtered.forEach(function (r) {
      if (!isMissing(r.CNSR) && r.CNSR !== 0 && r.CNSR !== 1) badCnsr[r.CNSR] = true;
    });
    var badList = Object.keys(badCnsr).map(Number).sort(function (a, b) { return a - b; });
    if (badList.length) {
      throw new EffError('ADTTE CNSR must be 0 (event) or 1 (censored); found [' +
        badList.map(pyStr).join(', ') + ']');
    }
    return { adtte: filtered, adsl: adsl, adrs: adrs, adtr: adtr, adae: adae, paramcd: paramcd, params: params, adrsNote: adrsNote, adtrNote: adtrNote, adaeNote: adaeNote };
  }

  /* TRTP in ADTTE preferred; TRT01P from ADSL (merged on USUBJID) as
   * fallback; a single arm labelled 'All subjects' when neither exists. */
  function resolveArm(adtte, adsl) {
    var hasTrtp = adtte.some(function (r) { return 'TRTP' in r && !isMissing(r.TRTP); });
    if (hasTrtp) {
      var rows = adtte.map(function (r) {
        var c = Object.assign({}, r);
        c.ARM = String(r.TRTP); // pandas .astype(str): missing -> 'nan'
        return c;
      });
      return { rows: rows, source: 'TRTP (ADTTE)' };
    }
    if (adsl.length && 'TRT01P' in adsl[0]) {
      var arms = {};
      var order = [];
      adsl.forEach(function (r) {
        var k = String(r.USUBJID);
        if (!(k in arms)) { arms[k] = r.TRT01P; order.push(k); }
      });
      var anyArm = order.some(function (k) { return !isMissing(arms[k]); });
      if (anyArm) {
        var merged = adtte.map(function (r) {
          var c = Object.assign({}, r);
          c.ARM = String(arms[String(r.USUBJID)]); // missing -> 'nan', like pandas
          return c;
        });
        return { rows: merged, source: 'TRT01P (ADSL)' };
      }
    }
    return { rows: adtte.map(function (r) { var c = Object.assign({}, r); c.ARM = 'All subjects'; return c; }),
             source: 'single arm (no treatment variable found)' };
  }

  /* ---- Kaplan-Meier (port of km_curve / km_median / compute_stats) ---- */

  function sortedUniqueNumbers(values) {
    var seen = {};
    var out = [];
    values.forEach(function (v) {
      if (isMissing(v)) return;
      if (!seen[v]) { seen[v] = true; out.push(v); }
    });
    out.sort(function (a, b) { return a - b; });
    return out;
  }

  function kmCurve(rows) {
    var times = sortedUniqueNumbers(rows.map(function (r) { return r.AVAL; }));
    var surv = 1.0, n = rows.length;
    var ptsT = [0], ptsS = [1.0];
    times.forEach(function (t) {
      var d = 0, c = 0;
      rows.forEach(function (r) {
        if (r.AVAL === t) {
          if (r.CNSR === 0) d++;
          else if (r.CNSR === 1) c++;
        }
      });
      if (n > 0 && d > 0) surv *= (1 - d / n);
      n -= (d + c);
      ptsT.push(t);
      ptsS.push(pyRound(surv, 4));
    });
    return { t: ptsT, s: ptsS };
  }

  function kmMedian(rows) {
    var pts = kmCurve(rows);
    for (var i = 0; i < pts.t.length; i++) {
      if (pts.s[i] <= 0.5) return pts.t[i];
    }
    return null;
  }

  /* Kaplan-Meier curve with Greenwood 95% confidence bands (log-log
   * transform — the standard approach, R survival::survfit default).
   * At each event time t with d events out of n at risk:
   *   S(t) = product (1 - d/n)  (same as kmCurve)
   *   green = sum d / (n (n - d))          (Greenwood's variance sum)
   *   theta = log(-log S), se = sqrt(green) / |log S|
   *   CI = exp(-exp(theta -/+ 1.96 * se)), clamped to [0, 1].
   * Before the first event S = 1 and the band is [1, 1]; if S hits 0 the
   * band collapses to [0, 0]. Returns {t, s, lo, hi} at t=0 and at every
   * distinct AVAL, with s/lo/hi rounded like kmCurve (4 dp). The band is
   * the CI of that arm's own survival probability only — never a
   * between-arm comparison. Verified against an independent Python
   * implementation written from the same formula (hand-computed 5-subject
   * dataset + pilot spot-checks; see the test suite). */
  function kmCurveCI(rows) {
    var times = sortedUniqueNumbers(rows.map(function (r) { return r.AVAL; }));
    var surv = 1.0, n = rows.length, green = 0;
    var ptsT = [0], ptsS = [1.0], ptsLo = [1.0], ptsHi = [1.0];
    times.forEach(function (t) {
      var d = 0, c = 0;
      rows.forEach(function (r) {
        if (r.AVAL === t) {
          if (r.CNSR === 0) d++;
          else if (r.CNSR === 1) c++;
        }
      });
      if (n > 0 && d > 0) {
        surv *= (1 - d / n);
        green += d / (n * (n - d));
      }
      n -= (d + c);
      var lo = 1, hi = 1;
      if (surv <= 0) {
        lo = 0; hi = 0;
      } else if (surv < 1 && green > 0) {
        var theta = Math.log(-Math.log(surv));
        var se = Math.sqrt(green) / Math.abs(Math.log(surv));
        hi = Math.exp(-Math.exp(theta - 1.96 * se));
        lo = Math.exp(-Math.exp(theta + 1.96 * se));
        lo = Math.max(0, Math.min(1, lo));
        hi = Math.max(0, Math.min(1, hi));
      }
      ptsT.push(t);
      ptsS.push(pyRound(surv, 4));
      ptsLo.push(pyRound(lo, 4));
      ptsHi.push(pyRound(hi, 4));
    });
    return { t: ptsT, s: ptsS, lo: ptsLo, hi: ptsHi };
  }

  function computeStats(adtte) {
    var armNames = sortedUniqueStrings(adtte.map(function (r) { return r.ARM; }));
    var arms = armNames.map(function (name) {
      var g = adtte.filter(function (r) { return r.ARM === name; });
      var pts = kmCurve(g);
      var avals = g.map(function (r) { return r.AVAL; });
      var atRisk = {};
      AT_RISK_DAYS.forEach(function (d) {
        atRisk[String(d)] = g.filter(function (r) { return r.AVAL >= d; }).length;
      });
      return {
        name: name,
        n: g.length,
        events: g.filter(function (r) { return r.CNSR === 0; }).length,
        censored: g.filter(function (r) { return r.CNSR === 1; }).length,
        km_median_days: kmMedian(g),
        final_survival: pts.s[pts.s.length - 1],
        median_aval: median(avals),
        max_aval: Math.max.apply(null, avals),
        at_risk: atRisk
      };
    });
    var evAvals = adtte.filter(function (r) { return r.CNSR === 0; }).map(function (r) { return r.AVAL; });
    var cenAvals = adtte.filter(function (r) { return r.CNSR === 1; }).map(function (r) { return r.AVAL; });
    var early = adtte.filter(function (r) { return r.CNSR === 1 && r.AVAL <= EARLY_CENSOR_DAYS; });
    var byArm = {};
    arms.forEach(function (a) {
      byArm[a.name] = early.filter(function (r) { return r.ARM === a.name; }).length;
    });
    return {
      N: adtte.length,
      events: evAvals.length,
      censored: cenAvals.length,
      median_aval_events: evAvals.length ? median(evAvals) : null,
      median_aval_censored: cenAvals.length ? median(cenAvals) : null,
      early_censored_le14: early.length,
      earliest_censor_day: cenAvals.length ? Math.min.apply(null, cenAvals) : null,
      early_censored_by_arm: byArm,
      arms: arms
    };
  }

  /* Arm colour from the active theme (placebo always gets the theme's grey). */
  function armColor(name, index) {
    var t = THEMES[currentTheme];
    if (String(name).toLowerCase().indexOf('placebo') >= 0) return t.placebo;
    return t.arms[index % t.arms.length];
  }

  /* Waterfall bar colour for a response category, from the active theme. */
  function respColor(cat) {
    var t = THEMES[currentTheme];
    return t.resp[cat] || t.placebo;
  }

  /* ---- narration (port of narrate) ---- */

  function narrate(stats, paramLabel, paramcd, longerBetter, nArms, swimmerDesc) {
    var arms = stats.arms;
    var claims = {
      N: stats.N,
      events: stats.events,
      censored: stats.censored,
      median_aval_events: stats.median_aval_events,
      median_aval_censored: stats.median_aval_censored,
      early_censored_le14: stats.early_censored_le14,
      earliest_censor_day: stats.earliest_censor_day,
      early_censored_by_arm: stats.early_censored_by_arm,
      arms: {},
      at_risk_day30: {},
      final_survival: {}
    };
    arms.forEach(function (a) {
      claims.arms[a.name] = { n: a.n, events: a.events, censored: a.censored, km_median_days: a.km_median_days };
      claims.at_risk_day30[a.name] = a.at_risk['30'];
      claims.final_survival[a.name] = a.final_survival;
    });
    var direction = longerBetter
      ? 'Endpoint first: this is ' + paramLabel + ' (' + paramcd + '). Longer time to event is the benefit here, so a curve that stays higher for longer favours that arm.'
      : 'Endpoint first: this is ' + paramLabel + ' (' + paramcd + '). Shorter time to event means the event happened sooner; the arms with earlier events are not better here.';
    var paras = [direction];
    if (nArms === 1) {
      var a = arms[0];
      paras.push(stats.N + ' subjects in a single arm. ' + stats.events + ' had the event; ' +
        stats.censored + ' were censored.');
      var med = a.km_median_days !== null ? fmt0(a.km_median_days) + ' days' : 'not reached';
      paras.push('Median time to event: ' + med + '.');
    } else {
      var armList = arms.map(function (x) { return x.name + ' ' + x.n; }).join(', ');
      paras.push(stats.N + ' subjects in ' + nArms + ' arms: ' + armList + '. ' +
        stats.events + ' had the event; ' + stats.censored + ' were censored.');
      arms.forEach(function (x) { claims[x.name + ' events'] = x.events; });
      var medTxt = arms.map(function (x) {
        return x.km_median_days !== null ? x.name + ' ' + fmt0(x.km_median_days) + ' days' : x.name + ' median not reached';
      }).join('; ');
      paras.push('Median time to event: ' + medTxt + '.');
      var at30 = arms.map(function (x) { return x.name + ' ' + x.at_risk['30']; }).join('; ');
      paras.push('The curves separate early and stay separated. At day 30, still at risk: ' + at30 + '.');
    }
    if (stats.median_aval_events !== null && stats.median_aval_censored !== null) {
      paras.push('Censoring happens late. Median time on study is ' + fmt1(stats.median_aval_events) +
        ' days among subjects who had the event and ' + fmt1(stats.median_aval_censored) +
        ' days among censored subjects, so most censoring is subjects who never had the event and were followed to the end.');
    }
    if (stats.early_censored_le14 > 0) {
      var split = Object.keys(stats.early_censored_by_arm)
        .filter(function (name) { return stats.early_censored_by_arm[name] > 0; })
        .map(function (name) { return name + ' ' + stats.early_censored_by_arm[name]; }).join(', ');
      paras.push('Flag: ' + stats.early_censored_le14 + ' subjects were censored in the first ' +
        EARLY_CENSOR_DAYS + ' days, the earliest on day ' + fmt0(stats.earliest_censor_day) +
        '. Early censoring like this is the first thing to check: it can be early dropout or loss to follow-up (' + split + ').');
    } else {
      paras.push('No subjects were censored in the first ' + EARLY_CENSOR_DAYS + ' days.');
    }
    paras.push(swimmerDesc ||
      'The swimmer plot shows the same pattern at subject level: long bars ending in open circles are censored subjects, short bars ending in black dots are events.');
    paras.push('What this read-out does not claim: no p-value, no hazard ratio, and no confidence interval were computed. The read-out describes the curves; it does not test them. No causal claim is made about why events were more frequent on any arm.');
    return { paras: paras, claims: claims };
  }

  /* ---- verification (port of _km_from_scratch / verify) ---- */

  function kmFromScratch(rows) {
    var times = sortedUniqueNumbers(rows.map(function (r) { return r.AVAL; }));
    var surv = 1.0, med = null;
    times.forEach(function (t) {
      var atRisk = rows.filter(function (r) { return r.AVAL >= t; }).length;
      var d = rows.filter(function (r) { return r.AVAL === t && r.CNSR === 0; }).length;
      if (atRisk && d) surv *= 1 - d / atRisk;
      if (med === null && surv <= 0.5) med = t;
    });
    return [med, pyRound(surv, 3)];
  }

  function verify(claims, adtte) {
    var out = [];
    function check(name, stated, actual, tol) {
      tol = tol || 0;
      var ok;
      if (stated === null && actual === null) ok = true;
      else if (typeof stated === 'number' || typeof actual === 'number') {
        ok = Math.abs(stated - actual) <= Math.max(tol, 1e-9);
      } else ok = stated === actual;
      out.push({ name: name, stated: stated, actual: actual, result: ok ? 'PASS' : 'FAIL' });
    }
    check('N subjects', claims.N, adtte.length);
    check('events', claims.events, adtte.filter(function (r) { return r.CNSR === 0; }).length);
    check('censored', claims.censored, adtte.filter(function (r) { return r.CNSR === 1; }).length);
    if (claims.median_aval_events !== null) {
      check('median AVAL, events', claims.median_aval_events,
        median(adtte.filter(function (r) { return r.CNSR === 0; }).map(function (r) { return r.AVAL; })));
    }
    if (claims.median_aval_censored !== null) {
      check('median AVAL, censored', claims.median_aval_censored,
        median(adtte.filter(function (r) { return r.CNSR === 1; }).map(function (r) { return r.AVAL; })));
    }
    check('early censored <=14d', claims.early_censored_le14,
      adtte.filter(function (r) { return r.CNSR === 1 && r.AVAL <= EARLY_CENSOR_DAYS; }).length);
    if (claims.earliest_censor_day !== null) {
      check('earliest censor day', claims.earliest_censor_day,
        Math.min.apply(null, adtte.filter(function (r) { return r.CNSR === 1; }).map(function (r) { return r.AVAL; })));
    }
    var early = adtte.filter(function (r) { return r.CNSR === 1 && r.AVAL <= EARLY_CENSOR_DAYS; });
    Object.keys(claims.early_censored_by_arm).forEach(function (arm) {
      check('early censored, ' + arm, claims.early_censored_by_arm[arm],
        early.filter(function (r) { return r.ARM === arm; }).length);
    });
    Object.keys(claims.arms).forEach(function (arm) {
      var c = claims.arms[arm];
      var g = adtte.filter(function (r) { return r.ARM === arm; });
      check(arm + ' n', c.n, g.length);
      check(arm + ' events', c.events, g.filter(function (r) { return r.CNSR === 0; }).length);
      check(arm + ' censored', c.censored, g.filter(function (r) { return r.CNSR === 1; }).length);
      var kf = kmFromScratch(g);
      check(arm + ' KM median', c.km_median_days, kf[0]);
      check(arm + ' at risk day 30', claims.at_risk_day30[arm],
        g.filter(function (r) { return r.AVAL >= AT_RISK_DAY; }).length);
      check(arm + ' final survival', claims.final_survival[arm], kf[1], 0.005);
    });
    return out;
  }

  /* ---- waterfall parameter pick (port of pick_waterfall_param) ----
   * Preference: PARAMCD PCHG / PCTCHG / CHG, then a PARAMCD containing
   * "PCHG" (e.g. PCHGSUM), then a PARAM containing "percent change".
   * The last step — any parameter with a numeric AVAL — is the ADRS
   * fallback for oddly-labelled response data. `strict` skips it: an
   * ADTR that carries only measurements (e.g. SUMDIAM, the sum of
   * target lesion diameters) must NOT be plotted as percent change —
   * a strict miss falls back to ADRS instead. */
  function pickWaterfallParam(rows, strict) {
    if (!rows || !rows.length) return null;
    var cols = Object.keys(rows[0]);
    if (cols.indexOf('PARAMCD') < 0 || cols.indexOf('PARAM') < 0 || cols.indexOf('AVAL') < 0) return null;
    var hasAval = function (sub) { return sub.some(function (r) { return !isMissing(r.AVAL); }); };
    var codes = ['PCHG', 'PCTCHG', 'CHG'];
    for (var i = 0; i < codes.length; i++) {
      var sub = rows.filter(function (r) { return String(r.PARAMCD) === codes[i]; });
      if (sub.length && hasAval(sub)) return { code: codes[i], rows: sub };
    }
    var allCodes = sortedUniqueStrings(rows.map(function (r) { return r.PARAMCD; }));
    for (var j = 0; j < allCodes.length; j++) {
      if (String(allCodes[j]).toUpperCase().indexOf('PCHG') < 0) continue;
      var sub2 = rows.filter(function (r) { return String(r.PARAMCD) === allCodes[j]; });
      if (sub2.length && hasAval(sub2)) return { code: allCodes[j], rows: sub2 };
    }
    var mask = rows.filter(function (r) { return String(r.PARAM).toLowerCase().indexOf('percent change') >= 0; });
    if (mask.length && hasAval(mask)) return { code: String(mask[0].PARAMCD), rows: mask };
    if (strict) return null;
    for (var k = 0; k < allCodes.length; k++) {
      var sub3 = rows.filter(function (r) { return String(r.PARAMCD) === allCodes[k]; });
      if (sub3.length && hasAval(sub3)) return { code: allCodes[k], rows: sub3 };
    }
    return null;
  }

  /* Percent-change source for the waterfall and spider plots.
   * ADTR first (strict: only a real percent-change parameter counts),
   * ADRS as the fallback. Returns { rows, code, source } or null. */
  function resolvePchgSource(adtr, adrs) {
    if (adtr && adtr.length) {
      var p = pickWaterfallParam(adtr, true);
      if (p) return { rows: p.rows, code: p.code, source: 'ADTR' };
    }
    if (adrs && adrs.length) {
      var q = pickWaterfallParam(adrs, false);
      if (q) return { rows: q.rows, code: q.code, source: 'ADRS' };
    }
    return null;
  }

  /* ---- swimmer plot data: group colours + response markers ---- */

  var MONTH_DAYS = 30.4375; // average month, for the swimmer's Months axis
  var STAGE_COLS = ['DSTAGE', 'STAGE', 'DISEASE_STAGE', 'CANCER_STAGE'];
  var DURABLE_DAYS = 183; // confirmed response >= 183 days (6 months)

  /* Bar colour grouping for the swimmer: a disease-stage column in ADSL
   * (or ADTTE) when one exists, else the treatment arm. Attaches GROUP to
   * every ADTTE row and returns { varName, varLabel }. */
  function stageLabel(v) {
    // numeric stages read as "Stage 3"; text stages pass through as-is
    if (typeof v === 'number' && !Number.isNaN(v)) return 'Stage ' + v;
    return String(v);
  }

  function resolveSwimGroup(adtte, adsl) {
    function findCol(rows) {
      if (!rows || !rows.length) return null;
      var upper = {};
      Object.keys(rows[0]).forEach(function (k) { upper[k.toUpperCase()] = k; });
      for (var i = 0; i < STAGE_COLS.length; i++) {
        if (upper[STAGE_COLS[i]]) return upper[STAGE_COLS[i]];
      }
      return null;
    }
    var colAdtte = findCol(adtte), colAdsl = findCol(adsl);
    var col = colAdtte || colAdsl;
    if (col) {
      var source = colAdtte ? adtte : adsl;
      var bySub = {};
      source.forEach(function (r) { bySub[String(r.USUBJID)] = r[col]; });
      adtte.forEach(function (r) {
        var v = bySub[String(r.USUBJID)];
        r.GROUP = isMissing(v) ? 'Not recorded' : stageLabel(v);
      });
      return { varName: col, varLabel: 'Disease Stage' };
    }
    adtte.forEach(function (r) { r.GROUP = r.ARM; });
    return { varName: 'ARM', varLabel: 'Treatment Arm' };
  }

  /* Response parameter for the swimmer markers: the ADRS parameter whose
   * AVALC carries response categories (CR/PR/SD/PD/NE). Preferred codes
   * first, then a PARAM mentioning response, then the most CR/PR rows. */
  function pickResponseParam(adrs) {
    if (!adrs || !adrs.length) return null;
    var cols = Object.keys(adrs[0]);
    if (cols.indexOf('PARAMCD') < 0 || cols.indexOf('AVALC') < 0) return null;
    var cats = { CR: 1, PR: 1, SD: 1, PD: 1, NE: 1 };
    var byCode = {};
    adrs.forEach(function (r) {
      if (isMissing(r.AVALC) || !cats[String(r.AVALC)]) return;
      var code = String(r.PARAMCD);
      if (!byCode[code]) byCode[code] = { code: code, param: String(r.PARAM || ''), rows: [], crpr: 0 };
      byCode[code].rows.push(r);
      if (String(r.AVALC) === 'CR' || String(r.AVALC) === 'PR') byCode[code].crpr++;
    });
    var codes = Object.keys(byCode);
    if (!codes.length) return null;
    var pref = ['OVR', 'BOR', 'RESP', 'ORR', 'OVRL'];
    for (var i = 0; i < pref.length; i++) if (byCode[pref[i]]) return byCode[pref[i]];
    for (var j = 0; j < codes.length; j++) {
      if (byCode[codes[j]].param.toLowerCase().indexOf('response') >= 0) return byCode[codes[j]];
    }
    codes.sort(function (a, b) { return byCode[b].crpr - byCode[a].crpr; });
    return byCode[codes[0]];
  }

  /* Study day of a response assessment: ADY when present; else ADT minus
   * the subject's treatment start date (TRTSDT, both SAS date numbers);
   * else null (no usable timing — markers are skipped for that row). */
  function responseDay(row, trtsdt) {
    if (!isMissing(row.ADY)) return row.ADY;
    if (!isMissing(row.ADT) && trtsdt !== null && !isMissing(trtsdt) &&
        typeof row.ADT === 'number' && typeof trtsdt === 'number') {
      return row.ADT - trtsdt;
    }
    return null;
  }

  /* Response markers per subject, from the response parameter's rows.
   * Episodes: a response episode starts at a PR/CR row and ends at the
   * next PD row; an episode still open at the last assessment has no end.
   * Markers: { day, kind } with kind 'CR' (red triangle, complete
   * response start), 'PR' (blue triangle, partial response start) or
   * 'END' (black circle, response episode end). A subject is a durable
   * responder when any episode lasted >= 183 days (end, or last response
   * day for an open episode, minus start). 'ongoing' is true when the
   * subject's last response assessment is CR/PR — the bar ends in an
   * arrow. Returns null when no subject has a marker with a usable day. */
  function swimmerMarkers(adrs, adtte, adsl) {
    var picked = pickResponseParam(adrs);
    if (!picked) return null;
    var trtsdtBySub = {};
    if (adsl) adsl.forEach(function (r) {
      if ('TRTSDT' in r) trtsdtBySub[String(r.USUBJID)] = r.TRTSDT;
    });
    var bySub = {};
    picked.rows.forEach(function (r) {
      var ts = trtsdtBySub[String(r.USUBJID)];
      var day = responseDay(r, ts === undefined ? null : ts);
      if (day === null) return;
      var u = String(r.USUBJID);
      if (!bySub[u]) bySub[u] = [];
      bySub[u].push({ day: day, cat: String(r.AVALC) });
    });
    var out = { code: picked.code, param: picked.param, bySubject: {}, nResponders: 0 };
    var anyMarker = false;
    Object.keys(bySub).forEach(function (u) {
      var rows = bySub[u].sort(function (a, b) { return a.day - b.day; });
      var markers = [], episodes = [], cur = null;
      rows.forEach(function (r) {
        if (r.cat === 'CR' || r.cat === 'PR') {
          if (!cur) {
            cur = { start: r.day, startCat: r.cat, lastResp: r.day, crDay: r.cat === 'CR' ? r.day : null };
            markers.push({ day: r.day, kind: r.cat });
          } else {
            cur.lastResp = r.day;
            if (r.cat === 'CR' && cur.crDay === null) {
              cur.crDay = r.day;
              markers.push({ day: r.day, kind: 'CR' });
            }
          }
        } else if (r.cat === 'PD') {
          if (cur) { cur.end = r.day; episodes.push(cur); markers.push({ day: r.day, kind: 'END' }); cur = null; }
        }
        // SD/NE rows neither start nor end an episode
      });
      if (cur) episodes.push(cur);
      var durable = episodes.some(function (ep) {
        var end = (ep.end !== undefined && ep.end !== null) ? ep.end : ep.lastResp;
        return end - ep.start >= DURABLE_DAYS;
      });
      var ongoing = !!cur; // last response assessment is CR/PR, no PD after
      if (markers.length) {
        anyMarker = true;
        out.bySubject[u] = { markers: markers, durable: durable, ongoing: ongoing };
        out.nResponders++;
      }
    });
    return anyMarker ? out : null;
  }

  /* ---- SVG figures ---- */

  function svgOpen(w, h) {
    return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + w + ' ' + h +
      '" width="100%" role="img" style="display:block;height:auto;font-family:inherit;">';
  }

  function axisTicks(min, max, count) {
    var span = max - min || 1;
    var step = Math.pow(10, Math.floor(Math.log10(span / count)));
    var err = (span / count) / step;
    if (err >= 7.5) step *= 10; else if (err >= 3.5) step *= 5; else if (err >= 1.5) step *= 2;
    var ticks = [];
    for (var v = Math.ceil(min / step) * step; v <= max + 1e-9; v += step) ticks.push(Math.round(v * 1e9) / 1e9);
    if (!ticks.length) ticks = [min, max];
    return ticks;
  }

  /* Kaplan-Meier figure. opts is optional and display-only:
   *   visible: [{arm, index}] — which arms to draw, with each arm's
   *     ORIGINAL index into stats.arms, so hiding an arm never re-colours
   *     the others. Default: all arms.
   *   preset: one of KM_PRESETS. Default: 'Classic' (the original look).
   *   showCI: draw the Greenwood log-log 95% band around each visible
   *     curve (its own survival probability only). Default: off.
   * Numbers never change here: curves, medians, at-risk counts and the
   * medians note all come from the same stats object as the narration. */
  function renderKM(adtte, stats, paramLabel, studyLabel, opts) {
    opts = opts || {};
    var P = KM_PRESETS[opts.preset] || KM_PRESETS.Classic;
    var visible = opts.visible || stats.arms.map(function (a, i) { return { arm: a, index: i }; });
    var showCI = !!opts.showCI;
    var fs = function (v) { return (v * P.fontScale).toFixed(1); }; // preset font scale
    var W = 960;
    var L = 170, R = 30, T = 64; // wide left margin: at-risk arm names sit left of the plot
    var atRiskRows = visible.length;
    var atRiskH = P.riskPad + atRiskRows * P.rowH;
    var plotW = W - L - R, plotH = 400;
    var H2 = T + plotH + atRiskH + 34 + 30 + (showCI ? 18 : 0);
    var xmax = Math.max(1, Math.max.apply(null, visible.map(function (x) { return x.arm.max_aval; })));
    var x = function (v) { return L + (v / xmax) * plotW; };
    var y = function (s) { return T + (1 - s / 1.05) * plotH; };
    var s = svgOpen(W, H2);
    s += '<text x="' + (W / 2) + '" y="26" text-anchor="middle" font-size="' + fs(16) + '" font-weight="bold" fill="#1c2733">Kaplan-Meier: ' + esc(paramLabel) + ' by Treatment Arm</text>';
    s += '<text x="' + (W / 2) + '" y="46" text-anchor="middle" font-size="' + fs(12.5) + '" fill="#5b6b7a">' + esc(studyLabel) + '</text>';
    // grid + y ticks (Journal: no gridlines, just the axis numbers)
    var gridColor = P.grid === 'faint' ? '#eef1f4' : '#e3e8ee';
    [0, 0.25, 0.5, 0.75, 1.0].forEach(function (v) {
      if (P.grid !== 'none') {
        s += '<line x1="' + L + '" y1="' + y(v) + '" x2="' + (W - R) + '" y2="' + y(v) + '" stroke="' + gridColor + '" stroke-width="1"/>';
      }
      s += '<text x="' + (L - 8) + '" y="' + (y(v) + 4) + '" text-anchor="end" font-size="' + fs(11.5) + '" fill="#5b6b7a">' + v.toFixed(2).replace(/0$/, '') + '</text>';
    });
    // 0.5 reference line
    s += '<line x1="' + L + '" y1="' + y(0.5) + '" x2="' + (W - R) + '" y2="' + y(0.5) + '" stroke="#9ca3af" stroke-width="1" stroke-dasharray="5,4"/>';
    // x ticks
    axisTicks(0, xmax, 8).forEach(function (v) {
      s += '<line x1="' + x(v) + '" y1="' + (T + plotH) + '" x2="' + x(v) + '" y2="' + (T + plotH + 5) + '" stroke="#5b6b7a" stroke-width="1"/>';
      s += '<text x="' + x(v) + '" y="' + (T + plotH + 20) + '" text-anchor="middle" font-size="' + fs(11.5) + '" fill="#5b6b7a">' + v + '</text>';
    });
    s += '<text x="' + (L + plotW / 2) + '" y="' + (T + plotH + P.labelY) + '" text-anchor="middle" font-size="' + fs(12.5) + '" fill="#1c2733">Days from treatment start</text>';
    s += '<text x="18" y="' + (T + plotH / 2) + '" text-anchor="middle" font-size="' + fs(12.5) + '" fill="#1c2733" transform="rotate(-90 18 ' + (T + plotH / 2) + ')">Event-free proportion</text>';
    // spines: full box (Classic/Bold) or left + bottom only (Journal/Minimal)
    if (P.spine === 'full') {
      s += '<rect x="' + L + '" y="' + T + '" width="' + plotW + '" height="' + plotH + '" fill="none" stroke="#9ca3af" stroke-width="1"/>';
    } else {
      s += '<line x1="' + L + '" y1="' + (T + plotH) + '" x2="' + (W - R) + '" y2="' + (T + plotH) + '" stroke="#9ca3af" stroke-width="1"/>';
      s += '<line x1="' + L + '" y1="' + T + '" x2="' + L + '" y2="' + (T + plotH) + '" stroke="#9ca3af" stroke-width="1"/>';
    }
    // 95% CI bands first, so the curves sit on top of them. The band is
    // a step polygon: it follows the curve's steps (constant between
    // event times), upper edge forward, lower edge back.
    if (showCI) {
      visible.forEach(function (v) {
        var g = adtte.filter(function (r) { return r.ARM === v.arm.name; });
        var ci = kmCurveCI(g);
        var color = armColor(v.arm.name, v.index);
        var up = [], dn = [];
        for (var k = 0; k < ci.t.length; k++) {
          up.push([x(ci.t[k]), y(ci.hi[k])]);
          dn.push([x(ci.t[k]), y(ci.lo[k])]);
          if (k + 1 < ci.t.length) {
            up.push([x(ci.t[k + 1]), y(ci.hi[k])]);
            dn.push([x(ci.t[k + 1]), y(ci.lo[k])]);
          }
        }
        dn.reverse();
        var poly = up.concat(dn).map(function (p) { return p[0].toFixed(1) + ',' + p[1].toFixed(1); }).join(' ');
        s += '<polygon data-kind="ci-band" data-arm="' + esc(v.arm.name) + '" points="' + poly + '" fill="' + color + '" opacity="0.15" stroke="none"/>';
      });
    }
    // curves
    visible.forEach(function (v) {
      var arm = v.arm;
      var g = adtte.filter(function (r) { return r.ARM === arm.name; });
      var pts = kmCurve(g);
      var color = armColor(arm.name, v.index);
      var d = 'M ' + x(0).toFixed(1) + ' ' + y(1).toFixed(1);
      for (var k = 1; k < pts.t.length; k++) {
        d += ' H ' + x(pts.t[k]).toFixed(1) + ' V ' + y(pts.s[k]).toFixed(1);
      }
      s += '<path data-kind="curve" data-arm="' + esc(arm.name) + '" d="' + d + '" fill="none" stroke="' + color + '" stroke-width="' + P.lineWidth + '"/>';
      // censor ticks: small vertical marks on the curve at censoring times
      g.forEach(function (r) {
        if (r.CNSR !== 1) return;
        var idx = pts.t.indexOf(r.AVAL);
        if (idx < 0) return;
        var cx = x(r.AVAL), cy = y(pts.s[idx]);
        s += '<line x1="' + cx.toFixed(1) + '" y1="' + (cy - P.tickH).toFixed(1) + '" x2="' + cx.toFixed(1) + '" y2="' + (cy + P.tickH).toFixed(1) + '" stroke="' + color + '" stroke-width="' + P.tickW + '" opacity="0.75"/>';
      });
      // median marker (Minimal keeps the dot, drops the dashed line)
      if (arm.km_median_days !== null) {
        var mx = x(arm.km_median_days);
        if (P.medianLines) {
          s += '<line x1="' + mx.toFixed(1) + '" y1="' + T + '" x2="' + mx.toFixed(1) + '" y2="' + (T + plotH) + '" stroke="' + color + '" stroke-width="1" stroke-dasharray="2,3" opacity="0.7"/>';
        }
        s += '<circle cx="' + mx.toFixed(1) + '" cy="' + y(0.5).toFixed(1) + '" r="4.5" fill="' + color + '"/>';
      }
    });
    // legend: lower-left inside the plot (Classic/Minimal/Bold), or
    // upper-right in a white box (Journal — the curves start top-left,
    // so the top-right is empty early and the box keeps text legible)
    var legendLabel = function (arm) {
      return esc(arm.name) + ' (n=' + arm.n + ', events=' + arm.events + ', censored=' + arm.censored + ')';
    };
    if (P.legend === 'upper-right') {
      var boxW = 0;
      visible.forEach(function (v) {
        var len = v.arm.name.length + (' (n=' + v.arm.n + ', events=' + v.arm.events + ', censored=' + v.arm.censored + ')').length;
        boxW = Math.max(boxW, len * 5.8 * P.fontScale + 48);
      });
      boxW = Math.min(boxW, plotW * 0.55);
      var boxH = 12 + visible.length * P.rowH + 6;
      var bx = W - R - boxW - 6, by = T + 8;
      s += '<rect x="' + bx.toFixed(1) + '" y="' + by.toFixed(1) + '" width="' + boxW.toFixed(1) + '" height="' + boxH.toFixed(1) + '" fill="#fff" opacity="0.92" stroke="#d1d5db" stroke-width="1" rx="6"/>';
      visible.forEach(function (v, i) {
        var color = armColor(v.arm.name, v.index);
        var yy = by + 12 + i * P.rowH + P.rowH / 2;
        s += '<line x1="' + (bx + 10) + '" y1="' + yy.toFixed(1) + '" x2="' + (bx + 30) + '" y2="' + yy.toFixed(1) + '" stroke="' + color + '" stroke-width="' + P.lineWidth + '"/>';
        s += '<text x="' + (bx + 36) + '" y="' + (yy + 4).toFixed(1) + '" font-size="' + fs(12) + '" fill="#1c2733">' + legendLabel(v.arm) + '</text>';
      });
    } else {
      var ly = T + plotH - 18 - visible.length * P.rowH;
      visible.forEach(function (v, i) {
        var color = armColor(v.arm.name, v.index);
        var yy = ly + i * P.rowH;
        s += '<line x1="' + (L + 12) + '" y1="' + yy + '" x2="' + (L + 34) + '" y2="' + yy + '" stroke="' + color + '" stroke-width="' + P.lineWidth + '"/>';
        s += '<text x="' + (L + 40) + '" y="' + (yy + 4) + '" font-size="' + fs(12) + '" fill="#1c2733">' + legendLabel(v.arm) + '</text>';
      });
    }
    // at-risk table under the axes (visible arms only)
    var ay = T + plotH + P.riskGap;
    s += '<text x="' + (L - 8) + '" y="' + ay + '" text-anchor="end" font-size="' + fs(12) + '" font-weight="bold" fill="#1c2733">At risk</text>';
    AT_RISK_DAYS.forEach(function (d) {
      s += '<text x="' + x(d) + '" y="' + ay + '" text-anchor="middle" font-size="' + fs(11.5) + '" fill="#5b6b7a">' + d + '</text>';
    });
    visible.forEach(function (v, i) {
      var arm = v.arm;
      var yy = ay + P.rowH + i * P.rowH;
      var color = armColor(arm.name, v.index);
      s += '<text data-arm="' + esc(arm.name) + '" x="' + (L - 8) + '" y="' + yy + '" text-anchor="end" font-size="' + fs(11.5) + '" fill="' + color + '">' + esc(arm.name) + '</text>';
      AT_RISK_DAYS.forEach(function (d) {
        s += '<text x="' + x(d) + '" y="' + yy + '" text-anchor="middle" font-size="' + fs(11.5) + '" fill="#1c2733">' + arm.at_risk[String(d)] + '</text>';
      });
    });
    // medians note below the axes (mirrors the CLI: below the axes, not inside)
    var medTxt = visible.map(function (v) {
      var a = v.arm;
      return a.km_median_days !== null ? a.name + ' ' + fmt0(a.km_median_days) + ' days' : a.name + ' not reached';
    }).join(', ');
    if (showCI) {
      s += '<text x="' + (W / 2) + '" y="' + (H2 - 30) + '" text-anchor="middle" font-size="' + fs(12) + '" fill="#5b6b7a">Shaded band: 95% CI of the survival probability (Greenwood, log–log transform).</text>';
    }
    s += '<text x="' + (W / 2) + '" y="' + (H2 - 12) + '" text-anchor="middle" font-size="' + fs(13) + '" font-style="italic" fill="#374151">Medians: ' + esc(medTxt) + '.</text>';
    s += '</svg>';
    return s;
  }

  /* Swimmer plot in the reference style: one bar per subject, longest
   * first, coloured by disease stage (or treatment arm when no stage
   * column exists), x-axis in Months, response markers on the bars —
   * red triangle = complete response start, blue triangle = partial
   * response start, black circle = response episode end, arrow =
   * continued response, black square (left of the bar) = durable
   * responder — and a right-side legend for the markers that occur.
   * The marker legend sits at the right of the plot; the x-axis runs to
   * 1.4x the longest bar so no bar end or marker ever hides behind it.
   * Returns { svg, groups: [{name, color, n}], groupLabel, caption }. */
  function renderSwimmer(adtte, stats, paramLabel, studyLabel, groupInfo, markers) {
    groupInfo = groupInfo || { varName: 'ARM', varLabel: 'Treatment Arm' };
    var groupNames = sortedUniqueStrings(adtte.map(function (r) { return r.GROUP || r.ARM; }));
    var groupIndex = {};
    groupNames.forEach(function (g, i) { groupIndex[g] = i; });
    var groups = groupNames.map(function (g) {
      return { name: g, color: armColor(g, groupIndex[g]),
               n: adtte.filter(function (r) { return (r.GROUP || r.ARM) === g; }).length };
    });
    /* Longest bar first, like the reference. */
    var rows = adtte.slice().sort(function (a, b) { return b.AVAL - a.AVAL; });
    var W = 960;
    var L = 70, R = 30, T = 64;
    var rowH = rows.length > 100 ? 6 : 7;
    var plotH = rows.length * rowH;
    var H = T + plotH + 52 + 14; // x labels only; the group legend is HTML below
    var maxMonths = Math.max.apply(null, rows.map(function (r) { return r.AVAL / MONTH_DAYS; }));
    var xmax = Math.max(1, maxMonths * 1.4 + 0.5);
    var plotW = W - L - R;
    var x = function (m) { return L + ((m + 1) / (xmax + 1)) * plotW; }; // months, axis from -1
    var s = svgOpen(W, H);
    s += '<text x="' + (W / 2) + '" y="26" text-anchor="middle" font-size="16" font-weight="bold" fill="#1c2733">Swimmer Plot: ' + esc(paramLabel) + '</text>';
    s += '<text x="' + (W / 2) + '" y="46" text-anchor="middle" font-size="12.5" fill="#5b6b7a">' + esc(studyLabel) + '. One bar per subject, coloured by ' + esc(groupInfo.varLabel.toLowerCase()) + '.</text>';
    axisTicks(0, xmax, 8).forEach(function (v) {
      s += '<line x1="' + x(v) + '" y1="' + T + '" x2="' + x(v) + '" y2="' + (T + plotH) + '" stroke="#e3e8ee" stroke-width="1"/>';
      s += '<text x="' + x(v) + '" y="' + (T + plotH + 20) + '" text-anchor="middle" font-size="11.5" fill="#5b6b7a">' + v + '</text>';
    });
    s += '<text x="' + (L + plotW / 2) + '" y="' + (T + plotH + 40) + '" text-anchor="middle" font-size="12.5" fill="#1c2733">Months</text>';
    s += '<text x="18" y="' + (T + plotH / 2) + '" text-anchor="middle" font-size="12.5" fill="#1c2733" transform="rotate(-90 18 ' + (T + plotH / 2) + ')">Subjects Received Study Drug</text>';
    /* Which marker kinds actually occur — the legend lists only those. */
    var seen = {};
    rows.forEach(function (row, yi) {
      var yy = T + yi * rowH + rowH / 2;
      var grp = row.GROUP || row.ARM;
      var color = armColor(grp, groupIndex[grp]);
      var months = row.AVAL / MONTH_DAYS;
      var x0 = x(0), xEnd = x(months);
      s += '<rect data-bar="1" x="' + x0.toFixed(1) + '" y="' + (yy - rowH * 0.35).toFixed(1) + '" width="' + Math.max(0, xEnd - x0).toFixed(1) +
        '" height="' + (rowH * 0.7).toFixed(1) + '" fill="' + color + '" opacity="0.85"><title>' +
        esc(String(row.USUBJID)) + ' — ' + esc(String(grp)) + ': ' + row.AVAL + ' days (' + fmt1(months) + ' months)</title></rect>';
      var m = markers && markers.bySubject[String(row.USUBJID)];
      if (m && m.durable) {
        var sx = x(-0.45); // just left of the axis, like the reference
        var sq = Math.max(4, Math.min(9, rowH - 1)); // fit the row: taller squares merge into a solid bar on dense plots
        s += '<rect data-kind="durable" x="' + (sx - sq / 2).toFixed(1) + '" y="' + (yy - sq / 2).toFixed(1) + '" width="' + sq + '" height="' + sq + '" fill="#000"><title>' +
          esc(String(row.USUBJID)) + ' — Durable Responder (confirmed response >= ' + DURABLE_DAYS + ' days)</title></rect>';
        seen.square = true;
      }
      if (m) {
        m.markers.forEach(function (mk) {
          /* A marker day past the bar end (inconsistent data) is clamped
           * to the bar end; the title still states the true day. */
          var mx = x(Math.min(mk.day, row.AVAL) / MONTH_DAYS);
          if (mk.kind === 'CR' || mk.kind === 'PR') {
            var triColor = mk.kind === 'CR' ? '#dc2626' : '#2563eb';
            var label = mk.kind === 'CR' ? 'Complete response start' : 'Partial response start';
            s += '<polygon data-kind="' + mk.kind.toLowerCase() + '" points="' +
              mx.toFixed(1) + ',' + (yy - 7).toFixed(1) + ' ' + (mx - 6).toFixed(1) + ',' + (yy + 5).toFixed(1) + ' ' + (mx + 6).toFixed(1) + ',' + (yy + 5).toFixed(1) +
              '" fill="' + triColor + '"><title>' + esc(String(row.USUBJID)) + ' — ' + label + ', day ' + mk.day + ' (' + fmt1(mk.day / MONTH_DAYS) + ' months)</title></polygon>';
            seen[mk.kind.toLowerCase()] = true;
          } else { // END: response episode end
            s += '<circle data-kind="end" cx="' + mx.toFixed(1) + '" cy="' + yy.toFixed(1) + '" r="3.5" fill="#000"><title>' +
              esc(String(row.USUBJID)) + ' — Response episode end, day ' + mk.day + ' (' + fmt1(mk.day / MONTH_DAYS) + ' months)</title></circle>';
            seen.end = true;
          }
        });
      }
      /* Bar end: black dot for an event, arrow for a still-responding
       * censored subject, open circle for other censored subjects. A
       * response-episode end already drawn at the bar end is not doubled. */
      var endAtBarEnd = m && m.markers.some(function (mk) { return mk.kind === 'END' && Math.abs(mk.day - row.AVAL) < 1; });
      if (row.CNSR === 0) {
        if (!endAtBarEnd) {
          s += '<circle data-kind="event" cx="' + xEnd.toFixed(1) + '" cy="' + yy.toFixed(1) + '" r="3.5" fill="#000"><title>' + esc(String(row.USUBJID)) + ' — Event, day ' + row.AVAL + '</title></circle>';
          seen.event = true;
        }
      } else if (row.CNSR === 1) {
        if (m && m.ongoing) {
          s += '<line x1="' + xEnd.toFixed(1) + '" y1="' + yy.toFixed(1) + '" x2="' + (xEnd + 12).toFixed(1) + '" y2="' + yy.toFixed(1) + '" stroke="#1c2733" stroke-width="2"/>';
          s += '<polygon data-kind="arrow" points="' + (xEnd + 14).toFixed(1) + ',' + yy.toFixed(1) + ' ' + (xEnd + 7).toFixed(1) + ',' + (yy - 4).toFixed(1) + ' ' + (xEnd + 7).toFixed(1) + ',' + (yy + 4).toFixed(1) + '" fill="#1c2733"><title>' + esc(String(row.USUBJID)) + ' — Continued response (censored, day ' + row.AVAL + ')</title></polygon>';
          seen.arrow = true;
        } else {
          s += '<circle data-kind="censored" cx="' + xEnd.toFixed(1) + '" cy="' + yy.toFixed(1) + '" r="3.5" fill="white" stroke="#000" stroke-width="1.2"><title>' + esc(String(row.USUBJID)) + ' — Censored, day ' + row.AVAL + '</title></circle>';
          seen.censored = true;
        }
      }
    });
    /* Right-side legend, vertically centred, listing only the markers
     * that occur. The axis runs wide enough that no bar end or marker
     * ever hides behind the box. */
    var legendItems = [];
    if (seen.cr) legendItems.push({ glyph: 'cr', label: 'Complete response start' });
    if (seen.pr) legendItems.push({ glyph: 'pr', label: 'Partial response start' });
    if (seen.end) legendItems.push({ glyph: 'end', label: 'Response episode end' });
    if (seen.arrow) legendItems.push({ glyph: 'arrow', label: 'Continued response' });
    if (seen.square) legendItems.push({ glyph: 'square', label: 'Durable Responder' });
    if (seen.event) legendItems.push({ glyph: 'event', label: 'Event' });
    if (seen.censored) legendItems.push({ glyph: 'censored', label: 'Censored (still on study)' });
    if (legendItems.length) {
      var itemH = 20, pad = 10, boxW = 212;
      var boxH = pad * 2 + legendItems.length * itemH;
      var bx = W - R - boxW;
      var by = T + (plotH - boxH) / 2;
      if (by < T + 8) by = T + 8;
      if (by + boxH > T + plotH - 8) by = T + plotH - boxH - 8;
      s += '<g class="marker-legend"><rect x="' + bx + '" y="' + by.toFixed(1) + '" width="' + boxW + '" height="' + boxH + '" fill="#fff" stroke="#d1d5db" stroke-width="1" rx="6"/>';
      legendItems.forEach(function (it, i) {
        var iy = by + pad + i * itemH + itemH / 2;
        var gx = bx + 16;
        if (it.glyph === 'cr' || it.glyph === 'pr') {
          var c = it.glyph === 'cr' ? '#dc2626' : '#2563eb';
          s += '<polygon points="' + gx + ',' + (iy - 6) + ' ' + (gx - 5.5) + ',' + (iy + 4.5) + ' ' + (gx + 5.5) + ',' + (iy + 4.5) + '" fill="' + c + '"/>';
        } else if (it.glyph === 'end' || it.glyph === 'event') {
          s += '<circle cx="' + gx + '" cy="' + iy + '" r="3.5" fill="#000"/>';
        } else if (it.glyph === 'arrow') {
          s += '<line x1="' + (gx - 8) + '" y1="' + iy + '" x2="' + (gx + 6) + '" y2="' + iy + '" stroke="#1c2733" stroke-width="2"/>';
          s += '<polygon points="' + (gx + 9) + ',' + iy + ' ' + (gx + 3) + ',' + (iy - 3.5) + ' ' + (gx + 3) + ',' + (iy + 3.5) + '" fill="#1c2733"/>';
        } else if (it.glyph === 'square') {
          s += '<rect x="' + (gx - 4.5) + '" y="' + (iy - 4.5) + '" width="9" height="9" fill="#000"/>';
        } else if (it.glyph === 'censored') {
          s += '<circle cx="' + gx + '" cy="' + iy + '" r="3.5" fill="white" stroke="#000" stroke-width="1.2"/>';
        }
        s += '<text x="' + (bx + 30) + '" y="' + (iy + 4) + '" font-size="12" fill="#1c2733">' + esc(it.label) + '</text>';
      });
      s += '</g>';
    }
    s += '</svg>';
    return {
      svg: s,
      groups: groups,
      groupLabel: groupInfo.varLabel,
      caption: markers
        ? 'A Durable Responder is a subject who has confirmed response for at least ' + DURABLE_DAYS + ' days (6 months).'
        : null
    };
  }

  /* One value per subject: the best (smallest) percent change, with its
   * response category. For single-visit ADRS this is the only value, so it
   * matches the CLI exactly; for multi-visit ADRS it is the standard
   * best-response waterfall instead of one bar per visit. */
  function bestPerSubject(rows) {
    var bySub = {};
    rows.forEach(function (r) {
      if (isMissing(r.AVAL)) return;
      var k = String(r.USUBJID);
      if (!bySub[k] || r.AVAL < bySub[k].AVAL) bySub[k] = r;
    });
    return Object.keys(bySub).map(function (k) { return bySub[k]; })
      .sort(function (a, b) { return a.AVAL - b.AVAL; });
  }

  /* pchg is the resolved percent-change source { rows, code, source }
   * from resolvePchgSource; borMap is borBySubject(adrs) or null.
   * Bar colours come from the row's own AVALC when present, else from
   * the subject's best overall response in ADRS — ADTR rows carry no
   * response category, so without the BOR fallback every ADTR bar
   * would be grey. */
  function renderWaterfall(pchg, paramLabel, borMap) {
    if (!pchg) {
      return { svg: null, note: 'No usable percent-change parameter found in ADTR or ADRS; waterfall skipped.' };
    }
    var sub = bestPerSubject(pchg.rows);
    var W = 960, H = 480;
    var L = 70, R = 30, T = 64, B = 64;
    var plotW = W - L - R, plotH = H - T - B;
    var minV = Math.min.apply(null, sub.map(function (r) { return r.AVAL; }));
    var maxV = Math.max.apply(null, sub.map(function (r) { return r.AVAL; }));
    var span = maxV - minV || 1;
    var pad = Math.max(5, span * 0.06);
    var ymin = Math.min(0, minV) - pad, ymax = Math.max(0, maxV) + pad;
    var y = function (v) { return T + (1 - (v - ymin) / (ymax - ymin)) * plotH; };
    var slot = plotW / sub.length;
    var s = svgOpen(W, H);
    s += '<text x="' + (W / 2) + '" y="26" text-anchor="middle" font-size="16" font-weight="bold" fill="#1c2733">Waterfall Plot: ' +
      esc(paramLabel) + ' (' + esc(pchg.source) + ' ' + esc(pchg.code) + ', n=' + sub.length + ')</text>';
    s += '<text x="' + (W / 2) + '" y="46" text-anchor="middle" font-size="12.5" fill="#5b6b7a">Percent change from baseline, coloured by response</text>';
    axisTicks(ymin, ymax, 6).forEach(function (v) {
      s += '<line x1="' + L + '" y1="' + y(v) + '" x2="' + (W - R) + '" y2="' + y(v) + '" stroke="#e3e8ee" stroke-width="1"/>';
      s += '<text x="' + (L - 8) + '" y="' + (y(v) + 4) + '" text-anchor="end" font-size="11.5" fill="#5b6b7a">' + v + '</text>';
    });
    s += '<line x1="' + L + '" y1="' + y(0) + '" x2="' + (W - R) + '" y2="' + y(0) + '" stroke="#374151" stroke-width="1"/>';
    if (-30 >= ymin && -30 <= ymax) {
      s += '<line x1="' + L + '" y1="' + y(-30) + '" x2="' + (W - R) + '" y2="' + y(-30) + '" stroke="' + respColor('CR') + '" stroke-width="1.2" stroke-dasharray="6,4"/>';
      s += '<text x="' + (W - R - 4) + '" y="' + (y(-30) - 6) + '" text-anchor="end" font-size="11.5" fill="' + respColor('CR') + '">-30% (partial response threshold)</text>';
    }
    if (20 >= ymin && 20 <= ymax) {
      s += '<line x1="' + L + '" y1="' + y(20) + '" x2="' + (W - R) + '" y2="' + y(20) + '" stroke="' + respColor('PD') + '" stroke-width="1.2" stroke-dasharray="6,4"/>';
      s += '<text x="' + (W - R - 4) + '" y="' + (y(20) - 6) + '" text-anchor="end" font-size="11.5" fill="' + respColor('PD') + '">+20% (progression threshold)</text>';
    }
    sub.forEach(function (r, i) {
      var cat = (!isMissing(r.AVALC)) ? String(r.AVALC)
        : (borMap && borMap.bor[String(r.USUBJID)] !== undefined ? BOR_CATS[borMap.bor[String(r.USUBJID)]] : '');
      var color = respColor(cat);
      var bx = L + i * slot + slot * 0.1;
      var bw = slot * 0.8;
      var y0 = y(0), y1 = y(r.AVAL);
      s += '<rect x="' + bx.toFixed(1) + '" y="' + Math.min(y0, y1).toFixed(1) + '" width="' + bw.toFixed(1) +
        '" height="' + Math.abs(y1 - y0).toFixed(1) + '" fill="' + color + '"><title>' +
        esc(String(r.USUBJID)) + ': ' + r.AVAL + '% (' + (cat || 'no response recorded') + ')</title></rect>';
    });
    s += '<text x="' + (L + plotW / 2) + '" y="' + (H - 24) + '" text-anchor="middle" font-size="12.5" fill="#1c2733">Subjects (sorted by best percent change)</text>';
    s += '<text x="18" y="' + (T + plotH / 2) + '" text-anchor="middle" font-size="12.5" fill="#1c2733" transform="rotate(-90 18 ' + (T + plotH / 2) + ')">Percent change from baseline (%)</text>';
    s += '</svg>';
    return { svg: s, note: 'Waterfall from ' + pchg.source + ' parameter ' + pchg.code + ' (best change per subject, n=' + sub.length + ').' };
  }

  /* ---- spider plot (web-only; no CLI equivalent) ---- */

  /* Group the resolved percent-change rows by subject, timepoints in
   * ADY order when ADY is present (study day — the same ADY-first
   * convention responseDay uses for the swimmer markers), else VISITNUM
   * order (AVISITNUM, then first-appearance order of AVISIT as
   * fallbacks). Returns { code, visits: [{key, label}], subjects:
   * [{ usubjid, arm, points: [{visit, value}] }], nSubjects, nObs,
   * singleVisit }. A subject's line is drawn as runs of consecutive visit
   * indexes — it breaks across a missing visit and is never joined over
   * the gap. Duplicate rows for one subject+visit keep the first only. */
  function buildSpiderSeries(rows, code, armBySubject) {
    if (!rows || !rows.length) return null;
    rows = rows.filter(function (r) { return !isMissing(r.AVAL); });
    if (!rows.length) return null;
    var hasAdy = rows.some(function (r) { return 'ADY' in r && !isMissing(r.ADY); });
    var hasVisitNum = !hasAdy && rows.some(function (r) { return 'VISITNUM' in r && !isMissing(r.VISITNUM); });
    var hasAvisitNum = !hasAdy && !hasVisitNum && rows.some(function (r) { return 'AVISITNUM' in r && !isMissing(r.AVISITNUM); });
    var visitKey = function (r) {
      if (hasAdy) return r.ADY;
      if (hasVisitNum) return r.VISITNUM;
      if (hasAvisitNum) return r.AVISITNUM;
      return null;
    };
    /* Distinct visits, in key order, labelled with AVISIT (first seen).
     * With an ADY key the label is still the visit name when present,
     * else "Day <ADY>". */
    var visitMap = {};
    rows.forEach(function (r) {
      var k = visitKey(r);
      var label = (!isMissing(r.AVISIT)) ? String(r.AVISIT)
        : (hasAdy ? ('Day ' + k) : ('Visit ' + k));
      if (k === null) k = label; // no numeric visit column: key on the label
      if (!visitMap[k]) visitMap[k] = { key: k, label: label };
    });
    var visits = Object.keys(visitMap).map(function (k) { return visitMap[k]; });
    visits.sort(function (a, b) {
      var na = Number(a.key), nb = Number(b.key);
      if (!isNaN(na) && !isNaN(nb)) return na - nb;
      return String(a.key) < String(b.key) ? -1 : 1;
    });
    var visitIndex = {};
    visits.forEach(function (v, i) { visitIndex[v.key] = i; });
    var bySub = {};
    rows.forEach(function (r) {
      var k = visitKey(r);
      if (k === null) k = String(r.AVISIT);
      var vi = visitIndex[k];
      if (vi === undefined) return;
      var u = String(r.USUBJID);
      if (!bySub[u]) bySub[u] = { usubjid: u, arm: armBySubject[u] || 'Unknown', points: [] };
      var seen = bySub[u].points.some(function (p) { return p.visit === vi; });
      if (!seen) bySub[u].points.push({ visit: vi, value: r.AVAL });
    });
    var subjects = Object.keys(bySub).map(function (u) { return bySub[u]; });
    subjects.forEach(function (s) { s.points.sort(function (a, b) { return a.visit - b.visit; }); });
    subjects.sort(function (a, b) { return a.usubjid < b.usubjid ? -1 : 1; });
    var singleVisit = subjects.every(function (s) { return s.points.length <= 1; });
    return { code: code, visits: visits, subjects: subjects,
             nSubjects: subjects.length, nObs: rows.length, singleVisit: singleVisit };
  }

  function renderSpider(pchg, adtte, stats, paramLabel) {
    var armBySub = {};
    adtte.forEach(function (r) { armBySub[String(r.USUBJID)] = r.ARM; });
    var series = pchg ? buildSpiderSeries(pchg.rows, pchg.code, armBySub) : null;
    if (!series) {
      return { svg: null, note: 'No usable percent-change parameter found in ADTR or ADRS; spider plot skipped.', series: null };
    }
    var armIndex = {};
    stats.arms.forEach(function (a, i) { armIndex[a.name] = i; });
    var W = 960, H = 520;
    var L = 70, R = 30, T = 64, B = 64;
    var nVisits = series.visits.length;
    var legH = 20 * stats.arms.length;
    var totalH = H + legH + 14; // legend sits below the x-axis, never over the lines
    var plotW = W - L - R, plotH = H - T - B;
    var vals = [];
    series.subjects.forEach(function (s) { s.points.forEach(function (p) { vals.push(p.value); }); });
    var minV = Math.min.apply(null, vals), maxV = Math.max.apply(null, vals);
    var span = maxV - minV || 1;
    var pad = Math.max(5, span * 0.06);
    var ymin = Math.min(0, minV) - pad, ymax = Math.max(0, maxV) + pad;
    var x = function (vi) {
      return nVisits > 1 ? L + (vi / (nVisits - 1)) * plotW : L + plotW / 2;
    };
    var y = function (v) { return T + (1 - (v - ymin) / (ymax - ymin)) * plotH; };
    var s = svgOpen(W, totalH);
    s += '<text x="' + (W / 2) + '" y="26" text-anchor="middle" font-size="16" font-weight="bold" fill="#1c2733">Spider Plot: ' +
      esc(paramLabel) + ' (' + esc(series.code) + ', n=' + series.nSubjects + ' subjects, ' + series.nObs + ' observations)</text>';
    s += '<text x="' + (W / 2) + '" y="46" text-anchor="middle" font-size="12.5" fill="#5b6b7a">Percent change from baseline over visits, one line per subject, coloured by arm</text>';
    axisTicks(ymin, ymax, 6).forEach(function (v) {
      s += '<line x1="' + L + '" y1="' + y(v) + '" x2="' + (W - R) + '" y2="' + y(v) + '" stroke="#e3e8ee" stroke-width="1"/>';
      s += '<text x="' + (L - 8) + '" y="' + (y(v) + 4) + '" text-anchor="end" font-size="11.5" fill="#5b6b7a">' + v + '</text>';
    });
    s += '<line x1="' + L + '" y1="' + y(0) + '" x2="' + (W - R) + '" y2="' + y(0) + '" stroke="#374151" stroke-width="1"/>';
    if (-30 >= ymin && -30 <= ymax) {
      s += '<line x1="' + L + '" y1="' + y(-30) + '" x2="' + (W - R) + '" y2="' + y(-30) + '" stroke="' + respColor('CR') + '" stroke-width="1.2" stroke-dasharray="6,4"/>';
      s += '<text x="' + (W - R - 4) + '" y="' + (y(-30) - 6) + '" text-anchor="end" font-size="11.5" fill="' + respColor('CR') + '">-30% (partial response threshold)</text>';
    }
    if (20 >= ymin && 20 <= ymax) {
      s += '<line x1="' + L + '" y1="' + y(20) + '" x2="' + (W - R) + '" y2="' + y(20) + '" stroke="' + respColor('PD') + '" stroke-width="1.2" stroke-dasharray="6,4"/>';
      s += '<text x="' + (W - R - 4) + '" y="' + (y(20) - 6) + '" text-anchor="end" font-size="11.5" fill="' + respColor('PD') + '">+20% (progression threshold)</text>';
    }
    series.visits.forEach(function (v, i) {
      s += '<line x1="' + x(i) + '" y1="' + T + '" x2="' + x(i) + '" y2="' + (T + plotH) + '" stroke="#e3e8ee" stroke-width="1"/>';
      s += '<text x="' + x(i) + '" y="' + (T + plotH + 20) + '" text-anchor="middle" font-size="11.5" fill="#5b6b7a">' + esc(v.label) + '</text>';
    });
    s += '<text x="' + (L + plotW / 2) + '" y="' + (T + plotH + 40) + '" text-anchor="middle" font-size="12.5" fill="#1c2733">Visit</text>';
    s += '<text x="18" y="' + (T + plotH / 2) + '" text-anchor="middle" font-size="12.5" fill="#1c2733" transform="rotate(-90 18 ' + (T + plotH / 2) + ')">Percent change from baseline (%)</text>';
    /* One polyline per run of consecutive visits; a lone point stays a point. */
    series.subjects.forEach(function (sub) {
      var color = armColor(sub.arm, armIndex[sub.arm] || 0);
      var runs = [], run = [];
      sub.points.forEach(function (p) {
        if (run.length && p.visit !== run[run.length - 1].visit + 1) { runs.push(run); run = []; }
        run.push(p);
      });
      if (run.length) runs.push(run);
      runs.forEach(function (seg) {
        if (seg.length < 2) return;
        var d = seg.map(function (p, j) {
          return (j === 0 ? 'M ' : 'L ') + x(p.visit).toFixed(1) + ' ' + y(p.value).toFixed(1);
        }).join(' ');
        s += '<path d="' + d + '" fill="none" stroke="' + color + '" stroke-width="1.8" opacity="0.75"/>';
      });
      sub.points.forEach(function (p) {
        s += '<circle cx="' + x(p.visit).toFixed(1) + '" cy="' + y(p.value).toFixed(1) + '" r="3" fill="' + color + '" stroke="#fff" stroke-width="1"><title>' +
          esc(sub.usubjid) + ' — ' + esc(series.visits[p.visit].label) + ': ' + p.value + '%</title></circle>';
      });
    });
    /* Legend below the x-axis (never over the lines). */
    stats.arms.forEach(function (arm, i) {
      var n = series.subjects.filter(function (s) { return s.arm === arm.name; }).length;
      if (!n) return;
      var yy = T + plotH + 62 + i * 20;
      var color = armColor(arm.name, i);
      s += '<line x1="' + L + '" y1="' + yy + '" x2="' + (L + 22) + '" y2="' + yy + '" stroke="' + color + '" stroke-width="2.2"/>';
      s += '<text x="' + (L + 28) + '" y="' + (yy + 4) + '" font-size="12" fill="#1c2733">' + esc(arm.name) + ' (n=' + n + ')</text>';
    });
    s += '</svg>';
    var note = 'Spider plot from ' + pchg.source + ' parameter ' + series.code + ' (n=' + series.nSubjects + ' subjects, ' + series.nObs + ' observations). One line per subject; the line breaks where a visit is missing.';
    if (series.singleVisit) {
      note += ' Spider plot needs more than one visit per subject — showing single-visit points.';
    }
    return { svg: s, note: note, series: series };
  }

  /* ---- full run: files + paramcd -> everything the page renders ---- */

  function analyze(files, paramcd) {
    var loaded = loadStudy(files, paramcd);
    var armed = resolveArm(loaded.adtte, loaded.adsl);
    var adtte = armed.rows;
    var paramLabel = String(adtte[0].PARAM);
    var longerBetter = !!LONGER_BETTER[loaded.paramcd];
    var nArms = new Set(adtte.map(function (r) { return r.ARM; })).size;
    var studyLabel = files.adtteName || 'Uploaded files';
    var stats = computeStats(adtte);
    var groupInfo = resolveSwimGroup(adtte, loaded.adsl);
    var markers = loaded.adrs ? swimmerMarkers(loaded.adrs, adtte, loaded.adsl) : null;
    var swimmerDesc = null;
    if (markers) {
      swimmerDesc = 'The swimmer plot shows the same pattern at subject level, one bar per subject in months, coloured by ' + groupInfo.varLabel.toLowerCase() + ': red triangles mark a complete response start, blue triangles a partial response start, black circles a response episode end, arrows subjects still responding at the last assessment, and black squares durable responders (confirmed response of at least ' + DURABLE_DAYS + ' days). Bars ending in a black dot are events; bars ending in an open circle are censored without an ongoing response.';
    }
    var narr = narrate(stats, paramLabel, loaded.paramcd, longerBetter, nArms, swimmerDesc);
    var notes = [
      'Treatment arm from ' + armed.source + '.',
      longerBetter
        ? 'Endpoint direction rule: PARAMCD ' + loaded.paramcd + " is treated as 'longer is better'."
        : 'Endpoint direction rule: this PARAMCD is not a progression-type endpoint, so the read-out treats shorter time as the event happening sooner. Confirm the direction for novel endpoints.',
      'The narration describes; it does not test. No p-value, hazard ratio, or between-arm confidence interval is computed. The optional shaded band on the Kaplan-Meier plot is the 95% confidence interval of each arm\u2019s own survival probability (Greenwood\u2019s formula, log\u2013log transform).'
    ];
    var kmSvg = renderKM(adtte, stats, paramLabel, studyLabel);
    var swim = renderSwimmer(adtte, stats, paramLabel, studyLabel, groupInfo, markers);
    /* ADAE note goes here, ahead of the ADRS notes, so figuresHtml's
     * "last note" (shown when the waterfall is missing) stays ADRS-related. */
    if (loaded.adaeNote) notes.push(loaded.adaeNote);
    else if (loaded.adae) notes.push('ADAE.xpt loaded (' + loaded.adae.length +
      ' rows): AE incidence is available on the Bar charts tab.');
    /* Percent change for the waterfall and spider plots: ADTR first,
     * ADRS as the fallback. The notes always name the source dataset,
     * so the narration/verification state where the numbers came from. */
    if (loaded.adtrNote) notes.push(loaded.adtrNote);
    var borMap = loaded.adrs ? borBySubject(loaded.adrs) : null;
    var pchg = resolvePchgSource(loaded.adtr, loaded.adrs);
    var wf = { svg: null, note: null };
    var sp = { svg: null, note: null, series: null };
    if (!pchg) {
      if (loaded.adtr && loaded.adrs) {
        notes.push('ADTR and ADRS are both present but neither carries a usable percent-change parameter; waterfall and spider plots skipped.');
      } else if (loaded.adtr) {
        notes.push('ADTR present but no percent-change parameter found in it, and no ADRS to fall back to; waterfall and spider plots skipped.');
      } else if (loaded.adrs) {
        notes.push('ADRS present but no usable percent-change parameter found; waterfall and spider plots skipped.');
      } else {
        notes.push(loaded.adrsNote || 'No ADTR or ADRS found: waterfall and spider plots skipped.');
      }
    } else {
      if (loaded.adtr && pchg.source === 'ADRS') {
        notes.push('ADTR present but no percent-change parameter found in it; waterfall and spider use ADRS instead.');
      }
      wf = renderWaterfall(pchg, paramLabel, borMap);
      notes.push(wf.note);
      sp = renderSpider(pchg, adtte, stats, paramLabel);
      notes.push(sp.note);
    }
    var checks = verify(narr.claims, adtte);
    var nPass = checks.filter(function (c) { return c.result === 'PASS'; }).length;
    return {
      paramcd: loaded.paramcd,
      paramLabel: paramLabel,
      longerBetter: longerBetter,
      studyLabel: studyLabel,
      stats: stats,
      paras: narr.paras,
      checks: checks,
      nPass: nPass,
      kmSvg: kmSvg,
      swimSvg: swim.svg,
      swimGroups: swim.groups,
      swimGroupLabel: swim.groupLabel,
      swimCaption: swim.caption,
      swimGroupInfo: groupInfo,
      swimMarkers: markers,
      wfSvg: wf.svg,
      spSvg: sp.svg,
      spSeries: sp.series,
      notes: notes,
      /* Raw pieces, so a theme change can re-draw the figures without
       * touching any number, the narration, or the verification. */
      adtte: adtte,
      adrs: loaded.adrs,
      adtr: loaded.adtr,
      pchg: pchg,
      bor: borMap,
      adae: loaded.adae,
      adsl: loaded.adsl
    };
  }

  /* ---- bar charts (web-only) ----
   * Three modes, all percentages, no tests: response summary (best
   * overall response per subject per arm, from ADRS), AE incidence
   * (subjects with >=1 occurrence of each AEDECOD, from ADAE, paneled
   * by system organ class), and a stratified outcome (% with the outcome
   * value within each level of a second ADSL column, grouped by arm). */

  /* ADSL character columns, excluding identifiers — the candidates for
   * the stratified outcome/stratify dropdowns. */
  var BAR_ID_COLS = ['USUBJID', 'SUBJID', 'STUDYID', 'SITEID', 'INVID'];
  function charColumns(adsl) {
    if (!adsl || !adsl.length) return [];
    return Object.keys(adsl[0]).filter(function (col) {
      if (BAR_ID_COLS.indexOf(col.toUpperCase()) >= 0) return false;
      var vals = adsl.map(function (r) { return r[col]; }).filter(function (v) { return !isMissing(v); });
      return vals.length > 0 && vals.every(function (v) { return typeof v === 'string'; });
    });
  }
  function ynColumns(adsl) {
    return charColumns(adsl).filter(function (col) {
      var vals = sortedUniqueStrings(adsl.map(function (r) { return r[col]; }));
      return vals.length > 0 && vals.length <= 2 &&
        vals.every(function (v) { return v === 'Y' || v === 'N'; });
    });
  }
  /* Default stratified pair: the first two Y/N columns in file order
   * (e.g. PADUSE by PRIRAD in the synthetic fixture). Nulls when the
   * data has no obvious pair — the tab then prompts for a choice. */
  function barDefaults(adsl) {
    var yn = ynColumns(adsl);
    return { outcome: yn.length ? yn[0] : null, strat: yn.length > 1 ? yn[1] : null };
  }

  /* Best overall response per subject, shared by the response summary
   * and the forest plot. Returns { code, bor } where bor maps USUBJID
   * to the best AVALC rank (CR 0, PR 1, SD 2, PD 3, NE 4). */
  var BOR_RANK = { CR: 0, PR: 1, SD: 2, PD: 3, NE: 4 };
  var BOR_CATS = ['CR', 'PR', 'SD', 'PD', 'NE'];
  function borBySubject(adrs) {
    var picked = pickResponseParam(adrs);
    if (!picked) return null;
    var bor = {};
    picked.rows.forEach(function (r) {
      var c = String(r.AVALC);
      if (!(c in BOR_RANK)) return;
      var u = String(r.USUBJID);
      if (!(u in bor) || BOR_RANK[c] < bor[u]) bor[u] = BOR_RANK[c];
    });
    return { code: picked.code, bor: bor };
  }

  /* Best overall response per subject per arm. BOR = best AVALC across
   * the subject's rows in the response parameter (the same parameter the
   * swimmer markers use): CR beats PR beats SD beats PD beats NE.
   * Denominator per arm: subjects in the arm with a recorded response
   * (evaluable); subjects with no response assessment are excluded. */
  function responseSummary(adrs, adtte) {
    var picked = borBySubject(adrs);
    if (!picked) return null;
    var bor = picked.bor;
    var arms = sortedUniqueStrings(adtte.map(function (r) { return r.ARM; }));
    var data = arms.map(function (arm) {
      var subs = adtte.filter(function (r) { return r.ARM === arm; })
        .map(function (r) { return String(r.USUBJID); });
      var evalSubs = subs.filter(function (u) { return u in bor; });
      var counts = {};
      BOR_CATS.forEach(function (c) { counts[c] = 0; });
      evalSubs.forEach(function (u) { counts[BOR_CATS[bor[u]]]++; });
      return { arm: arm, n: evalSubs.length, counts: counts };
    });
    return { code: picked.code, cats: BOR_CATS, arms: data };
  }

  /* AE incidence. Arm per ADAE row: TRTA in ADAE, else TRT01P from ADSL
   * merged on USUBJID, else the arm from ADTTE, else 'All subjects'.
   * Terms ranked by overall incidence (subjects with >=1 occurrence /
   * all subjects in ADTTE); the top 10 are kept and paneled by AEBODSYS
   * when that column exists, else a single panel. */
  function aeIncidence(adae, adtte, adsl) {
    if (!adae || !adae.length || !adtte || !adtte.length) return null;
    var trtBySub = {};
    if (adsl) adsl.forEach(function (r) {
      if ('TRT01P' in r && !isMissing(r.TRT01P)) trtBySub[String(r.USUBJID)] = String(r.TRT01P);
    });
    var armBySub = {};
    adtte.forEach(function (r) { armBySub[String(r.USUBJID)] = r.ARM; });
    var armOf = function (row) {
      if ('TRTA' in row && !isMissing(row.TRTA)) return String(row.TRTA);
      var u = String(row.USUBJID);
      if (trtBySub[u] !== undefined) return trtBySub[u];
      if (armBySub[u]) return armBySub[u];
      return 'All subjects';
    };
    var arms = sortedUniqueStrings(adtte.map(function (r) { return r.ARM; }));
    var armN = {};
    arms.forEach(function (a) {
      armN[a] = adtte.filter(function (r) { return r.ARM === a; }).length;
    });
    var nAll = adtte.length;
    var terms = {}; // AEDECOD -> { soc, subjects: {usubjid: true} }
    adae.forEach(function (r) {
      var term = String(r.AEDECOD);
      if (!terms[term]) terms[term] = { soc: null, subjects: {} };
      if ('AEBODSYS' in r && !isMissing(r.AEBODSYS)) terms[term].soc = String(r.AEBODSYS);
      terms[term].subjects[String(r.USUBJID)] = true;
    });
    var ranked = Object.keys(terms).map(function (t) {
      return { term: t, soc: terms[t].soc, n: Object.keys(terms[t].subjects).length };
    }).sort(function (a, b) { return (b.n - a.n) || (a.term < b.term ? -1 : a.term > b.term ? 1 : 0); });
    var top = ranked.slice(0, 10);
    /* Per term per arm: each subject counted once, however many rows
     * they have for that term. */
    var seen = {};
    top.forEach(function (t) {
      t.byArm = {};
      arms.forEach(function (a) { t.byArm[a] = { n: 0, N: armN[a] }; });
    });
    adae.forEach(function (r) {
      var term = String(r.AEDECOD);
      var t = null;
      for (var i = 0; i < top.length; i++) if (top[i].term === term) { t = top[i]; break; }
      if (!t) return;
      var key = term + '\n' + String(r.USUBJID);
      if (seen[key]) return;
      seen[key] = true;
      var a = armOf(r);
      if (t.byArm[a]) t.byArm[a].n++;
    });
    var hasSoc = adae.some(function (r) { return 'AEBODSYS' in r && !isMissing(r.AEBODSYS); });
    var panels = {};
    var panelOrder = [];
    top.forEach(function (t) {
      var soc = hasSoc ? (t.soc || 'No system organ class recorded') : null;
      if (!(soc in panels)) { panels[soc] = []; panelOrder.push(soc); }
      panels[soc].push(t);
    });
    return { arms: arms, nAll: nAll, nTerms: Object.keys(terms).length,
      hasSoc: hasSoc, panels: panelOrder.map(function (soc) {
        return { soc: soc, terms: panels[soc] };
      }) };
  }

  /* Stratified outcome. Outcome value: 'Y' when the column has one,
   * else its most frequent value (stated on the panel). Denominator per
   * cell: subjects in that arm x stratum level with a recorded outcome
   * value. The analysis population is the ADTTE subjects; subjects with
   * no ADSL row are left out of every cell. */
  function stratifiedOutcome(adsl, adtte, outcomeCol, stratCol) {
    if (!adsl || !adsl.length || !adtte || !adtte.length) return null;
    if (!outcomeCol || !stratCol || outcomeCol === stratCol) return null;
    var bySub = {};
    adsl.forEach(function (r) { bySub[String(r.USUBJID)] = r; });
    var valCounts = {};
    adsl.forEach(function (r) {
      if (isMissing(r[outcomeCol])) return;
      var v = String(r[outcomeCol]);
      valCounts[v] = (valCounts[v] || 0) + 1;
    });
    var vals = Object.keys(valCounts);
    if (!vals.length) return null;
    var outcomeVal = vals.indexOf('Y') >= 0 ? 'Y' : vals.sort(function (a, b) {
      return (valCounts[b] - valCounts[a]) || (a < b ? -1 : a > b ? 1 : 0);
    })[0];
    var strata = sortedUniqueStrings(adsl.map(function (r) { return r[stratCol]; }));
    var arms = sortedUniqueStrings(adtte.map(function (r) { return r.ARM; }));
    var cells = strata.map(function (level) {
      var perArm = arms.map(function (arm) {
        var cell = adtte.filter(function (r) {
          if (r.ARM !== arm) return false;
          var row = bySub[String(r.USUBJID)];
          return row && !isMissing(row[stratCol]) && String(row[stratCol]) === level;
        });
        var denom = cell.filter(function (r) {
          return !isMissing(bySub[String(r.USUBJID)][outcomeCol]);
        });
        var num = denom.filter(function (r) {
          return String(bySub[String(r.USUBJID)][outcomeCol]) === outcomeVal;
        });
        return { arm: arm, n: num.length, N: denom.length };
      });
      return { level: level, arms: perArm };
    });
    return { outcomeCol: outcomeCol, outcomeVal: outcomeVal, stratCol: stratCol,
      strata: cells, arms: arms };
  }

  function pctLabel(v) {
    if (v === null || v === undefined) return '';
    var r = Math.round(v * 10) / 10;
    return (r % 1 === 0 ? String(Math.round(r)) : r.toFixed(1)) + '%';
  }

  /* Grouped bar chart as SVG. o: { title, subtitle, categories: [label],
   * series: [{ name, color, bars: [{ pct, n, N }] }] (pct null = no bar),
   * note }. Bars carry data-series / data-cat attributes and a <title>
   * with the exact % and n/N, so tests can read values off the DOM. */
  function renderGroupedBars(o) {
    var W = 960, H = 420, L = 64, R = 20, T = 56, B = 76;
    var plotW = W - L - R, plotH = H - T - B;
    /* Fixed neutrals, the same as the KM / swimmer / waterfall renderers
     * (THEMES only carry the arm and response palettes). The SVG has no
     * background rect — like the other plots it is transparent over the
     * white .fig panel. */
    var ink = '#1c2733', muted = '#5b6b7a', grid = '#e3e8ee', axis = '#1c2733';
    var y = function (v) { return T + (1 - v / 100) * plotH; };
    var s = svgOpen(W, H).replace('role="img"', 'role="img" aria-label="' + esc(o.title) + '"');
    s += '<text x="' + L + '" y="24" font-size="14.5" font-weight="bold" fill="' + ink + '">' + esc(o.title) + '</text>';
    if (o.subtitle) s += '<text x="' + L + '" y="42" font-size="12" fill="' + muted + '">' + esc(o.subtitle) + '</text>';
    [0, 25, 50, 75, 100].forEach(function (v) {
      s += '<line x1="' + L + '" y1="' + y(v) + '" x2="' + (W - R) + '" y2="' + y(v) +
        '" stroke="' + grid + '" stroke-width="1"/>';
      s += '<text x="' + (L - 8) + '" y="' + (y(v) + 4) + '" font-size="11.5" fill="' + muted +
        '" text-anchor="end">' + v + '%</text>';
    });
    s += '<line x1="' + L + '" y1="' + y(0) + '" x2="' + (W - R) + '" y2="' + y(0) +
      '" stroke="' + axis + '" stroke-width="1.5"/>';
    var nCat = o.categories.length;
    var slot = plotW / nCat;
    o.categories.forEach(function (cat, ci) {
      var groupX = L + ci * slot;
      var groupW = slot * 0.72;
      var barW = Math.min(46, (groupW / o.series.length) * 0.85);
      var totalW = barW * o.series.length;
      var startX = groupX + (slot - totalW) / 2;
      o.series.forEach(function (ser, si) {
        var b = ser.bars[ci];
        if (!b || b.pct === null || b.pct === undefined) return;
        var bx = startX + si * barW;
        var bh = (b.pct / 100) * plotH;
        var by = T + plotH - bh;
        var title = ser.name + ' — ' + cat + ': ' +
          (b.N > 0 ? pctLabel(b.pct) + ' (' + b.n + '/' + b.N + ')' : 'no subjects');
        s += '<rect x="' + bx.toFixed(1) + '" y="' + by.toFixed(1) + '" width="' + (barW - 1.5).toFixed(1) +
          '" height="' + Math.max(bh, 0).toFixed(1) + '" fill="' + ser.color +
          '" data-series="' + esc(ser.name) + '" data-cat="' + esc(cat) + '"' +
          ' data-pct="' + b.pct.toFixed(2) + '" data-num="' + b.n + '" data-den="' + b.N + '">' +
          '<title>' + esc(title) + '</title></rect>';
        s += '<text x="' + (bx + (barW - 1.5) / 2).toFixed(1) + '" y="' + Math.max(by - 5, T - 2).toFixed(1) +
          '" font-size="11.5" font-weight="bold" fill="' + ink + '" text-anchor="middle">' +
          pctLabel(b.pct) + '</text>';
      });
      var label = cat.length > 18 ? cat.slice(0, 17) + '…' : cat;
      s += '<text x="' + (groupX + slot / 2).toFixed(1) + '" y="' + (T + plotH + 22) + '" font-size="12" fill="' + ink +
        '" text-anchor="middle"><title>' + esc(cat) + '</title>' + esc(label) + '</text>';
    });
    s += '</svg>';
    return s;
  }

  /* ---- forest plots (web-only) ----
   * Computed mode: per subgroup level, the response rate (BOR CR or PR)
   * in each treatment arm against a reference arm, as a rate difference
   * with a Newcombe 95% CI and an odds ratio with a Woolf 95% CI.
   * Newcombe (1998, method 10) builds the difference interval from the
   * two Wilson score intervals; Woolf is the logit method on the 2x2
   * table. No p-value, no hazard ratio — those never appear here.
   * Table mode only draws numbers the user pastes in. */

  var Z95 = 1.96;
  function wilsonCI(x, n) {
    var p = x / n, z = Z95, z2 = z * z;
    var den = 1 + z2 / n;
    var centre = (p + z2 / (2 * n)) / den;
    var hw = z * Math.sqrt(p * (1 - p) / n + z2 / (4 * n * n)) / den;
    return [Math.max(0, centre - hw), Math.min(1, centre + hw)];
  }
  /* Difference of two proportions (treatment - reference) with a
   * Newcombe 95% CI. Returns { est, lo, hi }. */
  function newcombeDiff(x1, n1, x2, n2) {
    var p1 = x1 / n1, p2 = x2 / n2;
    var w1 = wilsonCI(x1, n1), w2 = wilsonCI(x2, n2);
    var d = p1 - p2;
    var lo = d - Math.sqrt(Math.pow(p1 - w1[0], 2) + Math.pow(w2[1] - p2, 2));
    var hi = d + Math.sqrt(Math.pow(w1[1] - p1, 2) + Math.pow(p2 - w2[0], 2));
    return { est: d, lo: lo, hi: hi };
  }
  /* Odds ratio with a Woolf (logit) 95% CI. a/b = responders/non-responders
   * in the treatment arm, c/d the same in the reference arm. When any
   * cell is zero the Haldane-Anscombe +0.5 correction is applied to all
   * four cells (corrected: true is returned so the footnote can say so). */
  function woolfOR(a, b, c, d) {
    var corrected = false;
    if (a === 0 || b === 0 || c === 0 || d === 0) {
      a += 0.5; b += 0.5; c += 0.5; d += 0.5;
      corrected = true;
    }
    var logOr = Math.log((a * d) / (b * c));
    var se = Math.sqrt(1 / a + 1 / b + 1 / c + 1 / d);
    return { est: Math.exp(logOr), lo: Math.exp(logOr - Z95 * se),
      hi: Math.exp(logOr + Z95 * se), corrected: corrected };
  }

  /* Response difference by subgroup. subgroupCol: an ADSL character
   * column; refArm: the reference arm name. One row per subgroup level
   * per treatment arm (reference excluded). A level is skipped when
   * either arm has no evaluable subjects in it. Responders are BOR CR
   * or PR; the denominator is evaluable subjects in the cell. */
  function forestComputed(adrs, adtte, adsl, subgroupCol, refArm) {
    var picked = borBySubject(adrs);
    if (!picked) return null;
    var bor = picked.bor;
    var bySub = {};
    adsl.forEach(function (r) { bySub[String(r.USUBJID)] = r; });
    var levels = sortedUniqueStrings(adsl.map(function (r) { return r[subgroupCol]; }));
    var arms = sortedUniqueStrings(adtte.map(function (r) { return r.ARM; }));
    var treatArms = arms.filter(function (a) { return a !== refArm; });
    var cell = function (arm, level) {
      var subs = adtte.filter(function (r) {
        if (r.ARM !== arm) return false;
        var row = bySub[String(r.USUBJID)];
        return row && !isMissing(row[subgroupCol]) && String(row[subgroupCol]) === level;
      }).map(function (r) { return String(r.USUBJID); });
      var evalSubs = subs.filter(function (u) { return u in bor; });
      var resp = evalSubs.filter(function (u) { return bor[u] <= 1; }).length;
      return { n: evalSubs.length, resp: resp };
    };
    var rows = [], skipped = 0, corrected = false;
    levels.forEach(function (level) {
      var ref = cell(refArm, level);
      treatArms.forEach(function (arm) {
        var t = cell(arm, level);
        if (t.n === 0 || ref.n === 0) { skipped++; return; }
        var diff = newcombeDiff(t.resp, t.n, ref.resp, ref.n);
        var or = woolfOR(t.resp, t.n - t.resp, ref.resp, ref.n - ref.resp);
        if (or.corrected) corrected = true;
        rows.push({ label: level + ' · ' + arm, level: level, arm: arm,
          nT: t.n, nR: ref.n, respT: t.resp, respR: ref.resp,
          rateT: t.resp / t.n, rateR: ref.resp / ref.n,
          diff: diff.est, diffLo: diff.lo, diffHi: diff.hi,
          or: or.est, orLo: or.lo, orHi: or.hi });
      });
    });
    return { subgroupCol: subgroupCol, refArm: refArm, code: picked.code,
      rows: rows, skipped: skipped, corrected: corrected };
  }

  function fmt2(x) { return pyRound(x, 2).toFixed(2); }

  /* Classic forest plot as SVG. o: { title, subtitle, rows: [{ label,
   * est, lo, hi, n, color, nLabel }], nullValue, scale ('log'|'linear'),
   * measureLabel, footnote }. Each row is a <g> with data-row / data-est
   * / data-lo / data-hi / data-n attributes; the null line carries
   * data-null. Whiskers that run past the axis edge are clipped there
   * (the numbers column still shows the true interval). */
  function renderForest(o) {
    var W = 960, L = 210, R = 230, T = 58, B = 44;
    var rowH = o.rowH || 32; // 40 when rows carry a second line (rates + n)
    var plotL = L + 10, plotR = W - R - 10, plotW = plotR - plotL;
    var H = T + o.rows.length * rowH + B + 8;
    var ink = '#1c2733', muted = '#5b6b7a', grid = '#e3e8ee';
    var vals = [];
    o.rows.forEach(function (r) { vals.push(r.lo, r.hi, r.est); });
    vals.push(o.nullValue);
    var lo, hi;
    if (o.scale === 'log') {
      var pos = vals.filter(function (v) { return v > 0; });
      if (!pos.length) { lo = 0.1; hi = 10; } // no positive value: degenerate axis
      else {
        var minPos = Math.min.apply(null, pos);
        var maxV = Math.max.apply(null, vals);
        lo = Math.min(o.nullValue, minPos) / 1.6;
        hi = Math.max(o.nullValue, maxV) * 1.6;
        if (hi / lo < 4) { lo = lo / 2; hi = hi * 2; }
      }
    } else {
      var minV = Math.min.apply(null, vals), maxV2 = Math.max.apply(null, vals);
      var pad = Math.max(0.05, (maxV2 - minV) * 0.12);
      lo = minV - pad; hi = maxV2 + pad;
    }
    var x = function (v) {
      if (o.scale === 'log') {
        var c = Math.max(v, lo);
        return plotL + (Math.log(c) - Math.log(lo)) / (Math.log(hi) - Math.log(lo)) * plotW;
      }
      return plotL + (v - lo) / (hi - lo) * plotW;
    };
    var s = svgOpen(W, H).replace('role="img"', 'role="img" aria-label="' + esc(o.title) + '"');
    s += '<text x="' + L + '" y="24" font-size="14.5" font-weight="bold" fill="' + ink + '">' + esc(o.title) + '</text>';
    /* The measure label sits on the title line, right-aligned: centring
     * it over the plot put it on the same line as the subtitle and the
     * two collided. */
    s += '<text x="' + (W - 10) + '" y="24" font-size="12" font-weight="bold" fill="' + ink + '" text-anchor="end">' + esc(o.measureLabel) + '</text>';
    if (o.subtitle) s += '<text x="' + L + '" y="42" font-size="12" fill="' + muted + '">' + esc(o.subtitle) + '</text>';
    s += '<text x="10" y="' + (T - 8) + '" font-size="12" font-weight="bold" fill="' + ink + '">Subgroup</text>';
    s += '<text x="' + (W - 10) + '" y="' + (T - 8) + '" font-size="12" font-weight="bold" fill="' + ink +
      '" text-anchor="end">Estimate [95% CI]</text>';
    /* null line + axis ticks */
    var nx = x(o.nullValue);
    s += '<line x1="' + nx.toFixed(1) + '" y1="' + T + '" x2="' + nx.toFixed(1) + '" y2="' + (T + o.rows.length * rowH) +
      '" stroke="#94a3b8" stroke-width="1.5" stroke-dasharray="5,4" data-null="' + o.nullValue + '"/>';
    s += '<text x="' + nx.toFixed(1) + '" y="' + (T + o.rows.length * rowH + 16) +
      '" font-size="11" fill="' + muted + '" text-anchor="middle">null = ' + o.nullValue + '</text>';
    var ticks = o.scale === 'log'
      ? [0.125, 0.25, 0.5, 1, 2, 4, 8].filter(function (v) { return v >= lo && v <= hi; })
      : axisTicks(lo, hi, 4);
    ticks.forEach(function (v) {
      var tx = x(v);
      s += '<line x1="' + tx.toFixed(1) + '" y1="' + T + '" x2="' + tx.toFixed(1) + '" y2="' + (T + o.rows.length * rowH) +
        '" stroke="' + grid + '" stroke-width="1"/>';
      var lab = o.scale === 'log' ? String(v) : fmt2(v);
      s += '<text x="' + tx.toFixed(1) + '" y="' + (T + o.rows.length * rowH + 34) +
        '" font-size="11" fill="' + muted + '" text-anchor="middle">' + lab + '</text>';
    });
    s += '<line x1="' + plotL + '" y1="' + (T + o.rows.length * rowH) + '" x2="' + plotR + '" y2="' + (T + o.rows.length * rowH) +
      '" stroke="' + ink + '" stroke-width="1.5"/>';
    var nMax = 0;
    o.rows.forEach(function (r) { if (r.n && r.n > nMax) nMax = r.n; });
    o.rows.forEach(function (r, i) {
      var cy = T + i * rowH + rowH / 2;
      var ex = x(r.est);
      var lx = x(Math.max(r.lo, lo)), hx = x(Math.min(r.hi, hi));
      var side = r.n ? Math.min(18, Math.max(7, 7 + 11 * Math.sqrt(r.n / Math.max(nMax, 1)))) : 10;
      var label = r.label.length > 32 ? r.label.slice(0, 31) + '…' : r.label;
      s += '<g data-row="' + esc(r.label) + '" data-est="' + r.est.toFixed(4) +
        '" data-lo="' + r.lo.toFixed(4) + '" data-hi="' + r.hi.toFixed(4) +
        '" data-n="' + (r.n === null || r.n === undefined ? '' : r.n) + '">';
      s += '<text x="10" y="' + (cy + 4) + '" font-size="12.5" fill="' + ink + '"><title>' + esc(r.label) + '</title>' + esc(label) + '</text>';
      s += '<line x1="' + lx.toFixed(1) + '" y1="' + cy + '" x2="' + hx.toFixed(1) + '" y2="' + cy +
        '" stroke="' + r.color + '" stroke-width="2"/>';
      s += '<line x1="' + lx.toFixed(1) + '" y1="' + (cy - 5) + '" x2="' + lx.toFixed(1) + '" y2="' + (cy + 5) +
        '" stroke="' + r.color + '" stroke-width="2"/>';
      s += '<line x1="' + hx.toFixed(1) + '" y1="' + (cy - 5) + '" x2="' + hx.toFixed(1) + '" y2="' + (cy + 5) +
        '" stroke="' + r.color + '" stroke-width="2"/>';
      s += '<rect x="' + (ex - side / 2).toFixed(1) + '" y="' + (cy - side / 2).toFixed(1) +
        '" width="' + side.toFixed(1) + '" height="' + side.toFixed(1) + '" fill="' + r.color + '">' +
        '<title>' + esc(r.label) + ': ' + fmt2(r.est) + ' [' + fmt2(r.lo) + ', ' + fmt2(r.hi) + ']' +
        (r.sub ? ' (' + esc(r.sub) + ')' : '') + '</title></rect>';
      var mainY = r.sub ? cy - 1 : cy + 4;
      s += '<text x="' + (W - 10) + '" y="' + mainY + '" font-size="12.5" fill="' + ink + '" text-anchor="end">' +
        fmt2(r.est) + ' [' + fmt2(r.lo) + ', ' + fmt2(r.hi) + ']</text>';
      if (r.sub) {
        s += '<text x="' + (W - 10) + '" y="' + (cy + 15) + '" font-size="11" fill="' + muted +
          '" text-anchor="end">' + esc(r.sub) + '</text>';
      }
      s += '</g>';
    });
    s += '</svg>';
    return s;
  }

  /* ---- page wiring ---- */

  function $(id) { return document.getElementById(id); }
  function fmtSize(bytes) {
    if (bytes < 1024) return bytes + ' B';
    if (bytes < 1048576) return (bytes / 1024).toFixed(1) + ' KB';
    return (bytes / 1048576).toFixed(1) + ' MB';
  }
  function showError(msg) {
    var box = $('error');
    box.textContent = msg;
    box.style.display = 'block';
    box.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }
  function hideError() { var box = $('error'); box.style.display = 'none'; box.textContent = ''; }

  var state = { adslBuf: null, adtteBuf: null, adrsBuf: null, adtrBuf: null, adaeBuf: null, adslName: '', adtteName: '', adrsName: '', adtrName: '', adaeName: '', params: [] };

  function setFile(which, file) {
    if (!file) return;
    state[which + 'Buf'] = null; // filled async below
    state[which + 'Name'] = file.name;
    var label = $(which + '-name');
    label.textContent = file.name + ' (' + fmtSize(file.size) + ')';
    file.arrayBuffer().then(function (buf) {
      state[which + 'Buf'] = buf;
      if (which === 'adtte') refreshParams();
      updateRunButton();
    }).catch(function (e) {
      showError('Could not read ' + file.name + ': ' + e.message);
    });
  }

  /* After ADTTE is chosen, list its PARAMCDs so the dropdown can appear. */
  function refreshParams() {
    var sel = $('paramcd');
    var wrap = $('param-wrap');
    if (!state.adtteBuf) { wrap.style.display = 'none'; return; }
    var parsed;
    try {
      parsed = global.XPT.parseXPT(state.adtteBuf);
    } catch (e) {
      wrap.style.display = 'none';
      return; // the Run step will surface the read error
    }
    var params = sortedUniqueStrings(parsed.rows.map(function (r) { return r.PARAMCD; }));
    state.params = params;
    if (params.length > 1) {
      sel.innerHTML = params.map(function (p) { return '<option value="' + esc(p) + '">' + esc(p) + '</option>'; }).join('');
      wrap.style.display = 'block';
    } else {
      wrap.style.display = 'none';
    }
  }

  function updateRunButton() {
    $('run').disabled = !(state.adslBuf && state.adtteBuf);
  }

  function wireDrop(zoneId, inputId, which) {
    var zone = $(zoneId), input = $(inputId);
    input.addEventListener('change', function () { if (input.files[0]) setFile(which, input.files[0]); });
    ['dragenter', 'dragover'].forEach(function (ev) {
      zone.addEventListener(ev, function (e) { e.preventDefault(); zone.classList.add('drag'); });
    });
    ['dragleave', 'drop'].forEach(function (ev) {
      zone.addEventListener(ev, function (e) { e.preventDefault(); zone.classList.remove('drag'); });
    });
    zone.addEventListener('drop', function (e) {
      var f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
      if (f) setFile(which, f);
    });
    zone.addEventListener('click', function (e) {
      if (e.target !== input) input.click();
    });
  }

  function medText(a) {
    return a.km_median_days !== null ? fmt0(a.km_median_days) + ' days' : 'Not reached';
  }

  var lastRes = null; // last run's result, kept so a theme change can re-draw the plots
  var activePlot = 'km'; // which plot tab is showing

  /* Which KM arms are currently drawn, with each arm's ORIGINAL index
   * into stats.arms (so colours never shift when an arm is hidden).
   * Compare mode governs when set; otherwise the arm checkboxes govern. */
  function visibleKmArms(res) {
    var all = res.stats.arms.map(function (a, i) { return { arm: a, index: i }; });
    if (kmCompare) {
      var pair = [kmCompare.a, kmCompare.b];
      var seen = {};
      return all.filter(function (x) {
        if (pair.indexOf(x.arm.name) < 0 || seen[x.arm.name]) return false;
        seen[x.arm.name] = true;
        return true;
      });
    }
    return all.filter(function (x) { return !kmHidden[x.arm.name]; });
  }

  /* The two-arm quick-pick, pre-filled per dataset: placebo (or control)
   * vs the largest other arm when a placebo-like arm exists — matched on
   * the name containing "placebo", case-insensitively — else the two
   * largest arms. Ties break by arm name so the pick is deterministic. */
  function defaultCompare(stats) {
    var arms = stats.arms.slice();
    if (arms.length < 2) return null;
    var placebo = null;
    arms.forEach(function (a) {
      if (!placebo && a.name.toLowerCase().indexOf('placebo') >= 0) placebo = a;
    });
    var bySize = arms.slice().sort(function (a, b) {
      return (b.n - a.n) || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
    });
    if (placebo) {
      var other = bySize.filter(function (a) { return a.name !== placebo.name; })[0];
      return { a: placebo.name, b: other.name };
    }
    return { a: bySize[0].name, b: bySize[1].name };
  }

  /* Re-draw the figures area in place (theme / preset / arm / CI change).
   * Numbers, narration and verification are untouched — only the SVGs
   * and the KM controls are rebuilt. */
  function rerenderFigures() {
    if (!lastRes) return;
    var figs = $('figures');
    if (figs) figs.innerHTML = figuresHtml(lastRes);
  }

  function barLegend(series) {
    return '<div class="group-legend">' + series.map(function (s) {
      return '<span class="gl-item"><span class="gl-swatch" style="background:' + s.color +
        '"></span>' + esc(s.name) + '</span>';
    }).join('') + '</div>';
  }

  /* Bar charts tab: mode dropdown + the current mode's panels.
   * Percentages only — the narration and verification are untouched. */
  function barsHtml(res) {
    var modeOpts = [['response', 'Response summary'], ['ae', 'AE incidence'],
      ['stratified', 'Stratified outcome']];
    var modeSel = '<div class="bar-row"><span class="tlabel">Mode:</span><select id="bar-mode">' +
      modeOpts.map(function (m) {
        return '<option value="' + m[0] + '"' + (barMode === m[0] ? ' selected' : '') + '>' + m[1] + '</option>';
      }).join('') + '</select></div>';
    if (barMode === 'response') {
      var rs = responseSummary(res.adrs, res.adtte);
      if (!rs) return modeSel + '<p class="note">Response summary needs ADRS data with a response parameter (AVALC CR/PR/SD/PD/NE) — upload an ADRS.xpt file and run again.</p>';
      var rSeries = rs.arms.map(function (a, i) {
        return { name: a.arm, color: armColor(a.arm, i),
          bars: rs.cats.map(function (c) {
            return { pct: a.n > 0 ? 100 * a.counts[c] / a.n : null, n: a.counts[c], N: a.n };
          }) };
      });
      var rSvg = renderGroupedBars({ title: 'Best overall response by arm (' + rs.code + ')',
        subtitle: 'Percentage of subjects in the arm with each best overall response.',
        categories: rs.cats, series: rSeries });
      var rDenom = rs.arms.map(function (a) { return a.arm + ' n=' + a.n; }).join('; ');
      return modeSel + '<div class="fig">' + rSvg + '</div>' + barLegend(rSeries) +
        '<p class="note">Denominator: subjects in the arm with a recorded best overall response (evaluable). ' +
        esc(rDenom) + '. Subjects with no response assessment are excluded.</p>';
    }
    if (barMode === 'ae') {
      var ae = aeIncidence(res.adae, res.adtte, res.adsl);
      if (!ae) return modeSel + '<p class="note">AE incidence needs an ADAE.xpt file — upload one and run again.</p>';
      var topNote = '<p class="note">Top 10 adverse-event terms by overall incidence (N=' + ae.nAll +
        ' subjects; ' + ae.nTerms + ' term' + (ae.nTerms === 1 ? '' : 's') + ' in ADAE). Incidence = subjects with ≥1 occurrence / subjects in the arm.</p>';
      var panels = ae.panels.map(function (p) {
        var aSeries = ae.arms.map(function (arm, i) {
          return { name: arm, color: armColor(arm, i),
            bars: p.terms.map(function (t) {
              var b = t.byArm[arm];
              return { pct: b.N > 0 ? 100 * b.n / b.N : null, n: b.n, N: b.N };
            }) };
        });
        var aSvg = renderGroupedBars({ title: p.soc ? p.soc : 'Adverse events',
          subtitle: 'Incidence by arm, % of subjects with ≥1 occurrence.',
          categories: p.terms.map(function (t) { return t.term; }), series: aSeries });
        var aDenom = ae.arms.map(function (arm) {
          return arm + ' n=' + p.terms[0].byArm[arm].N;
        }).join('; ');
        /* One wrapper per panel: the .panels grid treats each child as
         * one cell, so the figure, its legend and its note must share
         * a single wrapper or they scatter across the grid. */
        return '<div><div class="fig">' + aSvg + '</div>' + barLegend(aSeries) +
          '<p class="note">Denominator: subjects in the arm. ' + esc(aDenom) + '.</p></div>';
      }).join('');
      return modeSel + topNote + '<div class="panels">' + panels + '</div>';
    }
    /* Stratified outcome: apply the Y/N defaults on first render. */
    if (barOutcomeCol === null || barStratCol === null) {
      var defs = barDefaults(res.adsl);
      if (barOutcomeCol === null) barOutcomeCol = defs.outcome;
      if (barStratCol === null) barStratCol = defs.strat;
    }
    var chars = charColumns(res.adsl);
    var optHtml = function (selected) {
      return '<option value="">— choose —</option>' + chars.map(function (c) {
        return '<option value="' + esc(c) + '"' + (c === selected ? ' selected' : '') + '>' + esc(c) + '</option>';
      }).join('');
    };
    var stratSel = '<div class="bar-row"><span class="tlabel">Outcome:</span><select id="bar-outcome">' +
      optHtml(barOutcomeCol) + '</select>' +
      '<span class="tlabel">by</span><select id="bar-strat">' + optHtml(barStratCol) + '</select></div>';
    if (!barOutcomeCol || !barStratCol) {
      return modeSel + stratSel + '<p class="note">Choose an outcome column and a stratify column — both must be ADSL character columns (for example PADUSE by PRIRAD).</p>';
    }
    var st = stratifiedOutcome(res.adsl, res.adtte, barOutcomeCol, barStratCol);
    if (!st) return modeSel + stratSel + '<p class="note">No usable values in ' + esc(barOutcomeCol) +
      ' / ' + esc(barStratCol) + ' — choose different columns.</p>';
    var sSeries = st.arms.map(function (arm, i) {
      return { name: arm, color: armColor(arm, i),
        bars: st.strata.map(function (cell) {
          var b = null;
          cell.arms.forEach(function (a) { if (a.arm === arm) b = a; });
          return { pct: b && b.N > 0 ? 100 * b.n / b.N : null, n: b ? b.n : 0, N: b ? b.N : 0 };
        }) };
    });
    var sSvg = renderGroupedBars({ title: 'Outcome: ' + st.outcomeCol + ' = ' + st.outcomeVal + ', by ' + st.stratCol,
      subtitle: '% of subjects with the outcome value within each ' + st.stratCol + ' level.',
      categories: st.strata.map(function (cell) { return cell.level; }), series: sSeries });
    var sDenom = st.strata.map(function (cell) {
      return cell.level + ': ' + cell.arms.map(function (a) { return a.arm + ' n=' + a.N; }).join(', ');
    }).join('; ');
    return modeSel + stratSel + '<div class="fig">' + sSvg + '</div>' + barLegend(sSeries) +
      '<p class="note">Denominator per bar: subjects in that arm and ' + esc(st.stratCol) + ' level with a recorded ' +
      esc(st.outcomeCol) + ' value. ' + esc(sDenom) + '.</p>';
  }

  /* Forest plot tab: computed mode (response difference by subgroup)
   * or table mode (paste your estimates). */
  function forestHtml(res) {
    var modeSel = '<div class="bar-row"><span class="tlabel">Mode:</span><select id="forest-mode">' +
      '<option value="computed"' + (forestMode === 'computed' ? ' selected' : '') + '>From your data — response difference by subgroup</option>' +
      '<option value="table"' + (forestMode === 'table' ? ' selected' : '') + '>From a table — paste your estimates</option></select></div>';
    if (forestMode === 'table') return modeSel + forestTableHtml();
    /* Computed mode needs response data and at least two arms. */
    var picked = borBySubject(res.adrs);
    if (!picked) return modeSel + '<p class="note">Response difference by subgroup needs ADRS data with a response parameter (AVALC CR/PR/SD/PD/NE) — upload an ADRS.xpt file and run again, or use the table mode.</p>';
    var arms = sortedUniqueStrings(res.adtte.map(function (r) { return r.ARM; }));
    if (arms.length < 2) return modeSel + '<p class="note">Forest plot needs at least two arms — upload a two-arm study or use the table mode.</p>';
    /* Defaults, derived on first render per dataset: the subgroup is
     * DSTAGE when present, else the first character column that is not
     * an arm column; the reference arm is the placebo arm when one is
     * named like placebo, else the first arm alphabetically. */
    var ARM_COLS = ['ARM', 'TRT01P', 'TRT01A', 'TRTP', 'TRTA'];
    if (forestSubgroup === null) {
      var chars = charColumns(res.adsl).filter(function (c) { return ARM_COLS.indexOf(c.toUpperCase()) < 0; });
      forestSubgroup = chars.indexOf('DSTAGE') >= 0 ? 'DSTAGE' : (chars.length ? chars[0] : null);
    }
    if (forestRefArm === null) {
      var placebo = null;
      arms.forEach(function (a) { if (!placebo && a.toLowerCase().indexOf('placebo') >= 0) placebo = a; });
      forestRefArm = placebo || arms.slice().sort()[0];
    }
    var optHtml = function (list, selected) {
      return list.map(function (v) {
        return '<option value="' + esc(v) + '"' + (v === selected ? ' selected' : '') + '>' + esc(v) + '</option>';
      }).join('');
    };
    var controls = '<div class="bar-row"><span class="tlabel">Subgroup:</span><select id="forest-subgroup">' +
      optHtml(charColumns(res.adsl).filter(function (c) { return ARM_COLS.indexOf(c.toUpperCase()) < 0; }), forestSubgroup) + '</select>' +
      '<span class="tlabel">Reference arm:</span><select id="forest-ref">' + optHtml(arms, forestRefArm) + '</select>' +
      '<span class="tlabel">Show:</span><select id="forest-est">' +
      '<option value="diff"' + (forestEst === 'diff' ? ' selected' : '') + '>Response-rate difference</option>' +
      '<option value="or"' + (forestEst === 'or' ? ' selected' : '') + '>Odds ratio</option></select></div>';
    if (!forestSubgroup) return modeSel + controls + '<p class="note">No subgroup variable found — the ADSL has no usable character column besides the arm.</p>';
    var fc = forestComputed(res.adrs, res.adtte, res.adsl, forestSubgroup, forestRefArm);
    if (!fc || !fc.rows.length) return modeSel + controls + '<p class="note">No subgroup level has evaluable subjects in both arms — choose a different subgroup variable or reference arm.</p>';
    var isDiff = forestEst === 'diff';
    var rows = fc.rows.map(function (r) {
      return { label: r.label, est: isDiff ? r.diff : r.or, lo: isDiff ? r.diffLo : r.orLo,
        hi: isDiff ? r.diffHi : r.orHi, n: r.nT + r.nR,
        sub: fmt0(100 * r.rateT) + '% vs ' + fmt0(100 * r.rateR) + '% · n=' + r.nT + '/' + r.nR,
        color: armColor(r.arm, arms.indexOf(r.arm)) };
    });
    var svg = renderForest({ title: 'Response-rate ' + (isDiff ? 'difference' : 'odds ratio') + ' by ' + forestSubgroup,
      subtitle: 'Reference arm: ' + forestRefArm + '. Responders: best overall response CR or PR (' + fc.code + ').',
      rows: rows, rowH: 40, nullValue: isDiff ? 0 : 1, scale: isDiff ? 'linear' : 'log',
      measureLabel: isDiff ? 'Rate difference (treatment − reference)' : 'Odds ratio (treatment / reference)' });
    var foot = 'Method: ' + (isDiff
      ? 'Newcombe 95% CI for the rate difference (built from the Wilson score interval of each arm\u2019s rate).'
      : 'Woolf 95% CI for the odds ratio (logit method).') +
      (fc.corrected ? ' A +0.5 continuity correction was applied to the odds ratio where a 2×2 cell was zero.' : '') +
      (fc.skipped ? ' ' + fc.skipped + ' subgroup level(s) with no evaluable subjects in an arm were omitted.' : '') +
      ' Estimates are descriptive — no p-value is computed.';
    return modeSel + controls + '<div class="fig">' + svg + '</div><p class="note">' + esc(foot) + '</p>';
  }

  /* Table mode: an editable table of user-supplied estimates plus the
   * plot drawn from it. Needs no study data at all — the prefilled
   * example renders on its own. */
  function forestTableRowsValid() {
    /* Strict finite check: the global isFinite() coerces null to 0,
     * so a half-filled row (label typed, numbers still blank) would
     * pass as "valid" and crash renderForest on null.toFixed. */
    var num = function (v) { return typeof v === 'number' && isFinite(v); };
    return forestTableRows.filter(function (r) {
      return r.label && num(r.est) && num(r.lo) && num(r.hi);
    });
  }
  function forestTablePlotHtml() {
    var valid = forestTableRowsValid();
    var skipped = forestTableRows.length - valid.length;
    var isRatio = forestMeasure !== 'RD';
    var color = THEMES[currentTheme].arms[0];
    var svg = valid.length ? renderForest({
      title: 'Forest plot — user-supplied ' + (forestMeasure === 'HR' ? 'hazard ratios' : forestMeasure === 'OR' ? 'odds ratios' : 'rate differences'),
      subtitle: 'User-supplied estimates — the page only draws these numbers; it does not compute them.',
      rows: valid.map(function (r) {
        return { label: r.label, est: r.est, lo: r.lo, hi: r.hi, n: r.n,
          sub: (r.n !== null && r.n !== undefined) ? 'n=' + r.n : null, color: color };
      }),
      nullValue: isRatio ? 1 : 0, scale: forestScale,
      measureLabel: forestMeasure === 'HR' ? 'Hazard ratio' : forestMeasure === 'OR' ? 'Odds ratio' : 'Rate difference' })
      : '';
    var plot = valid.length ? svg
      : '<p class="note">Enter at least one complete row (subgroup, estimate, lower and upper 95% CI) to draw the plot.</p>';
    var foot = 'User-supplied estimates — the page only draws these numbers; it never computes them. No p-value is computed. Scale: ' +
      forestScale + '; null line at ' + (isRatio ? 1 : 0) + '.' +
      (skipped ? ' ' + skipped + ' incomplete row(s) skipped.' : '');
    return { plot: plot, foot: foot };
  }
  function forestTableHtml() {
    var measureOpts = [['HR', 'Hazard ratio'], ['OR', 'Odds ratio'], ['RD', 'Rate difference']];
    var measureSel = '<div class="bar-row"><span class="tlabel">Measure:</span><select id="forest-measure">' +
      measureOpts.map(function (m) {
        return '<option value="' + m[0] + '"' + (forestMeasure === m[0] ? ' selected' : '') + '>' + m[1] + '</option>';
      }).join('') + '</select>' +
      '<span class="tlabel">Scale:</span><select id="forest-scale">' +
      '<option value="log"' + (forestScale === 'log' ? ' selected' : '') + '>Log</option>' +
      '<option value="linear"' + (forestScale === 'linear' ? ' selected' : '') + '>Linear</option></select></div>';
    var cell = function (i, f, val, type, step) {
      return '<input type="' + type + '"' + (step ? ' step="' + step + '"' : '') +
        ' class="forest-cell" data-i="' + i + '" data-f="' + f + '" value="' + esc(val === null || val === undefined ? '' : String(val)) + '">';
    };
    var rowsHtml = forestTableRows.map(function (r, i) {
      return '<tr><td>' + cell(i, 'label', r.label, 'text') + '</td>' +
        '<td>' + cell(i, 'est', r.est, 'number', 'any') + '</td>' +
        '<td>' + cell(i, 'lo', r.lo, 'number', 'any') + '</td>' +
        '<td>' + cell(i, 'hi', r.hi, 'number', 'any') + '</td>' +
        '<td>' + cell(i, 'n', r.n, 'number', '1') + '</td>' +
        '<td><button type="button" class="forest-del" data-i="' + i + '" title="Remove this row">✕</button></td></tr>';
    }).join('');
    var heading = forestMeasure === 'RD' ? 'Rate difference' : forestMeasure === 'OR' ? 'Odds ratio' : 'Hazard ratio';
    var table = '<table class="data forest-table"><tr><th>Subgroup</th><th>' + heading + '</th><th>Lower 95% CI</th><th>Upper 95% CI</th><th>n (optional)</th><th></th></tr>' +
      rowsHtml + '</table>' +
      '<div class="bar-row"><button type="button" class="btn ghost" id="forest-add-row">Add row</button></div>';
    var ph = forestTablePlotHtml();
    return measureSel + table + '<div class="fig" id="forest-plot">' + ph.plot + '</div>' +
      '<p class="note" id="forest-foot">' + esc(ph.foot) + '</p>';
  }

  /* Re-draw just the table-mode plot (and its footnote) after a table
   * edit — a full re-render would rebuild the inputs and drop the
   * caret while the user is typing. */
  function refreshForestPlot() {
    if (forestMode !== 'table') return;
    var box = $('forest-plot'), foot = $('forest-foot');
    if (!box || !foot) return;
    var ph = forestTablePlotHtml();
    box.innerHTML = ph.plot;
    foot.textContent = ph.foot;
  }

  /* Figures area: theme swatches, plot tabs, one panel per plot. The SVGs
   * are re-drawn from the raw data on every call, so a theme change
   * re-paints them without touching numbers, narration or verification. */
  function figuresHtml(res) {
    if (activePlot === 'wf' && !res.wfSvg) activePlot = 'km';
    if (activePlot === 'spider' && !res.spSvg) activePlot = 'km';
    var kmVis = visibleKmArms(res);
    var kmSvg = renderKM(res.adtte, res.stats, res.paramLabel, res.studyLabel,
      { visible: kmVis, preset: kmPreset, showCI: kmShowCI });
    var swim = renderSwimmer(res.adtte, res.stats, res.paramLabel, res.studyLabel, res.swimGroupInfo, res.swimMarkers);
    var wf = res.pchg ? renderWaterfall(res.pchg, res.paramLabel, res.bor) : { svg: null };
    var sp = res.pchg ? renderSpider(res.pchg, res.adtte, res.stats, res.paramLabel) : { svg: null, series: null };
    var themeBtns = THEME_ORDER.map(function (name) {
      var dots = THEMES[name].arms.slice(0, 3).map(function (c) {
        return '<span style="background:' + c + '"></span>';
      }).join('');
      return '<button type="button" class="theme-btn' + (name === currentTheme ? ' active' : '') +
        '" data-theme="' + esc(name) + '" aria-pressed="' + (name === currentTheme) + '">' +
        '<span class="dots">' + dots + '</span>' + esc(name) + '</button>';
    }).join('');
    var tabBtn = function (key, label, enabled) {
      return '<button type="button" class="tab' + (activePlot === key ? ' active' : '') + '" data-plot="' + key + '"' +
        (enabled ? '' : ' disabled title="Needs percent-change data (ADTR or ADRS)"') + '>' + label + '</button>';
    };
    var tabs = '<div class="tabs" role="tablist">' +
      tabBtn('km', 'Kaplan-Meier', true) + tabBtn('swim', 'Swimmer', true) +
      tabBtn('wf', 'Waterfall', !!wf.svg) + tabBtn('spider', 'Spider', !!sp.svg) +
      tabBtn('bars', 'Bar charts', true) + tabBtn('forest', 'Forest plot', true) + '</div>';
    var disNote = (!wf.svg || !sp.svg)
      ? '<p class="note">Waterfall and Spider plots need percent-change data (ADTR or ADRS). No waterfall plot: ' + esc(res.notes[res.notes.length - 1]) + '</p>'
      : '';
    var panel = function (key, inner) {
      return '<div class="panel' + (activePlot === key ? ' active' : '') + '" data-panel="' + key + '">' + inner + '</div>';
    };
    var noAdrs = '<p class="note">This plot needs percent-change data — upload an ADTR.xpt or ADRS.xpt file and run again.</p>';
    /* Bar-colour legend under the swimmer (Disease Stage or Treatment Arm),
     * plus the durable-responder definition when response data exists. */
    var groupLegend = '';
    if (swim.groups && swim.groups.length) {
      groupLegend = '<div class="group-legend"><span class="gl-title">' + esc(swim.groupLabel) + '</span>' +
        swim.groups.map(function (g) {
          return '<span class="gl-item"><span class="gl-swatch" style="background:' + g.color + '"></span>' + esc(g.name) + ' (n=' + g.n + ')</span>';
        }).join('') + '</div>';
    }
    var swimCaption = swim.caption ? '<p class="note">' + esc(swim.caption) + '</p>' : '';
    /* KM controls: arm checkboxes, the two-arm compare quick-pick
     * (pre-filled with the most relevant pair), style presets, and the
     * 95% CI toggle. All display-only — the narration and verification
     * always cover every arm. */
    var cmp = kmCompare || kmCompareDefault;
    var armChecks = res.stats.arms.map(function (a, i) {
      var color = armColor(a.name, i);
      return '<label class="km-arm"><input type="checkbox" class="km-arm-check" data-arm="' + esc(a.name) + '"' +
        (kmHidden[a.name] ? '' : ' checked') + (kmCompare ? ' disabled' : '') + '>' +
        '<span class="km-swatch" style="background:' + color + '"></span>' + esc(a.name) + ' (n=' + a.n + ')</label>';
    }).join('');
    var armOpts = function (selected) {
      return res.stats.arms.map(function (a) {
        return '<option value="' + esc(a.name) + '"' + (a.name === selected ? ' selected' : '') + '>' + esc(a.name) + '</option>';
      }).join('');
    };
    var compareRow = '';
    if (res.stats.arms.length >= 2 && cmp) {
      compareRow = '<div class="km-row"><label class="km-compare"><input type="checkbox" id="km-compare"' +
        (kmCompare ? ' checked' : '') + '> Compare two arms</label>' +
        '<select id="km-arm-a"' + (kmCompare ? '' : ' disabled') + '>' + armOpts(cmp.a) + '</select>' +
        '<span>vs</span>' +
        '<select id="km-arm-b"' + (kmCompare ? '' : ' disabled') + '>' + armOpts(cmp.b) + '</select></div>';
    }
    var presetBtns = KM_PRESET_ORDER.map(function (name) {
      return '<button type="button" class="theme-btn km-preset' + (name === kmPreset ? ' active' : '') +
        '" data-preset="' + esc(name) + '" aria-pressed="' + (name === kmPreset) + '">' + esc(name) + '</button>';
    }).join('');
    var kmControls = '<div class="km-controls">' +
      '<div class="km-row"><span class="tlabel">Arms:</span>' + armChecks + '</div>' +
      compareRow +
      '<div class="km-row"><span class="tlabel">Style:</span>' + presetBtns +
      '<label class="km-ci"><input type="checkbox" id="km-ci"' + (kmShowCI ? ' checked' : '') + '> Show 95% CI</label></div>' +
      '</div>';
    var shownNote = kmVis.length === res.stats.arms.length
      ? 'Showing all ' + res.stats.arms.length + ' arm' + (res.stats.arms.length === 1 ? '' : 's') + '.'
      : 'Showing ' + kmVis.length + ' of ' + res.stats.arms.length + ' arms: ' +
        kmVis.map(function (v) { return v.arm.name; }).join(', ') + '.';
    var kmPanel = kmControls + '<div class="fig">' + kmSvg + '</div>' +
      '<p class="note">' + esc(shownNote) + ' The narration and verification below cover all arms.' +
      (kmShowCI ? ' The shaded band is the 95% confidence interval of each arm\u2019s own survival probability (Greenwood, log\u2013log transform) — not a comparison between arms.' : '') + '</p>';
    return '<h3>Figures</h3>' +
      '<div class="theme-row"><span class="tlabel">Colour theme:</span>' + themeBtns + '</div>' +
      tabs + disNote +
      panel('km', kmPanel) +
      panel('swim', '<div class="fig">' + swim.svg + '</div>' + groupLegend + swimCaption) +
      panel('wf', wf.svg ? '<div class="fig">' + wf.svg + '</div>' : noAdrs) +
      panel('bars', barsHtml(res)) +
      panel('forest', forestHtml(res)) +
      panel('spider', sp.svg
        ? '<div class="fig">' + sp.svg + '</div>' +
          (sp.series && sp.series.singleVisit
            ? '<p class="note">Spider plot needs more than one visit per subject — showing single-visit points.</p>' : '')
        : noAdrs);
  }

  function showPlot(key) {
    activePlot = key;
    rerenderFigures();
  }

  /* Re-paint the plots in a new theme. Only the figures area is replaced;
   * the numbers, narration and verification stay exactly as they were. */
  function setTheme(name) {
    if (!THEMES[name] || name === currentTheme) return;
    currentTheme = name;
    rerenderFigures();
  }

  function renderResults(res) {
    lastRes = res;
    activePlot = 'km'; // every run starts on the Kaplan-Meier tab
    /* KM display state resets per dataset: all arms shown, no compare,
     * but the quick-pick is pre-filled with the most relevant pair and
     * the style preset / CI choice carry over as viewing preferences. */
    kmHidden = {};
    kmCompare = null;
    kmCompareDefault = defaultCompare(res.stats);
    /* Bar-chart display state resets per dataset: response mode, and the
     * stratified defaults are re-derived from the new ADSL on first render. */
    barMode = 'response';
    barOutcomeCol = null;
    barStratCol = null;
    /* Forest computed-mode selections reset per dataset (the subgroup
     * and reference arm are re-derived); the mode, measure, scale,
     * estimate toggle and the user's table rows are viewing preferences
     * and survive the run. */
    forestSubgroup = null;
    forestRefArm = null;
    var stats = res.stats;
    var cards = '<div class="cards">' +
      '<div class="card"><b>' + stats.N + '</b><span>subjects</span></div>' +
      '<div class="card"><b>' + stats.events + '</b><span>events</span></div>' +
      '<div class="card"><b>' + stats.censored + '</b><span>censored</span></div>' +
      '<div class="card"><b>' + stats.arms.length + '</b><span>arm(s)</span></div>' +
      '<div class="card"><b>' + res.nPass + '/' + res.checks.length + '</b><span>checks passed</span></div>' +
      '</div>';
    var armRows = stats.arms.map(function (a) {
      return '<tr><td>' + esc(a.name) + '</td><td>' + a.n + '</td><td>' + a.events + '</td><td>' + a.censored + '</td><td>' + medText(a) + '</td></tr>';
    }).join('');
    var checkRows = res.checks.map(function (c) {
      return '<tr><td>' + esc(c.name) + '</td><td>' + esc(pyStr(c.stated)) + '</td><td>' + esc(pyStr(c.actual)) +
        '</td><td class="' + (c.result === 'PASS' ? 'pass' : 'fail') + '">' + c.result + '</td></tr>';
    }).join('');
    var verdict = res.nPass === res.checks.length ? 'ALL CHECKS PASSED' : 'VERIFICATION FAILED — do not cite the read-out';
    var notes = res.notes.map(function (n) { return '<li>' + esc(n) + '</li>'; }).join('');
    var direction = res.longerBetter
      ? 'Longer time to event is the benefit'
      : 'Shorter time means the event happened sooner';
    $('results').innerHTML =
      '<h2>Results — ' + esc(res.paramLabel) + ' (' + esc(res.paramcd) + ')</h2>' +
      '<p class="lede">Endpoint: ' + esc(res.paramLabel) + ' (' + esc(res.paramcd) + ') &middot; Direction: ' + direction + '</p>' +
      cards +
      '<h3>Per-arm summary</h3>' +
      '<table class="data"><tr><th>Arm</th><th>N</th><th>Events</th><th>Censored</th><th>Median time to event</th></tr>' + armRows + '</table>' +
      '<div id="figures">' + figuresHtml(res) + '</div>' +
      '<h3>AI read-out</h3>' + res.paras.map(function (p) { return '<p>' + esc(p) + '</p>'; }).join('') +
      '<h3>Verification</h3>' +
      '<p class="' + (res.nPass === res.checks.length ? 'pass' : 'fail') + ' verdict">' + verdict + '</p>' +
      '<p class="note">Every number in the read-out above was recomputed from the ADaM datasets with independent code. No p-value, hazard ratio, or between-arm confidence interval is computed anywhere in this report. The optional shaded band on the Kaplan-Meier plot is the 95% confidence interval of each arm\u2019s own survival probability (Greenwood\u2019s formula, log\u2013log transform).</p>' +
      '<table class="data"><tr><th>Claim</th><th>Stated</th><th>Recomputed</th><th>Result</th></tr>' + checkRows + '</table>' +
      '<h3>Notes and limitations</h3><ul class="tight">' + notes + '</ul>';
    $('results').style.display = 'block';
    $('results').scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  function run() {
    hideError();
    var btn = $('run');
    btn.disabled = true;
    btn.textContent = 'Running…';
    setTimeout(function () {
      try {
        var paramcd = state.params.length > 1 ? $('paramcd').value : null;
        var res = analyze({
          adsl: state.adslBuf, adtte: state.adtteBuf, adrs: state.adrsBuf, adtr: state.adtrBuf, adae: state.adaeBuf,
          adtteName: state.adtteName
        }, paramcd);
        renderResults(res);
      } catch (e) {
        showError(e.message || String(e));
      } finally {
        btn.disabled = false;
        btn.textContent = 'Run efficacy-agent';
        updateRunButton();
      }
    }, 30);
  }

  function loadDemo() {
    hideError();
    var btn = $('demo');
    btn.disabled = true;
    btn.textContent = 'Loading pilot data…';
    Promise.all([
      fetch('demo/adsl.xpt').then(function (r) { if (!r.ok) throw new Error('could not load demo/adsl.xpt'); return r.arrayBuffer(); }),
      fetch('demo/adtte.xpt').then(function (r) { if (!r.ok) throw new Error('could not load demo/adtte.xpt'); return r.arrayBuffer(); })
    ]).then(function (bufs) {
      state.adslBuf = bufs[0]; state.adtteBuf = bufs[1];
      state.adslName = 'adsl.xpt (CDISC pilot)'; state.adtteName = 'adtte.xpt (CDISC pilot)';
      $('adsl-name').textContent = 'adsl.xpt (CDISC pilot, ' + fmtSize(bufs[0].byteLength) + ')';
      $('adtte-name').textContent = 'adtte.xpt (CDISC pilot, ' + fmtSize(bufs[1].byteLength) + ')';
      state.adrsBuf = null; state.adrsName = '';
      $('adrs-name').textContent = '';
      state.adtrBuf = null; state.adtrName = '';
      $('adtr-name').textContent = '';
      state.adaeBuf = null; state.adaeName = '';
      $('adae-name').textContent = '';
      refreshParams();
      updateRunButton();
      run();
    }).catch(function (e) {
      showError(e.message || String(e));
    }).finally(function () {
      btn.disabled = false;
      btn.textContent = 'Try with the CDISC pilot data';
    });
  }

  /* Synthetic study (20 subjects, one arm, PFS) with a multi-visit ADRS
   * and an ADAE, so the demo shows every plot including waterfall,
   * spider and all three bar-chart modes. Its ADTR carries the same
   * percent-change values as the ADRS, so the demo waterfall and spider
   * now read from ADTR. */
  function loadDemoSyn() {
    hideError();
    var btn = $('demo-syn');
    btn.disabled = true;
    btn.textContent = 'Loading synthetic data…';
    Promise.all([
      fetch('demo/syn_adsl.xpt').then(function (r) { if (!r.ok) throw new Error('could not load demo/syn_adsl.xpt'); return r.arrayBuffer(); }),
      fetch('demo/syn_adtte.xpt').then(function (r) { if (!r.ok) throw new Error('could not load demo/syn_adtte.xpt'); return r.arrayBuffer(); }),
      fetch('demo/syn_adrs.xpt').then(function (r) { if (!r.ok) throw new Error('could not load demo/syn_adrs.xpt'); return r.arrayBuffer(); }),
      fetch('demo/syn_adae.xpt').then(function (r) { if (!r.ok) throw new Error('could not load demo/syn_adae.xpt'); return r.arrayBuffer(); }),
      fetch('demo/syn_adtr.xpt').then(function (r) { if (!r.ok) throw new Error('could not load demo/syn_adtr.xpt'); return r.arrayBuffer(); })
    ]).then(function (bufs) {
      state.adslBuf = bufs[0]; state.adtteBuf = bufs[1]; state.adrsBuf = bufs[2]; state.adaeBuf = bufs[3]; state.adtrBuf = bufs[4];
      state.adslName = 'syn_adsl.xpt (synthetic)'; state.adtteName = 'syn_adtte.xpt (synthetic)'; state.adrsName = 'syn_adrs.xpt (synthetic)'; state.adaeName = 'syn_adae.xpt (synthetic)'; state.adtrName = 'syn_adtr.xpt (synthetic)';
      $('adsl-name').textContent = 'syn_adsl.xpt (synthetic, ' + fmtSize(bufs[0].byteLength) + ')';
      $('adtte-name').textContent = 'syn_adtte.xpt (synthetic, ' + fmtSize(bufs[1].byteLength) + ')';
      $('adrs-name').textContent = 'syn_adrs.xpt (synthetic, ' + fmtSize(bufs[2].byteLength) + ')';
      $('adae-name').textContent = 'syn_adae.xpt (synthetic, ' + fmtSize(bufs[3].byteLength) + ')';
      $('adtr-name').textContent = 'syn_adtr.xpt (synthetic, ' + fmtSize(bufs[4].byteLength) + ')';
      refreshParams();
      updateRunButton();
      run();
    }).catch(function (e) {
      showError(e.message || String(e));
    }).finally(function () {
      btn.disabled = false;
      btn.textContent = 'Try with synthetic data (all plots)';
    });
  }

  function init() {
    wireDrop('drop-adsl', 'file-adsl', 'adsl');
    wireDrop('drop-adtte', 'file-adtte', 'adtte');
    wireDrop('drop-adrs', 'file-adrs', 'adrs');
    wireDrop('drop-adtr', 'file-adtr', 'adtr');
    wireDrop('drop-adae', 'file-adae', 'adae');
    $('run').addEventListener('click', run);
    $('demo').addEventListener('click', loadDemo);
    $('demo-syn').addEventListener('click', loadDemoSyn);
    /* Tabs and theme swatches live inside #results, which is re-rendered
     * on every run and theme change — delegate from the section itself. */
    $('results').addEventListener('click', function (e) {
      var t = e.target;
      var tab = t.closest ? t.closest('.tab') : null;
      if (tab && !tab.disabled) showPlot(tab.getAttribute('data-plot'));
      var tb = t.closest ? t.closest('.theme-btn') : null;
      if (tb && !tb.classList.contains('km-preset')) setTheme(tb.getAttribute('data-theme'));
      var kp = t.closest ? t.closest('.km-preset') : null;
      if (kp) { kmPreset = kp.getAttribute('data-preset'); rerenderFigures(); }
      if (t.id === 'forest-add-row') {
        forestTableRows.push({ label: '', est: null, lo: null, hi: null, n: null });
        rerenderFigures();
      }
      var del = t.closest ? t.closest('.forest-del') : null;
      if (del) {
        forestTableRows.splice(Number(del.getAttribute('data-i')), 1);
        rerenderFigures();
      }
    });
    /* Table cells are edited in place: update the stored row and
     * re-draw only the plot (a full re-render would rebuild the inputs
     * and drop the caret mid-typing). */
    $('results').addEventListener('input', function (e) {
      var t = e.target;
      if (!t || !t.classList || !t.classList.contains('forest-cell')) return;
      var i = Number(t.getAttribute('data-i')), f = t.getAttribute('data-f');
      if (!forestTableRows[i]) return;
      if (f === 'label') forestTableRows[i].label = t.value;
      else forestTableRows[i][f] = t.value === '' ? null : Number(t.value);
      refreshForestPlot();
    });
    /* KM controls are re-rendered with the figures area too, so their
     * changes are also delegated: arm checkboxes, the compare toggle and
     * its two arm dropdowns, and the 95% CI checkbox. The bar-chart
     * mode and stratified dropdowns are delegated the same way. */
    $('results').addEventListener('change', function (e) {
      var t = e.target;
      if (!t || !t.classList) return;
      if (t.id === 'bar-mode') {
        barMode = t.value;
        rerenderFigures();
      } else if (t.id === 'bar-outcome') {
        barOutcomeCol = t.value || null;
        rerenderFigures();
      } else if (t.id === 'bar-strat') {
        barStratCol = t.value || null;
        rerenderFigures();
      } else if (t.id === 'forest-mode') {
        forestMode = t.value;
        rerenderFigures();
      } else if (t.id === 'forest-subgroup') {
        forestSubgroup = t.value || null;
        rerenderFigures();
      } else if (t.id === 'forest-ref') {
        forestRefArm = t.value || null;
        rerenderFigures();
      } else if (t.id === 'forest-est') {
        forestEst = t.value;
        rerenderFigures();
      } else if (t.id === 'forest-measure') {
        forestMeasure = t.value;
        /* The scale follows the measure: log for ratios, linear for
         * differences. The user can still flip it by hand afterwards. */
        forestScale = forestMeasure === 'RD' ? 'linear' : 'log';
        rerenderFigures();
      } else if (t.id === 'forest-scale') {
        forestScale = t.value;
        rerenderFigures();
      } else if (t.classList.contains('km-arm-check')) {
        var name = t.getAttribute('data-arm');
        if (!t.checked) {
          // never allow hiding the last visible arm
          if (visibleKmArms(lastRes).length <= 1) { t.checked = true; return; }
          kmHidden[name] = true;
        } else {
          delete kmHidden[name];
        }
        rerenderFigures();
      } else if (t.id === 'km-compare') {
        if (t.checked) {
          kmCompare = { a: $('km-arm-a').value, b: $('km-arm-b').value };
          kmHidden = {};
        } else {
          kmCompare = null;
          kmHidden = {};
        }
        rerenderFigures();
      } else if (t.id === 'km-arm-a' || t.id === 'km-arm-b') {
        if (kmCompare) {
          kmCompare = { a: $('km-arm-a').value, b: $('km-arm-b').value };
          rerenderFigures();
        }
      } else if (t.id === 'km-ci') {
        kmShowCI = t.checked;
        rerenderFigures();
      }
    });
    updateRunButton();
  }

  global.EffTool = {
    EffError: EffError,
    loadStudy: loadStudy,
    resolveArm: resolveArm,
    kmCurve: kmCurve,
    kmCurveCI: kmCurveCI,
    kmMedian: kmMedian,
    KM_PRESETS: KM_PRESETS,
    KM_PRESET_ORDER: KM_PRESET_ORDER,
    getKmState: function () {
      return { preset: kmPreset, showCI: kmShowCI, compare: kmCompare,
               compareDefault: kmCompareDefault, hidden: kmHidden };
    },
    setKmPreset: function (name) { if (KM_PRESETS[name]) { kmPreset = name; rerenderFigures(); } },
    computeStats: computeStats,
    narrate: narrate,
    verify: verify,
    pickWaterfallParam: pickWaterfallParam,
    resolvePchgSource: resolvePchgSource,
    renderKM: renderKM,
    renderSwimmer: renderSwimmer,
    renderWaterfall: renderWaterfall,
    renderSpider: renderSpider,
    buildSpiderSeries: buildSpiderSeries,
    responseSummary: responseSummary,
    aeIncidence: aeIncidence,
    stratifiedOutcome: stratifiedOutcome,
    renderGroupedBars: renderGroupedBars,
    charColumns: charColumns,
    ynColumns: ynColumns,
    barDefaults: barDefaults,
    getBarState: function () {
      return { mode: barMode, outcome: barOutcomeCol, strat: barStratCol };
    },
    setBarMode: function (mode) {
      if (mode === 'response' || mode === 'ae' || mode === 'stratified') {
        barMode = mode; rerenderFigures();
      }
    },
    borBySubject: borBySubject,
    wilsonCI: wilsonCI,
    newcombeDiff: newcombeDiff,
    woolfOR: woolfOR,
    forestComputed: forestComputed,
    renderForest: renderForest,
    getForestState: function () {
      return { mode: forestMode, est: forestEst, subgroup: forestSubgroup,
        refArm: forestRefArm, measure: forestMeasure, scale: forestScale,
        tableRows: forestTableRows.map(function (r) { return Object.assign({}, r); }) };
    },
    setForestMode: function (mode) {
      if (mode === 'computed' || mode === 'table') { forestMode = mode; rerenderFigures(); }
    },
    setForestTableRows: function (rows) {
      forestTableRows = rows.map(function (r) { return Object.assign({}, r); });
      rerenderFigures();
    },
    bestPerSubject: bestPerSubject,
    resolveSwimGroup: resolveSwimGroup,
    pickResponseParam: pickResponseParam,
    swimmerMarkers: swimmerMarkers,
    MONTH_DAYS: MONTH_DAYS,
    DURABLE_DAYS: DURABLE_DAYS,
    THEMES: THEMES,
    THEME_ORDER: THEME_ORDER,
    getTheme: function () { return currentTheme; },
    setTheme: setTheme,
    analyze: analyze,
    pyRound: pyRound,
    init: init
  };

  if (typeof document !== 'undefined' && document.readyState !== 'loading') init();
  else if (typeof document !== 'undefined') document.addEventListener('DOMContentLoaded', init);
})(typeof globalThis !== 'undefined' ? globalThis : this);
