"""E2E checks for the spider restyle (Task 4): "Tumor Response by Week",
weeks on the x-axis, lines coloured by best overall response, end
symbols from the last response assessment, legend top-right. Ground
truth from pyreadstat on web/demo/syn_*.xpt. Expected end symbols:
12 non-target growth (last PD, last change < +20%), 1 target growth
(SYN-006, last change +20.6%), 7 ongoing (last CR/PR); BOR: 17 PR, 3 CR.
Run: python3 web/tests/e2e-try-spider.py (server on :8931).
"""
import re, subprocess, sys, time
from playwright.sync_api import sync_playwright

import pyreadstat  # run with ~/workspace/trace-agent/.venv/bin/python

URL = 'http://localhost:8931/try.html'
WEB = '/home/hatch/workspace/efficacy-agent/web'
DEMO = WEB + '/demo'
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

# ---- ground truth ----
adtr, _ = pyreadstat.read_xport(DEMO + '/syn_adtr.xpt')
adrs, _ = pyreadstat.read_xport(DEMO + '/syn_adrs.xpt')
pch = adtr[adtr['PARAMCD'] == 'PCHG']
SPIDER = {(str(r['USUBJID']), 'Week %d' % int(float(r['ADY']) // 7)): float(r['AVAL'])
          for _, r in pch.iterrows()}
RANK = {'CR': 0, 'PR': 1, 'SD': 2, 'PD': 3, 'NE': 4}
BOR = {}
for _, r in adrs[adrs['PARAMCD'] == 'OVR'].iterrows():
    u, c = str(r['USUBJID']), str(r['AVALC'])
    if c in RANK and (u not in BOR or RANK[c] < RANK[BOR[u]]):
        BOR[u] = c
ovr = adrs[adrs['PARAMCD'] == 'OVR'].sort_values(['USUBJID', 'ADY'])
LAST_OVR = ovr.groupby('USUBJID').tail(1).set_index('USUBJID')['AVALC'].to_dict()
LAST_PCH = pch.sort_values(['USUBJID', 'ADY']).groupby('USUBJID').tail(1).set_index('USUBJID')['AVAL'].to_dict()
EXPECT_SYM = {}
for u in BOR:
    if LAST_OVR[u] == 'PD':
        EXPECT_SYM[u] = 'target' if LAST_PCH[u] >= 20 else 'nontarget'
    elif LAST_OVR[u] in ('CR', 'PR', 'SD'):
        EXPECT_SYM[u] = 'ongoing'

SP = '.panel[data-panel="spider"] '
def spider_points(page):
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
            p.click('#demo-syn')
            wait_for_results(p, 'Progression-Free Survival')
            dom_click(p, '.tab[data-plot="spider"]')
            txt = p.inner_text(SP)
            svg_txt = p.evaluate("document.querySelector('.panel[data-panel=\"spider\"] svg').textContent")
            check('title is "Tumor Response by Week"', 'Tumor Response by Week' in txt)
            check('x-axis is labelled Week', 'Week' in txt)
            ticks = p.evaluate(
                "() => Array.from(document.querySelectorAll('.panel[data-panel=\"spider\"] text[data-kind=\"week-tick\"]'))"
                ".map(t => t.textContent)")
            check('week ticks are 0, 6, 12, 18, 24, 30',
                  sorted(int(t) for t in ticks) == [0, 6, 12, 18, 24, 30], str(ticks))
            # ---- lines coloured by best overall response ----
            lines = p.evaluate(
                "() => Array.from(document.querySelectorAll('.panel[data-panel=\"spider\"] path[data-kind=\"spider-line\"]'))"
                ".map(e => ({sub: e.getAttribute('data-sub'), cat: e.getAttribute('data-cat'), stroke: e.getAttribute('stroke')}))")
            check('20 subject lines', len(lines) == 20, 'got %d' % len(lines))
            cats = sorted(l['cat'] for l in lines)
            check('lines coloured by BOR: 17 PR, 3 CR',
                  cats.count('PR') == 17 and cats.count('CR') == 3, str(cats))
            check('PR lines are gold (#d97706), CR lines green (#059669)',
                  all(l['stroke'] == '#d97706' for l in lines if l['cat'] == 'PR') and
                  all(l['stroke'] == '#059669' for l in lines if l['cat'] == 'CR'))
            # ---- end symbols ----
            syms = p.evaluate(
                "() => Array.from(document.querySelectorAll('.panel[data-panel=\"spider\"] text[data-kind=\"end-symbol\"]'))"
                ".map(e => ({sub: e.getAttribute('data-sub'), sym: e.getAttribute('data-symbol'), mark: e.textContent}))")
            by_sub = {s['sub']: s for s in syms}
            check('20 end symbols, one per line', len(syms) == 20, 'got %d' % len(syms))
            counts = {k: sum(1 for s in syms if s['sym'] == k) for k in ('ongoing', 'target', 'nontarget')}
            check('symbol mix: 7 ongoing, 1 target, 12 non-target',
                  counts == {'ongoing': 7, 'target': 1, 'nontarget': 12}, str(counts))
            check('SYN-006 (last change +20.6%) gets the target-growth dagger',
                  by_sub.get('SYN-006', {}).get('sym') == 'target' and by_sub['SYN-006']['mark'] == '†')
            check('SYN-018 (last CR) gets the ongoing arrow',
                  by_sub.get('SYN-018', {}).get('sym') == 'ongoing' and by_sub['SYN-018']['mark'] == '→')
            check('every symbol matches the last-response rule',
                  all(by_sub[u]['sym'] == EXPECT_SYM[u] for u in EXPECT_SYM),
                  str({u: by_sub.get(u, {}).get('sym') for u in EXPECT_SYM if by_sub.get(u, {}).get('sym') != EXPECT_SYM[u]}))
            # ---- legend top-right, no bottom arm legend ----
            leg = p.query_selector(SP + 'g[data-kind="legend-top-right"]')
            check('legend sits top-right', leg is not None)
            if leg:
                # SVG <g> is not an HTMLElement: inner_text() throws, so
                # read the legend text via text_content().
                ltxt = leg.text_content()
                check('legend names CR (n=3) and PR (n=17)',
                      'CR (n=3)' in ltxt and 'PR (n=17)' in ltxt, ltxt)
                check('legend keys the end symbols',
                      'Treatment ongoing' in ltxt and 'Growth in target lesions' in ltxt
                      and 'Growth in non target lesions' in ltxt, ltxt)
            check('no bottom arm legend (no "Treatment (n=20)" in the spider SVG)',
                  'Treatment (n=20)' not in svg_txt)
            # ---- points unchanged, note explains the symbols ----
            pts, err = spider_points(p)
            check('spider still has 62 points', pts is not None and len(pts) == 62,
                  err or ('got %d' % len(pts) if pts else 'none'))
            if pts:
                check('spider values still match ADTR PCHG exactly',
                      all(k in pts and close(pts[k], v) for k, v in SPIDER.items()))
            check('panel note explains BOR colours + end symbols',
                  'best overall response' in txt and 'Treatment ongoing' in txt)
            # ---- no ADRS: lines fall back to arm colours, no symbols ----
            p.goto(URL)
            load_files(p, DEMO + '/syn_adsl.xpt', DEMO + '/syn_adtte.xpt', adtr=DEMO + '/syn_adtr.xpt')
            dom_click(p, '.tab[data-plot="spider"]')
            lines2 = p.evaluate(
                "() => Array.from(document.querySelectorAll('.panel[data-panel=\"spider\"] path[data-kind=\"spider-line\"]'))"
                ".map(e => e.getAttribute('data-cat'))")
            check('no ADRS: lines coloured by arm (Treatment)',
                  len(lines2) == 20 and all(c == 'Treatment' for c in lines2), str(sorted(set(lines2))))
            check('no ADRS: no end symbols',
                  len(p.query_selector_all(SP + 'text[data-kind="end-symbol"]')) == 0)
            leg2 = p.query_selector(SP + 'g[data-kind="legend-top-right"]')
            check('no ADRS: legend shows the arm',
                  leg2 is not None and 'Treatment (n=20)' in leg2.text_content())
            check('no console errors', len(errs) == 0, '; '.join(errs[:3]))
            b.close()
    finally:
        srv.terminate()
    n_fail = sum(1 for _, ok, _ in CHECKS if not ok)
    print('\n%d checks, %d failed' % (len(CHECKS), n_fail))
    sys.exit(1 if n_fail else 0)

if __name__ == '__main__':
    main()
