"""Consolidated regression suite for the efficacy-agent Try-it page.

Replaces the four original suites (/tmp/e2e-try.py, e2e-try-plots.py,
e2e-try-swimmer.py, e2e-try-km.py), which were lost when /tmp was wiped
— the suites and their fixtures now live in web/tests/ so that cannot
recur. Coverage is the same ground the originals checked: run gating
and error paths, pilot/synthetic known numbers, plot tabs and themes,
waterfall/spider counts, swimmer marker counts, KM arm picker /
two-arm compare / presets / 95% CI band (values from the independent
Python check in the KM work: hand-computed dataset + pilot spot-checks).

Run: python3 web/tests/e2e-regression.py (server on :8931).
"""
import subprocess, sys, time
from playwright.sync_api import sync_playwright

URL = 'http://localhost:8931/try.html'
WEB = '/home/hatch/workspace/efficacy-agent/web'
PILOT = '/home/hatch/workspace/trace-agent-benchmark/pilot'
FIX = WEB + '/tests/fixtures'
CHECKS = []

def check(name, ok, detail=''):
    CHECKS.append((name, bool(ok), detail))
    print(('PASS' if ok else 'FAIL'), '-', name, detail)

def approx(a, b, tol=0.0005):
    return a is not None and abs(a - b) <= tol

def wait_for_results(page, label):
    """Wait for a run to actually finish: the results heading must name
    the expected endpoint. Waiting only for #results to be displayed is
    stale when a previous run's results are still showing."""
    page.wait_for_function(
        "document.querySelector('#results h2') && document.querySelector('#results h2').textContent.indexOf('%s') >= 0" % label,
        timeout=30000)

def dom_click(page, sel):
    page.evaluate("document.querySelector('%s').click()" % sel)
    page.wait_for_timeout(250)

def load_files(page, adsl, adtte, adrs=None):
    page.set_input_files('#file-adsl', adsl)
    page.set_input_files('#file-adtte', adtte)
    if adrs:
        page.set_input_files('#file-adrs', adrs)
    page.wait_for_function("document.getElementById('run').disabled === false", timeout=15000)
    page.click('#run')
    page.wait_for_function("document.getElementById('results').style.display === 'block'", timeout=30000)

def main():
    srv = subprocess.Popen(['python3', '-m', 'http.server', '8931'],
                           cwd=WEB, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    time.sleep(1)
    try:
        with sync_playwright() as pw:
            b = pw.chromium.launch()
            p = b.new_page()
            errs = []
            p.on('pageerror', lambda e: errs.append(str(e)))
            p.on('console', lambda m: errs.append(m.text) if m.type == 'error' else None)
            p.goto(URL)
            # ---- run gating ----
            check('run disabled with no files', p.is_disabled('#run'))
            p.set_input_files('#file-adsl', PILOT + '/adsl.xpt')
            p.wait_for_timeout(300)
            check('run still disabled with ADSL only', p.is_disabled('#run'))
            p.set_input_files('#file-adtte', PILOT + '/adtte.xpt')
            p.wait_for_function("document.getElementById('run').disabled === false", timeout=15000)
            check('run enabled with ADSL + ADTTE', not p.is_disabled('#run'))
            # ---- pilot demo: known numbers ----
            p.click('#demo')
            wait_for_results(p, 'Time to First Dermatologic Event')
            txt = p.inner_text('#results')
            check('pilot: 28/28 verification', '28/28' in txt and 'ALL CHECKS PASSED' in txt)
            check('pilot: 254 subjects, 152 events, 102 censored',
                  '254' in txt and '152' in txt and '102' in txt)
            check('pilot: medians 33d / 36d / Not reached',
                  '33 days' in txt and '36 days' in txt and 'Not reached' in txt)
            check('pilot: 16 censored in first 14 days', '16' in txt and 'first 14 days' in txt)
            check('six tabs present',
                  [t.inner_text() for t in p.query_selector_all('.tab')] ==
                  ['Kaplan-Meier', 'Swimmer', 'Waterfall', 'Spider', 'Bar charts', 'Forest plot'],
                  str([t.inner_text() for t in p.query_selector_all('.tab')]))
            # ---- KM: arm picker, compare, presets, CI (on the pilot) ----
            km = '.panel[data-panel="km"] '
            check('KM: 3 curves (pilot)', len(p.query_selector_all(km + 'path[data-kind="curve"]')) == 3)
            p.click('.km-arm-check[data-arm="Xanomeline Low Dose"]')
            p.wait_for_timeout(300)
            check('KM: unchecking Low leaves 2 curves',
                  len(p.query_selector_all(km + 'path[data-kind="curve"]')) == 2)
            check('KM: unchecking Low removes its at-risk row',
                  'Xanomeline Low Dose' not in p.evaluate(
                      "document.querySelector('.panel[data-panel=\"km\"] svg').textContent"))
            p.click('.km-arm-check[data-arm="Xanomeline Low Dose"]')
            p.wait_for_timeout(300)
            dom_click(p, '#km-compare')
            check('KM compare: exactly 2 curves',
                  len(p.query_selector_all(km + 'path[data-kind="curve"]')) == 2)
            check('KM compare prefill: Placebo vs High Dose',
                  p.input_value('#km-arm-a') == 'Placebo' and p.input_value('#km-arm-b') == 'Xanomeline High Dose',
                  p.input_value('#km-arm-a') + ' vs ' + p.input_value('#km-arm-b'))
            dom_click(p, '#km-compare')  # back to all arms
            dom_click(p, '.km-preset[data-preset="Journal"]')
            w = p.evaluate("document.querySelector('.panel[data-panel=\"km\"] path[data-kind=\"curve\"]').getAttribute('stroke-width')")
            check('Journal preset: thin 1.5px lines', w == '1.5', str(w))
            dom_click(p, '.km-preset[data-preset="Bold"]')
            w = p.evaluate("document.querySelector('.panel[data-panel=\"km\"] path[data-kind=\"curve\"]').getAttribute('stroke-width')")
            check('Bold preset: thick 3px lines', w == '3', str(w))
            dom_click(p, '.km-preset[data-preset="Classic"]')
            p.click('#km-ci')
            p.wait_for_timeout(300)
            check('CI toggle: 3 bands appear',
                  len(p.query_selector_all(km + 'polygon[data-kind="ci-band"]')) == 3,
                  'got %d' % len(p.query_selector_all(km + 'polygon[data-kind="ci-band"]')))
            check('CI band labelled as own-survival CI', 'own survival probability' in p.inner_text('.panel[data-panel="km"]'))
            p.evaluate("window.EffTool.setTheme('Ocean')")
            p.wait_for_timeout(300)
            stroke = p.evaluate("document.querySelector('.panel[data-panel=\"km\"] path[data-kind=\"curve\"][data-arm=\"Xanomeline High Dose\"]').getAttribute('stroke')")
            check('Ocean theme: High Dose curve is #0ea5a4', stroke == '#0ea5a4', str(stroke))
            check('verification still 28/28 after display changes', '28/28' in p.inner_text('#results'))
            # ---- CI math: hand-computed dataset + pilot spot-checks ----
            hand = p.evaluate("""() => {
              const rows = [{AVAL:2,CNSR:0},{AVAL:3,CNSR:0},{AVAL:3,CNSR:1},{AVAL:5,CNSR:0},{AVAL:6,CNSR:1}];
              return window.EffTool.kmCurveCI(rows);
            }""")
            def at(ci, t):
                i = ci['t'].index(t)
                return (ci['s'][i], ci['lo'][i], ci['hi'][i]) if i >= 0 else None
            check('CI hand dataset t=2: S=0.8 [0.2039, 0.9692]',
                  at(hand, 2) is not None and approx(at(hand, 2)[0], 0.8) and approx(at(hand, 2)[1], 0.2039) and approx(at(hand, 2)[2], 0.9692),
                  str(at(hand, 2)))
            check('CI hand dataset t=3: S=0.6 [0.1255, 0.8819]',
                  at(hand, 3) is not None and approx(at(hand, 3)[0], 0.6) and approx(at(hand, 3)[1], 0.1255) and approx(at(hand, 3)[2], 0.8819),
                  str(at(hand, 3)))
            check('CI hand dataset t=5: S=0.3 [0.0123, 0.7190]',
                  at(hand, 5) is not None and approx(at(hand, 5)[0], 0.3) and approx(at(hand, 5)[1], 0.0123) and approx(at(hand, 5)[2], 0.7190),
                  str(at(hand, 5)))
            pilot_ci = p.evaluate("""async () => {
              const [a, b] = await Promise.all([
                fetch('demo/adtte.xpt').then(r => r.arrayBuffer()),
                fetch('demo/adsl.xpt').then(r => r.arrayBuffer())]);
              const adtte = window.EffTool.resolveArm(window.XPT.parseXPT(a).rows, window.XPT.parseXPT(b).rows).rows;
              const out = {};
              for (const arm of ['Placebo', 'Xanomeline Low Dose', 'Xanomeline High Dose']) {
                const ci = window.EffTool.kmCurveCI(adtte.filter(r => r.ARM === arm));
                out[arm] = { t: ci.t, s: ci.s, lo: ci.lo, hi: ci.hi };
              }
              return out;
            }""")
            def pat(arm, t):
                ci = pilot_ci[arm]
                i = ci['t'].index(t)
                return (ci['s'][i], ci['lo'][i], ci['hi'][i]) if i >= 0 else None
            check('CI pilot Placebo t=1: S=0.9884 [0.9203, 0.9984]',
                  pat('Placebo', 1) is not None and approx(pat('Placebo', 1)[0], 0.9884) and approx(pat('Placebo', 1)[1], 0.9203) and approx(pat('Placebo', 1)[2], 0.9984),
                  str(pat('Placebo', 1)))
            check('CI pilot Placebo t=3: S=0.9535 [0.8808, 0.9823]',
                  pat('Placebo', 3) is not None and approx(pat('Placebo', 3)[0], 0.9535) and approx(pat('Placebo', 3)[1], 0.8808) and approx(pat('Placebo', 3)[2], 0.9823),
                  str(pat('Placebo', 3)))
            check('CI pilot Low t=30: S=0.5337 [0.4177, 0.6366]',
                  pat('Xanomeline Low Dose', 30) is not None and approx(pat('Xanomeline Low Dose', 30)[0], 0.5337) and approx(pat('Xanomeline Low Dose', 30)[1], 0.4177) and approx(pat('Xanomeline Low Dose', 30)[2], 0.6366),
                  str(pat('Xanomeline Low Dose', 30)))
            check('CI pilot High t=58: S=0.2430 [0.1471, 0.3520]',
                  pat('Xanomeline High Dose', 58) is not None and approx(pat('Xanomeline High Dose', 58)[0], 0.2430) and approx(pat('Xanomeline High Dose', 58)[1], 0.1471) and approx(pat('Xanomeline High Dose', 58)[2], 0.3520),
                  str(pat('Xanomeline High Dose', 58)))
            # ---- synthetic demo: known numbers + plots + swimmer ----
            p.click('#demo-syn')
            wait_for_results(p, 'Progression-Free Survival')
            txt = p.inner_text('#results')
            check('synthetic: 14/14 verification', '14/14' in txt and 'ALL CHECKS PASSED' in txt)
            check('synthetic: 20 subjects, 13 events, 7 censored, median 120d',
                  '20' in txt and '13' in txt and '120 days' in txt)
            check('synthetic: 5 SVGs (KM, swimmer, waterfall, spider, bars)',
                  p.locator('#results svg').count() == 5, 'got %d' % p.locator('#results svg').count())
            check('waterfall: 20 bars',
                  len(p.query_selector_all('.panel[data-panel="wf"] rect')) == 20,
                  'got %d' % len(p.query_selector_all('.panel[data-panel="wf"] rect')))
            check('spider: 20 subject paths',
                  len(p.query_selector_all('.panel[data-panel="spider"] path')) == 20,
                  'got %d' % len(p.query_selector_all('.panel[data-panel="spider"] path')))
            check('swimmer legend names Disease Stage',
                  'Disease Stage' in p.evaluate("document.querySelector('.group-legend').textContent"))
            sw = '.panel[data-panel="swim"] '
            check('swimmer: 3 CR starts', len(p.query_selector_all(sw + '[data-kind="cr"]')) == 3,
                  'got %d' % len(p.query_selector_all(sw + '[data-kind="cr"]')))
            check('swimmer: 20 PR starts', len(p.query_selector_all(sw + '[data-kind="pr"]')) == 20,
                  'got %d' % len(p.query_selector_all(sw + '[data-kind="pr"]')))
            check('swimmer: 13 episode ends', len(p.query_selector_all(sw + '[data-kind="end"]')) == 13,
                  'got %d' % len(p.query_selector_all(sw + '[data-kind="end"]')))
            check('swimmer: 7 continued-response arrows', len(p.query_selector_all(sw + '[data-kind="arrow"]')) == 7,
                  'got %d' % len(p.query_selector_all(sw + '[data-kind="arrow"]')))
            check('swimmer: 5 durable responders', len(p.query_selector_all(sw + '[data-kind="durable"]')) == 5,
                  'got %d' % len(p.query_selector_all(sw + '[data-kind="durable"]')))
            # ---- error paths ----
            p.goto(URL)
            p.set_input_files('#file-adsl', PILOT + '/adsl.xpt')
            p.set_input_files('#file-adtte', FIX + '/notxpt.txt')
            p.wait_for_function("document.getElementById('run').disabled === false", timeout=15000)
            p.click('#run')
            p.wait_for_function("document.getElementById('error').style.display === 'block'", timeout=15000)
            check('error: not-XPT file', 'not a SAS XPORT file (missing HEADER RECORD)' in p.inner_text('#error'), p.inner_text('#error'))
            p.goto(URL)
            p.set_input_files('#file-adsl', FIX + '/bad-cnsr/ADSL.xpt')
            p.set_input_files('#file-adtte', FIX + '/bad-cnsr/ADTTE.xpt')
            p.wait_for_function("document.getElementById('run').disabled === false", timeout=15000)
            p.click('#run')
            p.wait_for_function("document.getElementById('error').style.display === 'block'", timeout=15000)
            check('error: bad CNSR rejected', 'CNSR must be 0 (event) or 1 (censored)' in p.inner_text('#error'), p.inner_text('#error')[:120])
            # ---- two-param: PARAMCD dropdown ----
            p.goto(URL)
            p.set_input_files('#file-adsl', FIX + '/two-param/ADSL.xpt')
            p.set_input_files('#file-adtte', FIX + '/two-param/ADTTE.xpt')
            p.wait_for_function("document.getElementById('param-wrap').style.display === 'block'", timeout=15000)
            check('two-param: dropdown lists TTDE + TTDE2',
                  [o.get_attribute('value') for o in p.query_selector_all('#paramcd option')] == ['TTDE', 'TTDE2'])
            p.evaluate("() => { const s = document.querySelector('#paramcd'); s.value = 'TTDE2'; }")
            p.click('#run')
            p.wait_for_function("document.getElementById('results').style.display === 'block'", timeout=30000)
            check('two-param: TTDE2 runs', 'TTDE2' in p.inner_text('#results') and '28/28' in p.inner_text('#results'))
            # ---- single-visit + gap spider fixtures ----
            p.goto(URL)
            load_files(p, FIX + '/single-visit/ADSL.xpt', FIX + '/single-visit/ADTTE.xpt', FIX + '/single-visit/ADRS.xpt')
            dom_click(p, '.tab[data-plot="spider"]')
            check('single-visit: spider shows single-visit note', 'single-visit points' in p.inner_text('.panel[data-panel="spider"]'))
            p.goto(URL)
            load_files(p, FIX + '/gap/ADSL.xpt', FIX + '/gap/ADTTE.xpt', FIX + '/gap/ADRS.xpt')
            check('gap fixture: 21 spider paths',
                  len(p.query_selector_all('.panel[data-panel="spider"] path')) == 21,
                  'got %d' % len(p.query_selector_all('.panel[data-panel="spider"] path')))
            check('no console/page errors', not errs, '; '.join(errs[:3]))
            b.close()
    finally:
        srv.terminate()
    failed = [c for c in CHECKS if not c[1]]
    print('\n%d checks, %d failed' % (len(CHECKS), len(failed)))
    sys.exit(1 if failed else 0)

if __name__ == '__main__':
    main()
