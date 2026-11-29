"""E2E checks for the Forest plot tab (computed mode + table mode).
Ground truth from /tmp/forest_check.py (independent Python, Newcombe +
Woolf written from the formulas) on /tmp/forest-study/ (80 subjects,
Drug vs Placebo, DSTAGE + SEX):
  Stage 1 diff 0.4000 [0.0903, 0.6185], OR 5.4444 [1.4079, 21.0547]
  Stage 2 diff 0.1000 [-0.1842, 0.3635], OR 1.5556 [0.4199, 5.7627]
  F diff 0.3500 [0.0444, 0.5778], OR 4.5000 [1.1656, 17.3729]
  M diff 0.1500 [-0.1457, 0.4123], OR 1.8571 [0.5216, 6.6123]
Run: python3 web/tests/e2e-try-forest.py (server on :8931).
"""
import subprocess, sys, time
from playwright.sync_api import sync_playwright

URL = 'http://localhost:8931/try.html'
FIX = '/home/hatch/workspace/efficacy-agent/web/tests/fixtures/forest-study'
CHECKS = []

def check(name, ok, detail=''):
    CHECKS.append((name, bool(ok), detail))
    print(('PASS' if ok else 'FAIL'), '-', name, detail)

def approx(a, b, tol=0.0005):
    return a is not None and abs(a - b) <= tol

def row_vals(page, label):
    sel = '.panel[data-panel="forest"] g[data-row="%s"]' % label
    el = page.query_selector(sel)
    if not el:
        return None
    return (float(el.get_attribute('data-est')), float(el.get_attribute('data-lo')),
            float(el.get_attribute('data-hi')), el.get_attribute('data-n'))

def row_ok(page, label, est, lo, hi):
    v = row_vals(page, label)
    return v is not None and approx(v[0], est) and approx(v[1], lo) and approx(v[2], hi)

def set_select(page, sel_id, value):
    page.evaluate(
        "() => { const s = document.querySelector('%s'); s.value = '%s';"
        " s.dispatchEvent(new Event('change', {bubbles: true})); }" % (sel_id, value))
    page.wait_for_timeout(250)

def wait_for_results(page, label):
    page.wait_for_function(
        "document.querySelector('#results h2') && document.querySelector('#results h2').textContent.indexOf('%s') >= 0" % label,
        timeout=30000)

def dom_click(page, sel):
    page.evaluate("document.querySelector('%s').click()" % sel)
    page.wait_for_timeout(250)

def main():
    srv = subprocess.Popen(['python3', '-m', 'http.server', '8931'],
                           cwd='/home/hatch/workspace/efficacy-agent/web',
                           stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    time.sleep(1)
    try:
        with sync_playwright() as pw:
            b = pw.chromium.launch()
            p = b.new_page()
            errs = []
            p.on('pageerror', lambda e: errs.append(str(e)))
            p.on('console', lambda m: errs.append(m.text) if m.type == 'error' else None)
            p.goto(URL)
            # ---- standalone renderer: no files at all ----
            svg = p.evaluate("""() => window.EffTool.renderForest({
              title: 't', rows: [{label: 'Overall', est: 0.65, lo: 0.48, hi: 0.88, n: 254, color: '#0369a1'}],
              nullValue: 1, scale: 'log', measureLabel: 'Hazard ratio' })""")
            check('table renderer works with no files (null line at 1)', 'data-null="1"' in svg and 'Overall' in svg)
            # ---- forest fixture: computed mode ----
            p.set_input_files('#file-adsl', FIX + '/ADSL.xpt')
            p.set_input_files('#file-adtte', FIX + '/ADTTE.xpt')
            p.set_input_files('#file-adrs', FIX + '/ADRS.xpt')
            p.wait_for_function("document.getElementById('run').disabled === false", timeout=15000)
            p.click('#run')
            p.wait_for_function("document.getElementById('results').style.display === 'block'", timeout=30000)
            check('forest run verification passes', 'ALL CHECKS PASSED' in p.inner_text('#results'))
            dom_click(p, '.tab[data-plot="forest"]')
            p.locator('#forest-subgroup').wait_for(state='visible', timeout=10000)
            check('computed defaults: subgroup DSTAGE', p.input_value('#forest-subgroup') == 'DSTAGE', p.input_value('#forest-subgroup'))
            check('computed defaults: ref arm Placebo', p.input_value('#forest-ref') == 'Placebo', p.input_value('#forest-ref'))
            check('computed defaults: show difference', p.input_value('#forest-est') == 'diff')
            check('Stage 1 diff 0.40 [0.09, 0.62]', row_ok(p, 'Stage 1 · Drug', 0.4, 0.0903, 0.6185), str(row_vals(p, 'Stage 1 · Drug')))
            check('Stage 2 diff 0.10 [-0.18, 0.36]', row_ok(p, 'Stage 2 · Drug', 0.1, -0.1842, 0.3635), str(row_vals(p, 'Stage 2 · Drug')))
            txt = p.inner_text('.panel[data-panel="forest"]')
            check('numbers show rates + n', '70% vs 30% · n=20/20' in txt and '0.40 [0.09, 0.62]' in txt)
            check('diff mode: null line at 0', p.query_selector('.panel[data-panel="forest"] line[data-null="0"]') is not None)
            check('diff mode: Newcombe named', 'Newcombe' in txt)
            check('diff mode: guardrail footnote (no p-value)', 'no p-value is computed' in txt)
            # odds ratio toggle
            set_select(p, '#forest-est', 'or')
            check('Stage 1 OR 5.44 [1.41, 21.05]', row_ok(p, 'Stage 1 · Drug', 5.4444, 1.4079, 21.0547), str(row_vals(p, 'Stage 1 · Drug')))
            check('Stage 2 OR 1.56 [0.42, 5.76]', row_ok(p, 'Stage 2 · Drug', 1.5556, 0.4199, 5.7627), str(row_vals(p, 'Stage 2 · Drug')))
            check('OR mode: null line at 1', p.query_selector('.panel[data-panel="forest"] line[data-null="1"]') is not None)
            check('OR mode: Woolf named', 'Woolf' in p.inner_text('.panel[data-panel="forest"]'))
            # subgroup switch to SEX (back to diff first)
            set_select(p, '#forest-est', 'diff')
            set_select(p, '#forest-subgroup', 'SEX')
            check('F diff 0.35 [0.04, 0.58]', row_ok(p, 'F · Drug', 0.35, 0.0444, 0.5778), str(row_vals(p, 'F · Drug')))
            check('M diff 0.15 [-0.15, 0.41]', row_ok(p, 'M · Drug', 0.15, -0.1457, 0.4123), str(row_vals(p, 'M · Drug')))
            # reference arm switch: Drug as reference (rates flip sign)
            set_select(p, '#forest-ref', 'Drug')
            check('ref Drug: F diff -0.35', row_ok(p, 'F · Placebo', -0.35, -0.5778, -0.0444), str(row_vals(p, 'F · Placebo')))
            # ---- table mode ----
            set_select(p, '#forest-mode', 'table')
            p.wait_for_timeout(250)
            rows = p.query_selector_all('.panel[data-panel="forest"] g[data-row]')
            check('table mode: prefilled example renders 3 rows', len(rows) == 3, 'got %d' % len(rows))
            check('table Overall HR 0.65 [0.48, 0.88]', row_ok(p, 'Overall', 0.65, 0.48, 0.88), str(row_vals(p, 'Overall')))
            check('table mode: measure defaults to HR', p.input_value('#forest-measure') == 'HR')
            check('table mode: scale defaults to log', p.input_value('#forest-scale') == 'log')
            check('table mode: null line at 1', p.query_selector('.panel[data-panel="forest"] line[data-null="1"]') is not None)
            txt = p.inner_text('.panel[data-panel="forest"]')
            check('table mode: user-supplied label', 'User-supplied estimates' in txt)
            # measure switch to rate difference: null 0, scale linear, heading changes
            set_select(p, '#forest-measure', 'RD')
            check('RD measure: null line at 0', p.query_selector('.panel[data-panel="forest"] line[data-null="0"]') is not None)
            check('RD measure: scale follows to linear', p.input_value('#forest-scale') == 'linear')
            check('RD measure: heading is Rate difference',
                  'Rate difference' in p.evaluate("() => Array.from(document.querySelectorAll('.panel[data-panel=\"forest\"] table th')).map(e => e.textContent).join('|')"))
            # add a row and fill it
            dom_click(p, '#forest-add-row')
            p.fill('input.forest-cell[data-i="3"][data-f="label"]', 'Stage 3')
            p.fill('input.forest-cell[data-i="3"][data-f="est"]', '0.2')
            p.fill('input.forest-cell[data-i="3"][data-f="lo"]', '-0.05')
            p.fill('input.forest-cell[data-i="3"][data-f="hi"]', '0.45')
            p.fill('input.forest-cell[data-i="3"][data-f="n"]', '40')
            p.wait_for_timeout(300)
            check('added row renders in plot', row_ok(p, 'Stage 3', 0.2, -0.05, 0.45), str(row_vals(p, 'Stage 3')))
            # edit the Overall estimate live
            p.fill('input.forest-cell[data-i="0"][data-f="est"]', '0.7')
            p.wait_for_timeout(300)
            check('editing a cell updates the plot', row_ok(p, 'Overall', 0.7, 0.48, 0.88), str(row_vals(p, 'Overall')))
            # delete the added row
            dom_click(p, '.forest-del[data-i="3"]')
            check('delete removes the row', p.query_selector('.panel[data-panel="forest"] g[data-row="Stage 3"]') is None)
            # ---- one-arm data: needs-two-arms note ----
            # (the table mode persists across runs as a viewing preference,
            # so switch back to computed mode first)
            p.click('#demo-syn')
            wait_for_results(p, 'Progression-Free Survival')
            dom_click(p, '.tab[data-plot="forest"]')
            p.wait_for_timeout(300)
            set_select(p, '#forest-mode', 'computed')
            txt = p.inner_text('.panel[data-panel="forest"]')
            check('synthetic (1 arm): needs-two-arms note', 'needs at least two arms' in txt)
            # table mode still works on the one-arm data
            set_select(p, '#forest-mode', 'table')
            check('table mode renders on one-arm data', len(p.query_selector_all('.panel[data-panel="forest"] g[data-row]')) == 3)
            # ---- pilot: no ADRS, computed mode notes it; table still works ----
            p.click('#demo')
            wait_for_results(p, 'Time to First Dermatologic Event')
            dom_click(p, '.tab[data-plot="forest"]')
            p.wait_for_timeout(300)
            set_select(p, '#forest-mode', 'computed')
            txt = p.inner_text('.panel[data-panel="forest"]')
            check('pilot (no ADRS): computed mode notes it', 'needs ADRS data' in txt)
            set_select(p, '#forest-mode', 'table')
            check('table mode renders on pilot data', len(p.query_selector_all('.panel[data-panel="forest"] g[data-row]')) == 3)
            check('verification still ALL CHECKS PASSED (pilot)', 'ALL CHECKS PASSED' in p.inner_text('#results'))
            check('no console/page errors', not errs, '; '.join(errs[:3]))
            b.close()
    finally:
        srv.terminate()
    failed = [c for c in CHECKS if not c[1]]
    print('\n%d checks, %d failed' % (len(CHECKS), len(failed)))
    sys.exit(1 if failed else 0)

if __name__ == '__main__':
    main()
