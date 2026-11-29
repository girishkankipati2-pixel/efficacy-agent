"""E2E checks for the log-rank p-value on the KM plot (Task 3).
Ground truth: the independent from-formula Python implementation in
logrank_verify.py (same directory), checked against hand-computed
datasets there. Pilot values: all 3 arms chi2=60.27, 2 df, p=8.18e-14
("p < 0.0001"); Low vs High chi2=1.16, 1 df, p=0.282.
Run: python3 web/tests/e2e-try-logrank.py (server on :8931).
"""
import os, subprocess, sys, time
from playwright.sync_api import sync_playwright

import pyreadstat  # run with ~/workspace/trace-agent/.venv/bin/python

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from logrank_verify import logrank as py_logrank

URL = 'http://localhost:8931/try.html'
WEB = '/home/hatch/workspace/efficacy-agent/web'
FIX = WEB + '/tests/fixtures/forest-study'
PILOT = '/home/hatch/workspace/trace-agent-benchmark/pilot'
DEMO = WEB + '/demo'
OUT = '/tmp/e2e-logrank'
os.makedirs(OUT, exist_ok=True)
CHECKS = []

def check(name, ok, detail=''):
    CHECKS.append((name, bool(ok), detail))
    print(('PASS' if ok else 'FAIL'), '-', name, detail)

def dom_click(page, sel):
    page.evaluate("document.querySelector('%s').click()" % sel)
    page.wait_for_timeout(300)

def wait_for_results(page, label):
    page.wait_for_function(
        "document.querySelector('#results h2') && document.querySelector('#results h2').textContent.indexOf('%s') >= 0" % label,
        timeout=30000)

KM = '.panel[data-panel="km"] '
def lr_text(page, kind):
    el = page.query_selector(KM + 'text[data-kind="%s"]' % kind)
    # SVG <text> is not an HTMLElement: inner_text() throws, so use
    # text_content() for the annotation text.
    return el.text_content() if el else None

def panel_note(page):
    return page.inner_text(KM + 'p.note')

def main():
    # ---- ground truth from pyreadstat + the independent implementation ----
    df, _ = pyreadstat.read_xport(PILOT + '/adtte.xpt')
    rows = [{'ARM': str(r['TRTP']).strip(), 'AVAL': float(r['AVAL']), 'CNSR': int(r['CNSR'])}
            for _, r in df.iterrows()]
    ALL = ['Placebo', 'Xanomeline Low Dose', 'Xanomeline High Dose']
    py_all = py_logrank(rows, ALL)
    py_ph = py_logrank([r for r in rows if r['ARM'] in ('Placebo', 'Xanomeline High Dose')],
                       ['Placebo', 'Xanomeline High Dose'])
    py_lh = py_logrank([r for r in rows if r['ARM'] in ('Xanomeline Low Dose', 'Xanomeline High Dose')],
                       ['Xanomeline Low Dose', 'Xanomeline High Dose'])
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
            # ---- JS logrank vs independent Python (EffTool, direct) ----
            js_all = p.evaluate(
                "([r, a]) => window.EffTool.logrank(r, a)", [rows, ALL])
            check('JS logrank matches Python, all 3 arms (chi2 within 1e-6, p within 1e-4)',
                  abs(js_all['chi2'] - py_all[0]) < 1e-6 and abs(js_all['p'] - py_all[2]) < 1e-4
                  and js_all['df'] == 2,
                  'js chi2=%.6f p=%.3g | py chi2=%.6f p=%.3g' % (js_all['chi2'], js_all['p'], py_all[0], py_all[2]))
            js_scratch = p.evaluate(
                "([r, a]) => window.EffTool.logrankScratch(r, a)", [rows, ALL])
            check('logrankScratch agrees with logrank (chi2 within 1e-6)',
                  abs(js_scratch['chi2'] - js_all['chi2']) < 1e-6,
                  'dchi2=%.2e' % abs(js_scratch['chi2'] - js_all['chi2']))
            check('formatP: p < 0.0001 for the pilot',
                  p.evaluate("() => window.EffTool.formatP(%f)" % py_all[2]) == 'p < 0.0001')
            check('formatP: 3 significant digits otherwise',
                  p.evaluate("() => window.EffTool.formatP(%f)" % py_lh[2]) == 'p = 0.282')
            # ---- pilot demo: annotation in every preset ----
            p.click('#demo')
            wait_for_results(p, 'Dermatologic')
            for preset in ['Survminer', 'Journal', 'Classic', 'Minimal', 'Bold']:
                dom_click(p, '.km-preset[data-preset="%s"]' % preset)
                check('%s preset carries the log-rank annotation' % preset,
                      lr_text(p, 'logrank') == 'Log-rank' and lr_text(p, 'logrank-p') == 'p < 0.0001',
                      '%r / %r' % (lr_text(p, 'logrank'), lr_text(p, 'logrank-p')))
            dom_click(p, '.km-preset[data-preset="Survminer"]')
            # ---- narration + verification table ----
            txt = p.inner_text('#results')
            check('narration states the log-rank test once (arms + df + p)',
                  'The log-rank test across Placebo, Xanomeline High Dose, Xanomeline Low Dose (2 df) gives p < 0.0001' in txt)
            check('verification table has the log-rank rows, all PASS',
                  'log-rank chi-square' in txt and 'log-rank df' in txt and
                  'log-rank p-value' in txt and '31/31' in txt and 'ALL CHECKS PASSED' in txt)
            check('KM panel note states arms + df',
                  'Log-rank test across Placebo, Xanomeline High Dose, Xanomeline Low Dose (2 df): p < 0.0001' in panel_note(p))
            check('no hazard ratio value anywhere (only the "no HR" disclaimer)',
                  'HR =' not in txt and 'hazard ratio =' not in txt.lower() and
                  'No hazard ratio' in txt)
            # The forest footnote is checked on the forest fixture below
            # (the pilot forest panel shows a needs-ADRS note, not the
            # footnote, so it cannot be checked here).
            # ---- arm picker updates the test ----
            p.click('.km-arm-check[data-arm="Xanomeline Low Dose"]')
            p.wait_for_timeout(300)
            check('hiding Low: annotation still p < 0.0001 (Placebo vs High)',
                  lr_text(p, 'logrank-p') == 'p < 0.0001')
            check('hiding Low: note now says 1 df, two arms',
                  'Log-rank test across Placebo, Xanomeline High Dose (1 df): p < 0.0001' in panel_note(p))
            js_ph = p.evaluate(
                "([r, a]) => window.EffTool.logrank(r, a)",
                [rows, ['Placebo', 'Xanomeline High Dose']])
            check('JS 2-arm value matches Python (Placebo vs High)',
                  abs(js_ph['chi2'] - py_ph[0]) < 1e-6 and abs(js_ph['p'] - py_ph[2]) < 1e-4,
                  'js chi2=%.6f p=%.3g | py chi2=%.6f p=%.3g' % (js_ph['chi2'], js_ph['p'], py_ph[0], py_ph[2]))
            p.click('.km-arm-check[data-arm="Xanomeline High Dose"]')
            p.wait_for_timeout(300)
            check('one arm visible: annotation hidden',
                  lr_text(p, 'logrank') is None and lr_text(p, 'logrank-p') is None)
            check('one arm visible: no log-rank sentence in the note',
                  'Log-rank test across' not in panel_note(p))
            p.click('.km-arm-check[data-arm="Xanomeline High Dose"]')
            p.click('.km-arm-check[data-arm="Xanomeline Low Dose"]')
            p.wait_for_timeout(300)
            # ---- two-arm compare: Low vs High -> p = 0.282 ----
            dom_click(p, '#km-compare')
            p.evaluate("""() => {
                const a = document.querySelector('#km-arm-a'), b = document.querySelector('#km-arm-b');
                a.value = 'Xanomeline Low Dose'; b.value = 'Xanomeline High Dose';
                a.dispatchEvent(new Event('change', {bubbles: true}));
                b.dispatchEvent(new Event('change', {bubbles: true})); }""")
            p.wait_for_timeout(300)
            check('compare Low vs High: annotation reads p = 0.282',
                  lr_text(p, 'logrank-p') == 'p = 0.282', repr(lr_text(p, 'logrank-p')))
            check('compare Low vs High: note states 1 df',
                  'Log-rank test across Xanomeline High Dose, Xanomeline Low Dose (1 df): p = 0.282' in panel_note(p))
            # ---- downloaded KM PNG carries the annotation (same SVG render) ----
            with p.expect_download(timeout=15000) as dl_info:
                p.evaluate("document.querySelector('.panel[data-panel=\"km\"] .dl-png').click()")
            dl = dl_info.value
            path = os.path.join(OUT, dl.suggested_filename)
            dl.save_as(path)
            data = open(path, 'rb').read()
            check('downloaded KM PNG is a valid PNG (annotation is part of the SVG it was rasterised from)',
                  data[:8] == b'\x89PNG\r\n\x1a\n' and len(data) > 1000 and
                  lr_text(p, 'logrank-p') == 'p = 0.282', '%d bytes' % len(data))
            # ---- synthetic: one arm, no log-rank anywhere ----
            p.goto(URL)
            p.click('#demo-syn')
            wait_for_results(p, 'Progression-Free Survival')
            check('synthetic (1 arm): no log-rank annotation',
                  lr_text(p, 'logrank') is None)
            check('synthetic: no log-rank rows in the verification table',
                  'log-rank chi-square' not in p.inner_text('#results') and '14/14' in p.inner_text('#results'))
            # ---- forest footnote (unchanged by the log-rank work) ----
            # On the forest fixture the forest plot renders, so its
            # footnote is present: it must still say no p-value is
            # computed (the log-rank p-value lives on the KM plot only).
            p.goto(URL)
            p.set_input_files('#file-adsl', FIX + '/ADSL.xpt')
            p.set_input_files('#file-adtte', FIX + '/ADTTE.xpt')
            p.set_input_files('#file-adrs', FIX + '/ADRS.xpt')
            p.wait_for_function("document.getElementById('run').disabled === false", timeout=15000)
            p.click('#run')
            wait_for_results(p, 'Progression-Free Survival')
            dom_click(p, '.tab[data-plot="forest"]')
            check('forest footnote still says no p-value is computed',
                  'no p-value is computed' in p.inner_text('.panel[data-panel="forest"]'))
            check('no console errors', len(errs) == 0, '; '.join(errs[:3]))
            b.close()
    finally:
        srv.terminate()
    n_fail = sum(1 for _, ok, _ in CHECKS if not ok)
    print('\n%d checks, %d failed' % (len(CHECKS), n_fail))
    sys.exit(1 if n_fail else 0)

if __name__ == '__main__':
    main()
