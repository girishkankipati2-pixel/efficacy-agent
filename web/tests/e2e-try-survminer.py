"""E2E checks for the survminer-style KM preset (Task 2): top legend,
shaded CI bands on by default, median drop lines, at-risk table with
censored counts. Ground truth for the at-risk cells from pyreadstat.
Run: python3 web/tests/e2e-try-survminer.py (server on :8931).
"""
import subprocess, sys, time
from playwright.sync_api import sync_playwright

import pyreadstat  # run with ~/workspace/trace-agent/.venv/bin/python

URL = 'http://localhost:8931/try.html'
WEB = '/home/hatch/workspace/efficacy-agent/web'
PILOT = '/home/hatch/workspace/trace-agent-benchmark/pilot'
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

# ---- ground truth: at-risk and censored counts per arm/day ----
adtte, _ = pyreadstat.read_xport(PILOT + '/adtte.xpt')
ARMS = ['Placebo', 'Xanomeline Low Dose', 'Xanomeline High Dose']
def risk_at(arm, d):
    return int(((adtte['TRTP'] == arm) & (adtte['AVAL'] >= d)).sum())
def cens_at(arm, d):
    return int(((adtte['TRTP'] == arm) & (adtte['CNSR'] == 1) & (adtte['AVAL'] <= d)).sum())

KM = '.panel[data-panel="km"] '
def km_svg_text(page):
    return page.evaluate("document.querySelector('.panel[data-panel=\"km\"] svg').textContent")

def n_bands(page):
    return len(page.query_selector_all(KM + 'polygon[data-kind="ci-band"]'))

def n_drop_lines(page):
    """Vertical dashed median lines that start AT the 0.5 line (the
    Survminer drop style). Classic's median lines share the dash pattern
    but start at the top of the plot, so they are not counted here. The
    drop lines' y1 is rounded to 1 decimal, so compare numerically."""
    return page.evaluate("""() => {
      const half = document.querySelector('.panel[data-panel="km"] line[stroke-dasharray="5,4"]');
      if (!half) return -1;
      const y05 = parseFloat(half.getAttribute('y1'));
      return Array.from(document.querySelectorAll('.panel[data-panel="km"] line[stroke-dasharray="2,3"]'))
        .filter(l => l.getAttribute('x1') === l.getAttribute('x2') && Math.abs(parseFloat(l.getAttribute('y1')) - y05) < 0.5).length;
    }""")

def n_top_median_lines(page):
    """Vertical dashed median lines starting at the top of the plot
    (the Classic full-height style)."""
    return page.evaluate("""() => {
      const half = document.querySelector('.panel[data-panel="km"] line[stroke-dasharray="5,4"]');
      if (!half) return -1;
      const y05 = half.getAttribute('y1');
      return Array.from(document.querySelectorAll('.panel[data-panel="km"] line[stroke-dasharray="2,3"]'))
        .filter(l => l.getAttribute('x1') === l.getAttribute('x2') && l.getAttribute('y1') !== y05).length;
    }""")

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
            p.click('#demo')
            wait_for_results(p, 'Dermatologic')
            # ---- Survminer is the default preset, CI on ----
            check('Survminer is the default preset',
                  p.evaluate("() => window.EffTool.getKmState().preset") == 'Survminer' and
                  p.query_selector('.km-preset[data-preset="Survminer"]').get_attribute('class').find('active') >= 0)
            check('Survminer: 3 CI bands shown by default', n_bands(p) == 3, 'got %d' % n_bands(p))
            # ---- top legend ----
            top = p.query_selector_all(KM + 'g[data-kind="legend-top"] text')
            # SVG <text> is not an HTMLElement: inner_text() throws, so use
            # text_content() for the legend labels.
            labels = [t.text_content() for t in top]
            check('top legend exists with all 3 arms',
                  len(top) == 3 and sorted(labels) == sorted(ARMS), str(labels))
            check('top legend has a + censor tick per arm',
                  len(p.query_selector_all(KM + 'g[data-kind="legend-top"] line')) == 9,
                  # 3 lines per arm: the swatch + the two strokes of the "+"
                  'got %d' % len(p.query_selector_all(KM + 'g[data-kind="legend-top"] line')))
            # ---- at-risk table with censored counts ----
            txt = km_svg_text(p)
            check('at-risk header names censored counts',
                  'Number at risk (number censored)' in txt)
            for arm, day in [('Placebo', 0), ('Placebo', 30), ('Xanomeline Low Dose', 30),
                             ('Xanomeline High Dose', 60), ('Xanomeline High Dose', 180)]:
                want = '%d (%d)' % (risk_at(arm, day), cens_at(arm, day))
                got = p.evaluate(
                    "() => { const el = document.querySelector('.panel[data-panel=\"km\"] "
                    "text[data-kind=\"at-risk\"][data-arm=\"%s\"][data-day=\"%d\"]');"
                    " return el ? el.textContent : null; }" % (arm, day))
                check('at-risk cell %s day %d is %s' % (arm, day, want), got == want, 'got %r' % got)
            # ---- median drop lines (Low + High have medians; Placebo does not) ----
            check('median drop lines: 2 vertical dashed lines', n_drop_lines(p) == 2,
                  'got %d' % n_drop_lines(p))
            w = p.evaluate("document.querySelector('.panel[data-panel=\"km\"] path[data-kind=\"curve\"]').getAttribute('stroke-width')")
            check('Survminer curves are 2px', w == '2', str(w))
            # ---- switching presets ----
            dom_click(p, '.km-preset[data-preset="Classic"]')
            check('Classic: no top legend',
                  p.query_selector(KM + 'g[data-kind="legend-top"]') is None)
            check('Classic: plain "At risk" label, no censored header',
                  'At risk' in km_svg_text(p) and 'Number at risk (number censored)' not in km_svg_text(p))
            check('Classic: CI band off by default', n_bands(p) == 0, 'got %d' % n_bands(p))
            check('Classic: full-height median lines (start at the top, not the 0.5 line)',
                  n_drop_lines(p) == 0 and n_top_median_lines(p) == 2,
                  'drop=%d top=%d' % (n_drop_lines(p), n_top_median_lines(p)))
            dom_click(p, '.km-preset[data-preset="Journal"]')
            check('Journal: no top legend, no CI band by default',
                  p.query_selector(KM + 'g[data-kind="legend-top"]') is None and n_bands(p) == 0)
            dom_click(p, '.km-preset[data-preset="Survminer"]')
            check('back to Survminer: top legend + 3 CI bands return',
                  p.query_selector(KM + 'g[data-kind="legend-top"]') is not None and n_bands(p) == 3)
            dom_click(p, '.km-preset[data-preset="Minimal"]')
            check('Minimal: no median lines at all', n_drop_lines(p) == 0)
            check('no console errors', len(errs) == 0, '; '.join(errs[:3]))
            b.close()
    finally:
        srv.terminate()
    n_fail = sum(1 for _, ok, _ in CHECKS if not ok)
    print('\n%d checks, %d failed' % (len(CHECKS), n_fail))
    sys.exit(1 if n_fail else 0)

if __name__ == '__main__':
    main()
