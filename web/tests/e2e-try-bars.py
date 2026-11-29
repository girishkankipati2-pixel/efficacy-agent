"""E2E checks for the Bar charts tab (response summary / AE incidence /
stratified outcome). Ground truth from pyreadstat on web/demo/syn_*.xpt:
BOR: CR 3/20=15%, PR 17/20=85%, SD/PD/NE 0%; AE: Fatigue 14/20=70%,
Nausea 8/20=40%, Rash 6/20=30%, Diarrhoea 5/20=25% (3 SOC panels);
PADUSE=Y by PRIRAD: Y 50% (4/8), N 33.33% (4/12); PRIRAD=Y by DSTAGE:
Stage 1 40% (2/5). Pilot: SAFFL=Y and ITTFL=Y for all 254 subjects.
Run: python3 web/tests/e2e-try-bars.py (server on :8931).
"""
import subprocess, sys, time
from playwright.sync_api import sync_playwright

URL = 'http://localhost:8931/try.html'
CHECKS = []

def check(name, ok, detail=''):
    CHECKS.append((name, bool(ok), detail))
    print(('PASS' if ok else 'FAIL'), '-', name, detail)

def bar_rect(page, series, cat):
    sel = '.panel[data-panel="bars"] rect[data-series="%s"][data-cat="%s"]' % (series, cat)
    return page.query_selector(sel)

def bar_val(page, series, cat):
    el = bar_rect(page, series, cat)
    if not el:
        return None
    return (float(el.get_attribute('data-pct')), int(el.get_attribute('data-num')),
            int(el.get_attribute('data-den')))

def set_select(page, sel_id, value):
    """Set a <select> and fire the delegated change handler. Native
    select_option flakes on this long page (the results section's smooth
    scrollIntoView fights Playwright's scroll-into-view); the change
    handler is what the app actually listens to."""
    page.evaluate(
        "() => { const s = document.querySelector('%s'); s.value = '%s';"
        " s.dispatchEvent(new Event('change', {bubbles: true})); }" % (sel_id, value))
    page.wait_for_timeout(200)

def wait_for_results(page, label):
    page.wait_for_function(
        "document.querySelector('#results h2') && document.querySelector('#results h2').textContent.indexOf('%s') >= 0" % label,
        timeout=30000)

def dom_click(page, sel):
    # DOM click: a mouse click flakes when the results section is still smooth-scrolling
    page.evaluate("document.querySelector('%s').click()" % sel)
    page.wait_for_timeout(200)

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
            # ---- synthetic demo ----
            p.click('#demo-syn')
            wait_for_results(p, 'Progression-Free Survival')
            check('notes mention ADAE loaded (33 rows)',
                  'ADAE.xpt loaded (33 rows)' in p.inner_text('#results'))
            dom_click(p, '.tab[data-plot="bars"]')
            p.locator('#bar-mode').wait_for(state='visible', timeout=10000)
            check('bars panel active', p.locator('.panel[data-panel="bars"]').evaluate(
                "el => el.classList.contains('active')"))
            # response summary (default mode)
            check('response CR 15% (3/20)', bar_val(p, 'Treatment', 'CR') == (15.0, 3, 20), str(bar_val(p, 'Treatment', 'CR')))
            check('response PR 85% (17/20)', bar_val(p, 'Treatment', 'PR') == (85.0, 17, 20), str(bar_val(p, 'Treatment', 'PR')))
            check('response SD 0% (0/20)', bar_val(p, 'Treatment', 'SD') == (0.0, 0, 20), str(bar_val(p, 'Treatment', 'SD')))
            check('response PD 0% (0/20)', bar_val(p, 'Treatment', 'PD') == (0.0, 0, 20))
            check('response NE 0% (0/20)', bar_val(p, 'Treatment', 'NE') == (0.0, 0, 20))
            txt = p.inner_text('.panel[data-panel="bars"]')
            check('response title names OVR', 'Best overall response by arm (OVR)' in txt)
            check('response note says evaluable denominator', 'evaluable' in txt and 'n=20' in txt)
            # AE incidence
            set_select(p, '#bar-mode', 'ae')
            panels = p.query_selector_all('.panel[data-panel="bars"] .panels .fig')
            check('AE mode: 3 SOC panels', len(panels) == 3, 'got %d' % len(panels))
            check('AE Fatigue 70% (14/20)', bar_val(p, 'Treatment', 'Fatigue') == (70.0, 14, 20), str(bar_val(p, 'Treatment', 'Fatigue')))
            check('AE Nausea 40% (8/20)', bar_val(p, 'Treatment', 'Nausea') == (40.0, 8, 20), str(bar_val(p, 'Treatment', 'Nausea')))
            check('AE Rash 30% (6/20)', bar_val(p, 'Treatment', 'Rash') == (30.0, 6, 20), str(bar_val(p, 'Treatment', 'Rash')))
            check('AE Diarrhoea 25% (5/20)', bar_val(p, 'Treatment', 'Diarrhoea') == (25.0, 5, 20), str(bar_val(p, 'Treatment', 'Diarrhoea')))
            txt = p.inner_text('.panel[data-panel="bars"]')
            check('AE note says top 10', 'Top 10' in txt)
            check('AE panel titles include SOCs',
                  'Gastrointestinal disorders' in txt and 'General disorders and administration site conditions' in txt
                  and 'Skin and subcutaneous tissue disorders' in txt)
            # stratified outcome (defaults PADUSE by PRIRAD)
            set_select(p, '#bar-mode', 'stratified')
            check('stratified defaults: outcome PADUSE', p.input_value('#bar-outcome') == 'PADUSE', p.input_value('#bar-outcome'))
            check('stratified defaults: stratify PRIRAD', p.input_value('#bar-strat') == 'PRIRAD', p.input_value('#bar-strat'))
            check('stratified PRIRAD Y 50% (4/8)', bar_val(p, 'Treatment', 'Y') == (50.0, 4, 8), str(bar_val(p, 'Treatment', 'Y')))
            check('stratified PRIRAD N 33.33% (4/12)', bar_val(p, 'Treatment', 'N') == (33.33, 4, 12), str(bar_val(p, 'Treatment', 'N')))
            txt = p.inner_text('.panel[data-panel="bars"]')
            check('stratified title PADUSE = Y by PRIRAD', 'Outcome: PADUSE = Y, by PRIRAD' in txt)
            # change the dropdowns: PRIRAD by DSTAGE
            set_select(p, '#bar-outcome', 'PRIRAD')
            set_select(p, '#bar-strat', 'DSTAGE')
            check('stratified swapped: Stage 1 40% (2/5)', bar_val(p, 'Treatment', 'Stage 1') == (40.0, 2, 5), str(bar_val(p, 'Treatment', 'Stage 1')))
            txt = p.inner_text('.panel[data-panel="bars"]')
            check('stratified title updates to PRIRAD = Y by DSTAGE', 'Outcome: PRIRAD = Y, by DSTAGE' in txt)
            # theme applies to the bar series
            p.evaluate("window.EffTool.setTheme('Ocean')")
            p.wait_for_timeout(200)
            ocean0 = p.evaluate("window.EffTool.THEMES['Ocean'].arms[0]")
            fill = p.evaluate("document.querySelector('.panel[data-panel=\"bars\"] rect[data-series=\"Treatment\"]').getAttribute('fill')")
            check('Ocean theme recolours bars', fill == ocean0, '%s vs %s' % (fill, ocean0))
            # narration / verification untouched by bar mode switches
            txt = p.inner_text('#results')
            check('verification still ALL CHECKS PASSED', 'ALL CHECKS PASSED' in txt)
            check('verification still 14/14', '14/14' in txt)
            # ---- pilot demo: graceful degradation ----
            p.click('#demo')
            wait_for_results(p, 'Time to First Dermatologic Event')
            dom_click(p, '.tab[data-plot="bars"]')
            p.locator('#bar-mode').wait_for(state='visible', timeout=10000)
            txt = p.inner_text('.panel[data-panel="bars"]')
            check('pilot response mode: needs-ADRS note', 'needs ADRS data' in txt)
            set_select(p, '#bar-mode', 'ae')
            txt = p.inner_text('.panel[data-panel="bars"]')
            check('pilot AE mode: needs-ADAE note', 'needs an ADAE.xpt file' in txt)
            set_select(p, '#bar-mode', 'stratified')
            txt = p.inner_text('.panel[data-panel="bars"]')
            check('pilot stratified defaults: outcome SAFFL', p.input_value('#bar-outcome') == 'SAFFL', p.input_value('#bar-outcome'))
            check('pilot stratified defaults: stratify ITTFL', p.input_value('#bar-strat') == 'ITTFL', p.input_value('#bar-strat'))
            check('pilot stratified title SAFFL = Y by ITTFL', 'Outcome: SAFFL = Y, by ITTFL' in txt)
            check('pilot stratified Placebo x Y 100% (86/86)', bar_val(p, 'Placebo', 'Y') == (100.0, 86, 86), str(bar_val(p, 'Placebo', 'Y')))
            check('pilot stratified High Dose x Y 100% (84/84)', bar_val(p, 'Xanomeline High Dose', 'Y') == (100.0, 84, 84), str(bar_val(p, 'Xanomeline High Dose', 'Y')))
            check('verification still ALL CHECKS PASSED (pilot)', 'ALL CHECKS PASSED' in p.inner_text('#results'))
            check('verification still 28/28 (pilot)', '28/28' in p.inner_text('#results'))
            check('no console/page errors', not errs, '; '.join(errs[:3]))
            b.close()
    finally:
        srv.terminate()
    failed = [c for c in CHECKS if not c[1]]
    print('\n%d checks, %d failed' % (len(CHECKS), len(failed)))
    sys.exit(1 if failed else 0)

if __name__ == '__main__':
    main()
