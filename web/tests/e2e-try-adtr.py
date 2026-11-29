"""E2E checks for ADTR support (waterfall/spider percent change from ADTR
first, ADRS fallback). Ground truth from pyreadstat on web/demo/syn_*.xpt:
ADTR PCHG values are identical to the ADRS PCHG values (62 rows, -57.4 to
+20.6); best per subject (20): [-57.4, -54.4, -50.3, -50.1, -49.7, -43.8,
-39.0, -33.5, -33.4, -30.3, 8.2, 8.7, 9.7, 9.8, 10.7, 13.2, 14.4, 14.5,
14.8, 15.7]; BOR from ADRS OVR: CR 3 (SYN-018/019/020), PR 17; spider
visits Week 6/12/18/24/30 (ADY 42/84/126/168/210). CLI checks run
separately in the shell (14/14 with and without ADTR, 31/31 pilot).
Run: python3 web/tests/e2e-try-adtr.py (server on :8931).
"""
import os, re, subprocess, sys, time
from playwright.sync_api import sync_playwright

import pyreadstat  # run with ~/workspace/trace-agent/.venv/bin/python

URL = 'http://localhost:8931/try.html'
WEB = '/home/hatch/workspace/efficacy-agent/web'
DEMO = WEB + '/demo'
CHECKS = []

def check(name, ok, detail=''):
    CHECKS.append((name, bool(ok), detail))
    print(('PASS' if ok else 'FAIL'), '-', name, detail)

# ---- ground truth from pyreadstat (not hard-coded) ----
adtr, _ = pyreadstat.read_xport(DEMO + '/syn_adtr.xpt')
adrs, _ = pyreadstat.read_xport(DEMO + '/syn_adrs.xpt')
pch_adtr = adtr[adtr['PARAMCD'] == 'PCHG']
BEST = {u: float(v) for u, v in pch_adtr.groupby('USUBJID')['AVAL'].min().items()}
RANK = {'CR': 0, 'PR': 1, 'SD': 2, 'PD': 3, 'NE': 4}
BOR = {}
for _, r in adrs[adrs['PARAMCD'] == 'OVR'].iterrows():
    u, c = str(r['USUBJID']), str(r['AVALC'])
    if c in RANK and (u not in BOR or RANK[c] < RANK[BOR[u]]):
        BOR[u] = c
SPIDER = {(str(r['USUBJID']), 'Week %d' % int(float(r['ADY']) // 7)): float(r['AVAL'])
          for _, r in pch_adtr.iterrows()}
# Visit-level response category at each subject's best-change visit
# (the AVALC the ADRS-sourced waterfall colours by — PR when the best
# change is <= -30, SD otherwise for this fixture).
VISIT_CAT = {}
for u, g in adrs[adrs['PARAMCD'] == 'PCHG'].groupby('USUBJID'):
    VISIT_CAT[str(u)] = str(g.loc[g['AVAL'].idxmin(), 'AVALC'])
# ADTR with only SUMDIAM (no percent-change parameter) — derived fixture,
# rebuilt every run from syn_adtr.xpt.
NOPCHG_DIR = '/tmp/adtr-nopchg'
os.makedirs(NOPCHG_DIR, exist_ok=True)
pyreadstat.write_xport(adtr[adtr['PARAMCD'] != 'PCHG'],
                       NOPCHG_DIR + '/ADTR.xpt')

def set_select(page, sel_id, value):
    page.evaluate(
        "() => { const s = document.querySelector('%s'); s.value = '%s';"
        " s.dispatchEvent(new Event('change', {bubbles: true})); }" % (sel_id, value))
    page.wait_for_timeout(200)

def wait_for_results(page, label):
    page.wait_for_function(
        "document.querySelector('#results h2') && document.querySelector('#results h2').textContent.indexOf('%s') >= 0" % label,
        timeout=30000)

def dom_click(page, sel):
    page.evaluate("document.querySelector('%s').click()" % sel)
    page.wait_for_timeout(300)

def load_files(page, adsl, adtte, adrs=None, adtr=None):
    page.set_input_files('#file-adsl', adsl)
    page.set_input_files('#file-adtte', adtte)
    if adrs:
        page.set_input_files('#file-adrs', adrs)
    if adtr:
        page.set_input_files('#file-adtr', adtr)
    page.wait_for_function("document.getElementById('run').disabled === false", timeout=15000)
    page.click('#run')
    wait_for_results(page, 'Progression-Free Survival')

def wf_bars(page):
    """{(usubjid): (value, category)} from the waterfall bar titles."""
    titles = page.evaluate(
        "() => Array.from(document.querySelectorAll('.panel[data-panel=\"wf\"] rect title')).map(t => t.textContent)")
    out = {}
    for t in titles:
        m = re.match(r'^(SYN-\d+): (-?[\d.]+)% \((\w[\w ]*)\)$', t)
        if not m:
            return None, 'unparsable title: %r' % t
        out[m.group(1)] = (float(m.group(2)), m.group(3))
    return out, ''

def spider_points(page):
    """{(usubjid, visit label): value} from the spider circle titles."""
    titles = page.evaluate(
        "() => Array.from(document.querySelectorAll('.panel[data-panel=\"spider\"] circle title')).map(t => t.textContent)")
    out = {}
    for t in titles:
        m = re.match(r'^(SYN-\d+) — (.+): (-?[\d.]+)%$', t)
        if not m:
            return None, 'unparsable title: %r' % t
        out[(m.group(1), m.group(2))] = float(m.group(3))
    return out, ''

def close(a, b, tol=0.01):
    return abs(a - b) <= tol

def main():
    srv = subprocess.Popen(['python3', '-m', 'http.server', '8931'],
                           cwd=WEB, stdout=subprocess.DEVNULL,
                           stderr=subprocess.DEVNULL)
    time.sleep(1)
    try:
        with sync_playwright() as pw:
            b = pw.chromium.launch()
            p = b.new_page()
            errs = []
            p.on('pageerror', lambda e: errs.append(str(e)))
            p.on('console', lambda m: errs.append(m.text) if m.type == 'error' else None)
            p.goto(URL)
            check('ADTR file input exists', p.query_selector('#file-adtr') is not None)
            check('What you need mentions ADTR', 'ADTR.xpt' in p.inner_text('body'))
            # ---- synthetic demo (ADTR loaded) ----
            p.click('#demo-syn')
            wait_for_results(p, 'Progression-Free Survival')
            notes = p.inner_text('#results')
            check('demo waterfall note names ADTR',
                  'Waterfall from ADTR parameter PCHG' in notes)
            check('demo spider note names ADTR',
                  'Spider plot from ADTR parameter PCHG' in notes)
            check('demo verification still 14/14', '14/14' in notes)
            dom_click(p, '.tab[data-plot="wf"]')
            txt = p.inner_text('.panel[data-panel="wf"]')
            check('waterfall title names ADTR PCHG', 'ADTR PCHG' in txt)
            bars, err = wf_bars(p)
            check('waterfall has 20 bars', bars is not None and len(bars) == 20,
                  err or ('got %d' % len(bars) if bars else 'none'))
            if bars:
                vals_ok = all(u in bars and close(bars[u][0], BEST[u]) for u in BEST)
                check('waterfall values match ADTR best-per-subject', vals_ok,
                      str(sorted(v[0] for v in bars.values())))
                cats_ok = all(bars[u][1] == BOR[u] for u in BOR)
                check('waterfall colours come from ADRS BOR (3 CR, 17 PR)',
                      cats_ok and sorted(v[1] for v in bars.values()).count('CR') == 3,
                      str(sorted(v[1] for v in bars.values())))
                adtr_bars = dict(bars)
            dom_click(p, '.tab[data-plot="spider"]')
            pts, err = spider_points(p)
            check('spider has 62 points', pts is not None and len(pts) == 62,
                  err or ('got %d' % len(pts) if pts else 'none'))
            if pts:
                check('spider values match ADTR PCHG exactly',
                      all(k in pts and close(pts[k], v) for k, v in SPIDER.items()))
                # Tick labels are bare numbers under the "Week" axis title
                # (point tooltips carry the "Week N" form).
                ticks = p.evaluate(
                    "() => Array.from(document.querySelectorAll('.panel[data-panel=\"spider\"] text[data-kind=\"week-tick\"]'))"
                    ".map(t => t.textContent)")
                check('spider x labels are weeks 0..30',
                      sorted(int(t) for t in ticks) == [0, 6, 12, 18, 24, 30], str(ticks))
            # ---- same files, no ADTR: fallback to ADRS, same values ----
            p.goto(URL)
            load_files(p, DEMO + '/syn_adsl.xpt', DEMO + '/syn_adtte.xpt',
                       DEMO + '/syn_adrs.xpt')
            notes = p.inner_text('#results')
            check('no-ADTR waterfall note names ADRS',
                  'Waterfall from ADRS parameter PCHG' in notes)
            check('no-ADTR spider note names ADRS',
                  'Spider plot from ADRS parameter PCHG' in notes)
            check('no-ADTR: no fallback note (nothing was uploaded)',
                  'ADTR present but' not in notes)
            dom_click(p, '.tab[data-plot="wf"]')
            bars2, err = wf_bars(p)
            # Values identical; categories differ BY DESIGN: the ADRS run
            # colours by the visit-level AVALC at the best visit (10 PR /
            # 10 SD here), the ADTR run by the subject's best overall
            # response from ADRS (3 CR / 17 PR) — ADTR rows carry no AVALC.
            check('no-ADTR waterfall values identical to ADTR run',
                  bars2 is not None and bars is not None and
                  all(close(bars2[u][0], bars[u][0]) for u in bars), err)
            check('no-ADTR waterfall colours are the visit AVALC (10 PR, 10 SD)',
                  bars2 is not None and
                  all(bars2[u][1] == VISIT_CAT[u] for u in VISIT_CAT) and
                  sorted(v[1] for v in bars2.values()).count('PR') == 10 and
                  sorted(v[1] for v in bars2.values()).count('SD') == 10, err)
            # ---- ADTR with only SUMDIAM: falls back to ADRS with a note ----
            p.goto(URL)
            load_files(p, DEMO + '/syn_adsl.xpt', DEMO + '/syn_adtte.xpt',
                       DEMO + '/syn_adrs.xpt', NOPCHG_DIR + '/ADTR.xpt')
            notes = p.inner_text('#results')
            check('SUMDIAM-only ADTR: waterfall from ADRS',
                  'Waterfall from ADRS parameter PCHG' in notes)
            check('SUMDIAM-only ADTR: fallback note names ADRS',
                  'ADTR present but no percent-change parameter found in it; waterfall and spider use ADRS instead.' in notes)
            dom_click(p, '.tab[data-plot="wf"]')
            bars3, err = wf_bars(p)
            check('SUMDIAM-only ADTR: values still the ADRS ones',
                  bars3 is not None and bars is not None and
                  all(close(bars3[u][0], bars[u][0]) for u in bars), err)
            # ---- unreadable ADTR: run survives, ADRS fallback, note ----
            p.goto(URL)
            load_files(p, DEMO + '/syn_adsl.xpt', DEMO + '/syn_adtte.xpt',
                       DEMO + '/syn_adrs.xpt', WEB + '/tests/fixtures/notxpt.txt')
            notes = p.inner_text('#results')
            check('unreadable ADTR: run succeeds, waterfall from ADRS',
                  'Waterfall from ADRS parameter PCHG' in notes)
            check('unreadable ADTR: note says it could not be read',
                  'ADTR.xpt could not be read' in notes)
            # ---- pilot: no ADTR, no ADRS (endpoint is TTDE, not PFS) ----
            p.goto(URL)
            p.click('#demo')
            wait_for_results(p, 'Dermatologic')
            notes = p.inner_text('#results')
            check('pilot notes say no ADTR or ADRS',
                  'No ADTR or ADRS found: waterfall and spider plots skipped.' in notes)
            check('pilot waterfall tab disabled',
                  p.query_selector('.tab[data-plot="wf"]').is_disabled())
            check('pilot verification still 31/31', '31/31' in notes)
            # ---- EffTool resolver, direct ----
            check('EffTool exposes resolvePchgSource',
                  p.evaluate("() => typeof window.EffTool.resolvePchgSource") == 'function')
            check('no console errors', len(errs) == 0, '; '.join(errs[:3]))
            b.close()
    finally:
        srv.terminate()
    n_fail = sum(1 for _, ok, _ in CHECKS if not ok)
    print('\n%d checks, %d failed' % (len(CHECKS), n_fail))
    sys.exit(1 if n_fail else 0)

if __name__ == '__main__':
    main()
