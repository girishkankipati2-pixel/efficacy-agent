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
  var ARM_COLORS = ['#2563eb', '#dc2626', '#059669', '#d97706', '#7c3aed',
                    '#0891b2', '#be185d', '#65a30d'];
  var PLACEBO_COLOR = '#6b7280';
  var RESP_COLORS = { CR: '#059669', PR: '#2563eb', SD: '#d97706', PD: '#dc2626', NE: '#6b7280' };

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

  /* files: { adsl: ArrayBuffer|null, adtte: ArrayBuffer|null, adrs: ArrayBuffer|null }
   * paramcd: string|null. Returns { adtte, adsl, adrs, paramcd, params }.
   * ADRS is optional; an unreadable ADRS is skipped (adrs=null, note kept). */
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
    return { adtte: filtered, adsl: adsl, adrs: adrs, paramcd: paramcd, params: params, adrsNote: adrsNote };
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

  function armColor(name, index) {
    if (String(name).toLowerCase().indexOf('placebo') >= 0) return PLACEBO_COLOR;
    return ARM_COLORS[index % ARM_COLORS.length];
  }

  /* ---- narration (port of narrate) ---- */

  function narrate(stats, paramLabel, paramcd, longerBetter, nArms) {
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
    paras.push('The swimmer plot shows the same pattern at subject level: long bars ending in open circles are censored subjects, short bars ending in black dots are events.');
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

  /* ---- waterfall parameter pick (port of pick_waterfall_param) ---- */

  function pickWaterfallParam(adrs) {
    if (!adrs || !adrs.length) return null;
    var cols = Object.keys(adrs[0]);
    if (cols.indexOf('PARAMCD') < 0 || cols.indexOf('PARAM') < 0 || cols.indexOf('AVAL') < 0) return null;
    var hasAval = function (rows) { return rows.some(function (r) { return !isMissing(r.AVAL); }); };
    var codes = ['PCHG', 'PCTCHG', 'CHG'];
    for (var i = 0; i < codes.length; i++) {
      var sub = adrs.filter(function (r) { return String(r.PARAMCD) === codes[i]; });
      if (sub.length && hasAval(sub)) return { code: codes[i], rows: sub };
    }
    var mask = adrs.filter(function (r) { return String(r.PARAM).toLowerCase().indexOf('percent change') >= 0; });
    if (mask.length && hasAval(mask)) return { code: String(mask[0].PARAMCD), rows: mask };
    var allCodes = sortedUniqueStrings(adrs.map(function (r) { return r.PARAMCD; }));
    for (var j = 0; j < allCodes.length; j++) {
      var sub2 = adrs.filter(function (r) { return String(r.PARAMCD) === allCodes[j]; });
      if (sub2.length && hasAval(sub2)) return { code: allCodes[j], rows: sub2 };
    }
    return null;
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

  function renderKM(adtte, stats, paramLabel, studyLabel) {
    var W = 960;
    var L = 170, R = 30, T = 64; // wide left margin: at-risk arm names sit left of the plot
    var atRiskRows = stats.arms.length;
    var atRiskH = 24 + atRiskRows * 20;
    var plotW = W - L - R, plotH = 400;
    var H2 = T + plotH + atRiskH + 34 + 30;
    var xmax = Math.max(1, Math.max.apply(null, stats.arms.map(function (a) { return a.max_aval; })));
    var x = function (v) { return L + (v / xmax) * plotW; };
    var y = function (s) { return T + (1 - s / 1.05) * plotH; };
    var s = svgOpen(W, H2);
    s += '<text x="' + (W / 2) + '" y="26" text-anchor="middle" font-size="16" font-weight="bold" fill="#1c2733">Kaplan-Meier: ' + esc(paramLabel) + ' by Treatment Arm</text>';
    s += '<text x="' + (W / 2) + '" y="46" text-anchor="middle" font-size="12.5" fill="#5b6b7a">' + esc(studyLabel) + '</text>';
    // grid + y ticks
    [0, 0.25, 0.5, 0.75, 1.0].forEach(function (v) {
      s += '<line x1="' + L + '" y1="' + y(v) + '" x2="' + (W - R) + '" y2="' + y(v) + '" stroke="#e3e8ee" stroke-width="1"/>';
      s += '<text x="' + (L - 8) + '" y="' + (y(v) + 4) + '" text-anchor="end" font-size="11.5" fill="#5b6b7a">' + v.toFixed(2).replace(/0$/, '') + '</text>';
    });
    // 0.5 reference line
    s += '<line x1="' + L + '" y1="' + y(0.5) + '" x2="' + (W - R) + '" y2="' + y(0.5) + '" stroke="#9ca3af" stroke-width="1" stroke-dasharray="5,4"/>';
    // x ticks
    axisTicks(0, xmax, 8).forEach(function (v) {
      s += '<line x1="' + x(v) + '" y1="' + (T + plotH) + '" x2="' + x(v) + '" y2="' + (T + plotH + 5) + '" stroke="#5b6b7a" stroke-width="1"/>';
      s += '<text x="' + x(v) + '" y="' + (T + plotH + 20) + '" text-anchor="middle" font-size="11.5" fill="#5b6b7a">' + v + '</text>';
    });
    s += '<text x="' + (L + plotW / 2) + '" y="' + (T + plotH + 38) + '" text-anchor="middle" font-size="12.5" fill="#1c2733">Days from treatment start</text>';
    s += '<text x="18" y="' + (T + plotH / 2) + '" text-anchor="middle" font-size="12.5" fill="#1c2733" transform="rotate(-90 18 ' + (T + plotH / 2) + ')">Event-free proportion</text>';
    // axes
    s += '<rect x="' + L + '" y="' + T + '" width="' + plotW + '" height="' + plotH + '" fill="none" stroke="#9ca3af" stroke-width="1"/>';
    // curves
    stats.arms.forEach(function (arm, i) {
      var g = adtte.filter(function (r) { return r.ARM === arm.name; });
      var pts = kmCurve(g);
      var color = armColor(arm.name, i);
      var d = 'M ' + x(0).toFixed(1) + ' ' + y(1).toFixed(1);
      for (var k = 1; k < pts.t.length; k++) {
        d += ' H ' + x(pts.t[k]).toFixed(1) + ' V ' + y(pts.s[k]).toFixed(1);
      }
      s += '<path d="' + d + '" fill="none" stroke="' + color + '" stroke-width="2.2"/>';
      // censor ticks: small vertical marks on the curve at censoring times
      g.forEach(function (r) {
        if (r.CNSR !== 1) return;
        var idx = pts.t.indexOf(r.AVAL);
        if (idx < 0) return;
        var cx = x(r.AVAL), cy = y(pts.s[idx]);
        s += '<line x1="' + cx.toFixed(1) + '" y1="' + (cy - 5).toFixed(1) + '" x2="' + cx.toFixed(1) + '" y2="' + (cy + 5).toFixed(1) + '" stroke="' + color + '" stroke-width="1.6" opacity="0.75"/>';
      });
      // median marker
      if (arm.km_median_days !== null) {
        var mx = x(arm.km_median_days);
        s += '<line x1="' + mx.toFixed(1) + '" y1="' + T + '" x2="' + mx.toFixed(1) + '" y2="' + (T + plotH) + '" stroke="' + color + '" stroke-width="1" stroke-dasharray="2,3" opacity="0.7"/>';
        s += '<circle cx="' + mx.toFixed(1) + '" cy="' + y(0.5).toFixed(1) + '" r="4.5" fill="' + color + '"/>';
      }
    });
    // legend, lower left inside the plot
    var ly = T + plotH - 18 - stats.arms.length * 20;
    stats.arms.forEach(function (arm, i) {
      var color = armColor(arm.name, i);
      var yy = ly + i * 20;
      s += '<line x1="' + (L + 12) + '" y1="' + yy + '" x2="' + (L + 34) + '" y2="' + yy + '" stroke="' + color + '" stroke-width="2.2"/>';
      s += '<text x="' + (L + 40) + '" y="' + (yy + 4) + '" font-size="12" fill="#1c2733">' +
        esc(arm.name) + ' (n=' + arm.n + ', events=' + arm.events + ', censored=' + arm.censored + ')</text>';
    });
    // at-risk table under the axes
    var ay = T + plotH + 58;
    s += '<text x="' + (L - 8) + '" y="' + ay + '" text-anchor="end" font-size="12" font-weight="bold" fill="#1c2733">At risk</text>';
    AT_RISK_DAYS.forEach(function (d) {
      s += '<text x="' + x(d) + '" y="' + ay + '" text-anchor="middle" font-size="11.5" fill="#5b6b7a">' + d + '</text>';
    });
    stats.arms.forEach(function (arm, i) {
      var yy = ay + 20 + i * 20;
      var color = armColor(arm.name, i);
      s += '<text x="' + (L - 8) + '" y="' + yy + '" text-anchor="end" font-size="11.5" fill="' + color + '">' + esc(arm.name) + '</text>';
      AT_RISK_DAYS.forEach(function (d) {
        s += '<text x="' + x(d) + '" y="' + yy + '" text-anchor="middle" font-size="11.5" fill="#1c2733">' + arm.at_risk[String(d)] + '</text>';
      });
    });
    // medians note below the axes (mirrors the CLI: below the axes, not inside)
    var medTxt = stats.arms.map(function (a) {
      return a.km_median_days !== null ? a.name + ' ' + fmt0(a.km_median_days) + ' days' : a.name + ' not reached';
    }).join(', ');
    s += '<text x="' + (W / 2) + '" y="' + (H2 - 12) + '" text-anchor="middle" font-size="13" font-style="italic" fill="#374151">Medians: ' + esc(medTxt) + '.</text>';
    s += '</svg>';
    return s;
  }

  function renderSwimmer(adtte, stats, paramLabel, studyLabel) {
    var rows = [];
    stats.arms.forEach(function (arm, i) {
      var g = adtte.filter(function (r) { return r.ARM === arm.name; })
        .sort(function (a, b) { return a.AVAL - b.AVAL; });
      g.forEach(function (r) { rows.push({ name: arm.name, i: i, aval: r.AVAL, cnsr: r.CNSR }); });
    });
    var W = 960;
    var L = 70, R = 30, T = 64;
    var rowH = rows.length > 100 ? 6 : 7;
    var plotH = rows.length * rowH;
    var legH = 20 * stats.arms.length;
    var H = T + plotH + 52 + legH + 14; // room for x-label + legend below the plot
    var xmax = Math.max(1, Math.max.apply(null, stats.arms.map(function (a) { return a.max_aval; })));
    var plotW = W - L - R;
    var x = function (v) { return L + (v / xmax) * plotW; };
    var s = svgOpen(W, H);
    s += '<text x="' + (W / 2) + '" y="26" text-anchor="middle" font-size="16" font-weight="bold" fill="#1c2733">Swimmer Plot: ' + esc(paramLabel) + ' or Censoring</text>';
    s += '<text x="' + (W / 2) + '" y="46" text-anchor="middle" font-size="12.5" fill="#5b6b7a">' + esc(studyLabel) + '. Black dot = event, open circle = censored.</text>';
    axisTicks(0, xmax, 8).forEach(function (v) {
      s += '<line x1="' + x(v) + '" y1="' + T + '" x2="' + x(v) + '" y2="' + (T + plotH) + '" stroke="#e3e8ee" stroke-width="1"/>';
      s += '<text x="' + x(v) + '" y="' + (T + plotH + 20) + '" text-anchor="middle" font-size="11.5" fill="#5b6b7a">' + v + '</text>';
    });
    s += '<text x="' + (L + plotW / 2) + '" y="' + (T + plotH + 40) + '" text-anchor="middle" font-size="12.5" fill="#1c2733">Days from treatment start to event or censoring</text>';
    rows.forEach(function (row, yi) {
      var yy = T + yi * rowH + rowH / 2;
      var color = armColor(row.name, row.i);
      s += '<rect x="' + L + '" y="' + (yy - rowH * 0.35).toFixed(1) + '" width="' + Math.max(0, x(row.aval) - L).toFixed(1) +
        '" height="' + (rowH * 0.7).toFixed(1) + '" fill="' + color + '" opacity="0.85"/>';
      if (row.cnsr === 0) {
        s += '<circle cx="' + x(row.aval).toFixed(1) + '" cy="' + yy.toFixed(1) + '" r="3" fill="black"/>';
      } else {
        s += '<circle cx="' + x(row.aval).toFixed(1) + '" cy="' + yy.toFixed(1) + '" r="3" fill="white" stroke="black" stroke-width="1.2"/>';
      }
    });
    // legend below the x-axis (never over the bars)
    stats.arms.forEach(function (arm, i) {
      var yy = T + plotH + 62 + i * 20;
      var color = armColor(arm.name, i);
      s += '<rect x="' + L + '" y="' + (yy - 10) + '" width="12" height="12" fill="' + color + '"/>';
      s += '<text x="' + (L + 18) + '" y="' + (yy + 1) + '" font-size="12" fill="#1c2733">' + esc(arm.name) + '</text>';
    });
    s += '</svg>';
    return s;
  }

  function renderWaterfall(adrs, paramLabel) {
    var picked = pickWaterfallParam(adrs);
    if (!picked) {
      return { svg: null, note: 'ADRS present but no usable percent-change parameter found; waterfall skipped.' };
    }
    var sub = picked.rows.filter(function (r) { return !isMissing(r.AVAL); })
      .sort(function (a, b) { return a.AVAL - b.AVAL; });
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
      esc(paramLabel) + ' (' + esc(picked.code) + ', n=' + sub.length + ')</text>';
    s += '<text x="' + (W / 2) + '" y="46" text-anchor="middle" font-size="12.5" fill="#5b6b7a">Percent change from baseline, coloured by response</text>';
    axisTicks(ymin, ymax, 6).forEach(function (v) {
      s += '<line x1="' + L + '" y1="' + y(v) + '" x2="' + (W - R) + '" y2="' + y(v) + '" stroke="#e3e8ee" stroke-width="1"/>';
      s += '<text x="' + (L - 8) + '" y="' + (y(v) + 4) + '" text-anchor="end" font-size="11.5" fill="#5b6b7a">' + v + '</text>';
    });
    s += '<line x1="' + L + '" y1="' + y(0) + '" x2="' + (W - R) + '" y2="' + y(0) + '" stroke="#374151" stroke-width="1"/>';
    if (-30 >= ymin && -30 <= ymax) {
      s += '<line x1="' + L + '" y1="' + y(-30) + '" x2="' + (W - R) + '" y2="' + y(-30) + '" stroke="#059669" stroke-width="1.2" stroke-dasharray="6,4"/>';
      s += '<text x="' + (W - R - 4) + '" y="' + (y(-30) - 6) + '" text-anchor="end" font-size="11.5" fill="#059669">-30% (partial response threshold)</text>';
    }
    if (20 >= ymin && 20 <= ymax) {
      s += '<line x1="' + L + '" y1="' + y(20) + '" x2="' + (W - R) + '" y2="' + y(20) + '" stroke="#dc2626" stroke-width="1.2" stroke-dasharray="6,4"/>';
      s += '<text x="' + (W - R - 4) + '" y="' + (y(20) - 6) + '" text-anchor="end" font-size="11.5" fill="#dc2626">+20% (progression threshold)</text>';
    }
    sub.forEach(function (r, i) {
      var cat = (!isMissing(r.AVALC)) ? String(r.AVALC) : '';
      var color = RESP_COLORS[cat] || '#6b7280';
      var bx = L + i * slot + slot * 0.1;
      var bw = slot * 0.8;
      var y0 = y(0), y1 = y(r.AVAL);
      s += '<rect x="' + bx.toFixed(1) + '" y="' + Math.min(y0, y1).toFixed(1) + '" width="' + bw.toFixed(1) +
        '" height="' + Math.abs(y1 - y0).toFixed(1) + '" fill="' + color + '"><title>' +
        esc(String(r.USUBJID)) + ': ' + r.AVAL + '% (' + (cat || 'no response recorded') + ')</title></rect>';
    });
    s += '<text x="' + (L + plotW / 2) + '" y="' + (H - 24) + '" text-anchor="middle" font-size="12.5" fill="#1c2733">Subjects (sorted by percent change)</text>';
    s += '<text x="18" y="' + (T + plotH / 2) + '" text-anchor="middle" font-size="12.5" fill="#1c2733" transform="rotate(-90 18 ' + (T + plotH / 2) + ')">Percent change from baseline (%)</text>';
    s += '</svg>';
    return { svg: s, note: 'Waterfall from ADRS parameter ' + picked.code + ' (n=' + sub.length + ').' };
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
    var narr = narrate(stats, paramLabel, loaded.paramcd, longerBetter, nArms);
    var notes = [
      'Treatment arm from ' + armed.source + '.',
      longerBetter
        ? 'Endpoint direction rule: PARAMCD ' + loaded.paramcd + " is treated as 'longer is better'."
        : 'Endpoint direction rule: this PARAMCD is not a progression-type endpoint, so the read-out treats shorter time as the event happening sooner. Confirm the direction for novel endpoints.',
      'The narration describes; it does not test. No p-value, hazard ratio, or confidence interval is computed.'
    ];
    var kmSvg = renderKM(adtte, stats, paramLabel, studyLabel);
    var swimSvg = renderSwimmer(adtte, stats, paramLabel, studyLabel);
    var wf = { svg: null, note: null };
    if (!loaded.adrs) {
      notes.push(loaded.adrsNote || 'No ADRS.xpt found: waterfall plot skipped.');
    } else {
      wf = renderWaterfall(loaded.adrs, paramLabel);
      notes.push(wf.note);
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
      swimSvg: swimSvg,
      wfSvg: wf.svg,
      notes: notes
    };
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

  var state = { adslBuf: null, adtteBuf: null, adrsBuf: null, adslName: '', adtteName: '', adrsName: '', params: [] };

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

  function renderResults(res) {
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
      '<h3>Figure 1: Kaplan-Meier curve</h3><div class="fig">' + res.kmSvg + '</div>' +
      '<h3>Figure 2: Swimmer plot</h3><div class="fig">' + res.swimSvg + '</div>' +
      (res.wfSvg
        ? '<h3>Figure 3: Waterfall plot</h3><div class="fig">' + res.wfSvg + '</div>'
        : '<p class="note">No waterfall plot: ' + esc(res.notes[res.notes.length - 1]) + '</p>') +
      '<h3>AI read-out</h3>' + res.paras.map(function (p) { return '<p>' + esc(p) + '</p>'; }).join('') +
      '<h3>Verification</h3>' +
      '<p class="' + (res.nPass === res.checks.length ? 'pass' : 'fail') + ' verdict">' + verdict + '</p>' +
      '<p class="note">Every number in the read-out above was recomputed from the ADaM datasets with independent code. No p-value, hazard ratio, or confidence interval is computed anywhere in this report.</p>' +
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
          adsl: state.adslBuf, adtte: state.adtteBuf, adrs: state.adrsBuf,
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

  function init() {
    wireDrop('drop-adsl', 'file-adsl', 'adsl');
    wireDrop('drop-adtte', 'file-adtte', 'adtte');
    wireDrop('drop-adrs', 'file-adrs', 'adrs');
    $('run').addEventListener('click', run);
    $('demo').addEventListener('click', loadDemo);
    updateRunButton();
  }

  global.EffTool = {
    EffError: EffError,
    loadStudy: loadStudy,
    resolveArm: resolveArm,
    kmCurve: kmCurve,
    kmMedian: kmMedian,
    computeStats: computeStats,
    narrate: narrate,
    verify: verify,
    pickWaterfallParam: pickWaterfallParam,
    renderKM: renderKM,
    renderSwimmer: renderSwimmer,
    renderWaterfall: renderWaterfall,
    analyze: analyze,
    pyRound: pyRound,
    init: init
  };

  if (typeof document !== 'undefined' && document.readyState !== 'loading') init();
  else if (typeof document !== 'undefined') document.addEventListener('DOMContentLoaded', init);
})(typeof globalThis !== 'undefined' ? globalThis : this);
