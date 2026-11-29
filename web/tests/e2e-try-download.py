"""E2E checks for in-app downloads (Task 1): per-plot Download PNG,
Download report (.html), Print / Save as PDF. PNGs are verified by
magic bytes + non-trivial size; the report by its contents.
Run: python3 web/tests/e2e-try-download.py (server on :8931).
"""
import os, subprocess, sys, time
from playwright.sync_api import sync_playwright

URL = 'http://localhost:8931/try.html'
WEB = '/home/hatch/workspace/efficacy-agent/web'
DEMO = WEB + '/demo'
FIX = WEB + '/tests/fixtures/forest-study'
OUT = '/tmp/e2e-downloads'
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

def download(page, sel):
    """Click sel (JS click) and return (filename, bytes) of the download."""
    with page.expect_download(timeout=15000) as dl_info:
        page.evaluate("document.querySelector('%s').click()" % sel)
    dl = dl_info.value
    path = os.path.join(OUT, dl.suggested_filename)
    dl.save_as(path)
    with open(path, 'rb') as f:
        return dl.suggested_filename, f.read()

def is_png(data):
    return data[:8] == b'\x89PNG\r\n\x1a\n' and len(data) > 1000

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
            # ---- pilot demo: KM / swimmer render; bars + forest need data ----
            p.click('#demo')
            wait_for_results(p, 'Dermatologic')
            check('report + print buttons present (pilot)',
                  p.query_selector('#dl-report') is not None and
                  p.query_selector('#dl-print') is not None)
            for key, fname in [('km', 'efficacy-agent-km-plot.png'),
                               ('swim', 'efficacy-agent-swimmer-plot.png')]:
                dom_click(p, '.tab[data-plot="%s"]' % key)
                btn = p.query_selector('.panel[data-panel="%s"] .dl-png' % key)
                check('pilot %s tab shows a Download PNG button' % key, btn is not None)
                if btn:
                    name, data = download(p, '.panel[data-panel="%s"] .dl-png' % key)
                    check('pilot %s PNG downloads as %s, valid PNG' % (key, fname),
                          name == fname and is_png(data), '%s %d bytes' % (name, len(data)))
            # bars on the pilot (no ADRS) shows a "needs data" note, no button
            dom_click(p, '.tab[data-plot="bars"]')
            btxt = p.inner_text('.panel[data-panel="bars"]')
            check('pilot bars (no ADRS): needs-data note, no Download PNG',
                  'needs ADRS data' in btxt and
                  p.query_selector('.panel[data-panel="bars"] .dl-png') is None, btxt[:120])
            # forest on the pilot (no ADRS) shows a "needs data" note, no button
            dom_click(p, '.tab[data-plot="forest"]')
            ftxt = p.inner_text('.panel[data-panel="forest"]')
            check('pilot forest (no ADRS): needs-data note, no Download PNG',
                  'needs ADRS data' in ftxt and
                  p.query_selector('.panel[data-panel="forest"] .dl-png') is None, ftxt[:120])
            # waterfall / spider tabs are disabled on the pilot (no plot, no button)
            check('pilot waterfall tab disabled', p.query_selector('.tab[data-plot="wf"]').is_disabled())
            check('pilot spider tab disabled', p.query_selector('.tab[data-plot="spider"]').is_disabled())
            # ---- report download (pilot) ----
            name, data = download(p, '#dl-report')
            text = data.decode('utf-8', 'replace')
            check('report downloads as efficacy-agent-report.html',
                  name == 'efficacy-agent-report.html', name)
            check('report is standalone HTML', text.lstrip().startswith('<!DOCTYPE html>'))
            check('report contains the narration', 'Median time to event' in text)
            check('report contains the verification table',
                  'log-rank chi-square' in text and '31/31' in text)
            check('report embeds the KM plot as a PNG data URL',
                  'data:image/png;base64,' in text)
            # ---- print button triggers window.print ----
            p.evaluate("() => { window.__printed = false; window.print = () => { window.__printed = true; }; }")
            p.click('#dl-print')
            check('Print button calls window.print',
                  p.evaluate("() => window.__printed"))
            # ---- synthetic demo: five plots render; forest needs 2 arms ----
            p.goto(URL)
            p.click('#demo-syn')
            wait_for_results(p, 'Progression-Free Survival')
            for key, fname in [('km', 'efficacy-agent-km-plot.png'),
                               ('swim', 'efficacy-agent-swimmer-plot.png'),
                               ('wf', 'efficacy-agent-waterfall-plot.png'),
                               ('spider', 'efficacy-agent-spider-plot.png'),
                               ('bars', 'efficacy-agent-bar-charts-response.png')]:
                dom_click(p, '.tab[data-plot="%s"]' % key)
                btn = p.query_selector('.panel[data-panel="%s"] .dl-png' % key)
                check('synthetic %s tab shows a Download PNG button' % key, btn is not None)
                if btn:
                    name, data = download(p, '.panel[data-panel="%s"] .dl-png' % key)
                    check('synthetic %s PNG downloads as %s, valid PNG' % (key, fname),
                          name == fname and is_png(data), '%s %d bytes' % (name, len(data)))
            # forest on the synthetic demo (one arm) shows a needs-data note, no button
            dom_click(p, '.tab[data-plot="forest"]')
            ftxt = p.inner_text('.panel[data-panel="forest"]')
            check('synthetic forest (one arm): needs-data note, no Download PNG',
                  'at least two arms' in ftxt and
                  p.query_selector('.panel[data-panel="forest"] .dl-png') is None, ftxt[:120])
            # ---- forest fixture (two arms + ADRS): forest PNG downloads ----
            p.goto(URL)
            p.set_input_files('#file-adsl', FIX + '/ADSL.xpt')
            p.set_input_files('#file-adtte', FIX + '/ADTTE.xpt')
            p.set_input_files('#file-adrs', FIX + '/ADRS.xpt')
            p.wait_for_function("document.getElementById('run').disabled === false", timeout=15000)
            p.click('#run')
            wait_for_results(p, 'Progression-Free Survival')
            dom_click(p, '.tab[data-plot="forest"]')
            btn = p.query_selector('.panel[data-panel="forest"] .dl-png')
            check('forest fixture tab shows a Download PNG button', btn is not None)
            if btn:
                name, data = download(p, '.panel[data-panel="forest"] .dl-png')
                check('forest fixture PNG downloads as efficacy-agent-forest-plot-computed.png, valid PNG',
                      name == 'efficacy-agent-forest-plot-computed.png' and is_png(data),
                      '%s %d bytes' % (name, len(data)))
            check('no console errors', len(errs) == 0, '; '.join(errs[:3]))
            b.close()
    finally:
        srv.terminate()
    n_fail = sum(1 for _, ok, _ in CHECKS if not ok)
    print('\n%d checks, %d failed' % (len(CHECKS), n_fail))
    sys.exit(1 if n_fail else 0)

if __name__ == '__main__':
    main()
