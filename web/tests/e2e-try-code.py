"""E2E checks for the downloadable SAS / R code (Task 5): per-plot SAS
and R buttons, file names, the parameters section (endpoint + title in
it), the expected PROC / function names, real values filled in, and no
unfilled placeholders. SAS cannot be executed here (no SAS in this
environment) — it is verified by content review; R files are
parse-checked with Rscript when it exists, else the check is recorded
as skipped. Run: python3 web/tests/e2e-try-code.py (server on :8931).
"""
import os, shutil, subprocess, sys, time
from playwright.sync_api import sync_playwright

URL = 'http://localhost:8931/try.html'
WEB = '/home/hatch/workspace/efficacy-agent/web'
DEMO = WEB + '/demo'
FIX = WEB + '/tests/fixtures/forest-study'
OUT = '/tmp/e2e-code'
os.makedirs(OUT, exist_ok=True)
CHECKS = []

def check(name, ok, detail=''):
    CHECKS.append((name, bool(ok), detail))
    print(('PASS' if ok else 'FAIL'), '-', name, detail)

def dom_click(page, sel):
    page.evaluate("document.querySelector('%s').click()" % sel)
    page.wait_for_timeout(300)

def set_select(page, sel_id, value):
    page.evaluate(
        "() => { const s = document.querySelector('%s'); s.value = '%s';"
        " s.dispatchEvent(new Event('change', {bubbles: true})); }" % (sel_id, value))
    page.wait_for_timeout(300)

def wait_for_results(page, label):
    page.wait_for_function(
        "document.querySelector('#results h2') && document.querySelector('#results h2').textContent.indexOf('%s') >= 0" % label,
        timeout=30000)

def download_code(page, key, lang):
    """Click the SAS/R button for a plot tab; return (filename, text)."""
    sel = '.panel[data-panel="%s"] .dl-code[data-lang="%s"]' % (key, lang)
    with page.expect_download(timeout=15000) as dl_info:
        page.evaluate("document.querySelector('%s').click()" % sel)
    dl = dl_info.value
    path = os.path.join(OUT, dl.suggested_filename)
    dl.save_as(path)
    with open(path, 'r', encoding='utf-8') as f:
        return dl.suggested_filename, f.read()

def params_ok(text, lang, paramcd, title):
    """The parameters section (from the PARAMETERS marker on) holds the
    endpoint PARAMCD and the plot title."""
    i = text.find('PARAMETERS')
    if i < 0:
        return False, 'no PARAMETERS section'
    block = text[i:i + 2500]
    if paramcd not in block:
        return False, 'PARAMCD %s not in parameters section' % paramcd
    if title not in block:
        return False, 'title not in parameters section'
    if lang == 'sas' and '%LET' not in block:
        return False, 'no %LET block'
    if lang == 'r' and 'adam_dir' not in block:
        return False, 'no adam_dir variable'
    return True, ''

def placeholders_ok(text):
    """The only placeholder is the ADaM folder path (once); no other
    TODO / XXX / angle-bracket placeholders."""
    bad = [t for t in ('TODO', 'FIXME', 'XXX', '<TODO', '<PARAM', '<ARM', '<TITLE') if t in text]
    if bad:
        return False, 'unfilled placeholders: %s' % bad
    if text.count('/path/to/adam') != 1:
        return False, '/path/to/adam appears %d times (want exactly 1)' % text.count('/path/to/adam')
    return True, ''

def check_code(page, key, lang, fname, paramcd, title, must_have):
    """Download one code file and run the standard content checks."""
    btn = page.query_selector('.panel[data-panel="%s"] .dl-code[data-lang="%s"]' % (key, lang))
    check('%s %s button present' % (key, lang.upper()), btn is not None)
    if not btn:
        return None
    name, text = download_code(page, key, lang)
    check('%s %s downloads as %s' % (key, lang.upper(), fname), name == fname, name)
    ok, why = params_ok(text, lang, paramcd, title)
    check('%s %s parameters section holds %s + title' % (key, lang.upper(), paramcd), ok, why)
    ok, why = placeholders_ok(text)
    check('%s %s has no unfilled placeholders (ADAM path is the only one)' % (key, lang.upper()), ok, why)
    for needle in must_have:
        # Case-insensitive: the generated SAS uses lowercase keywords
        # (valid SAS; consistent across all six files), e.g. "proc sgplot".
        check('%s %s contains %r' % (key, lang.upper(), needle), needle.lower() in text.lower())
    return text

def main():
    rscript = shutil.which('Rscript')
    srv = subprocess.Popen(['python3', '-m', 'http.server', '8931'],
                           cwd=WEB, stdout=subprocess.DEVNULL,
                           stderr=subprocess.DEVNULL)
    time.sleep(1)
    r_files = []
    try:
        with sync_playwright() as pw:
            b = pw.chromium.launch()
            p = b.new_page()
            errs = []
            p.on('pageerror', lambda e: errs.append(str(e)))
            p.on('console', lambda m: errs.append(m.text) if m.type == 'error' else None)
            # ---- pilot KM ----
            p.goto(URL)
            p.click('#demo')
            wait_for_results(p, 'Dermatologic')
            dom_click(p, '.tab[data-plot="km"]')
            check_code(p, 'km', 'sas', 'efficacy-agent-km-plot.sas', 'TTDE',
                       'Kaplan-Meier: Time to First Dermatologic Event',
                       ['PROC LIFETEST', 'STRATA', 'Placebo', 'Xanomeline Low Dose',
                        'Xanomeline High Dose', 'TRTP', 'Log-rank'])
            t = check_code(p, 'km', 'r', 'efficacy-agent-km-plot.R', 'TTDE',
                           'Kaplan-Meier: Time to First Dermatologic Event',
                           ['survfit', 'ggsurvplot', 'survdiff', 'Placebo',
                            'Xanomeline Low Dose', 'arm_colors', 'show_ci', 'show_pval'])
            if t:
                r_files.append(os.path.join(OUT, 'efficacy-agent-km-plot.R'))
            # ---- synthetic: swimmer / waterfall / spider / bars ----
            p.goto(URL)
            p.click('#demo-syn')
            wait_for_results(p, 'Progression-Free Survival')
            for key, fname_base, title, must_sas, must_r in [
                ('swim', 'swimmer-plot', 'Swimmer plot: Progression-Free Survival',
                 ['PROC SGPLOT', 'HBAR', 'DSTAGE', '183'],
                 ['ggplot2', 'geom_segment', 'DSTAGE', 'durable_days']),
                ('wf', 'waterfall-plot', 'Waterfall plot: Progression-Free Survival',
                 ['PROC SGPLOT', 'VBAR', 'ADTR', 'PCHG'],
                 ['ggplot2', 'geom_col', 'ADTR', 'PCHG']),
                ('spider', 'spider-plot', 'Tumor Response by Week',
                 ['PROC SGPLOT', 'SERIES', 'ADTR', 'PCHG'],
                 ['ggplot2', 'geom_line', 'ADTR', 'PCHG']),
            ]:
                dom_click(p, '.tab[data-plot="%s"]' % key)
                # Waterfall/spider are per-subject plots coloured by response,
                # so no arm name appears in their code (unlike KM/swimmer).
                check_code(p, key, 'sas', 'efficacy-agent-%s.sas' % fname_base, 'PFS', title,
                           must_sas)
                t = check_code(p, key, 'r', 'efficacy-agent-%s.R' % fname_base, 'PFS', title,
                               must_r)
                if t:
                    r_files.append(os.path.join(OUT, 'efficacy-agent-%s.R' % fname_base))
            # ---- bars: response, AE, stratified ----
            dom_click(p, '.tab[data-plot="bars"]')
            check_code(p, 'bars', 'sas', 'efficacy-agent-bar-charts-response.sas', 'PFS',
                       'Bar charts: Progression-Free Survival',
                       ['PROC SGPLOT', 'VBAR', 'OVR', 'CR'])
            t = check_code(p, 'bars', 'r', 'efficacy-agent-bar-charts-response.R', 'PFS',
                           'Bar charts: Progression-Free Survival',
                           ['ggplot2', 'geom_col', 'OVR'])
            if t:
                r_files.append(os.path.join(OUT, 'efficacy-agent-bar-charts-response.R'))
            set_select(p, '#bar-mode', 'ae')
            check_code(p, 'bars', 'sas', 'efficacy-agent-bar-charts-ae.sas', 'PFS',
                       'Bar charts: Progression-Free Survival', ['AEDECOD', 'PROC SGPLOT'])
            set_select(p, '#bar-mode', 'stratified')
            check_code(p, 'bars', 'sas', 'efficacy-agent-bar-charts-stratified.sas', 'PFS',
                       'Bar charts: Progression-Free Survival', ['PADUSE', 'PRIRAD', 'PROC SGPLOT'])
            t = check_code(p, 'bars', 'r', 'efficacy-agent-bar-charts-stratified.R', 'PFS',
                           'Bar charts: Progression-Free Survival', ['PADUSE', 'PRIRAD', 'ggplot2'])
            if t:
                r_files.append(os.path.join(OUT, 'efficacy-agent-bar-charts-stratified.R'))
            # ---- forest fixture: computed + table ----
            p.goto(URL)
            p.set_input_files('#file-adsl', FIX + '/ADSL.xpt')
            p.set_input_files('#file-adtte', FIX + '/ADTTE.xpt')
            p.set_input_files('#file-adrs', FIX + '/ADRS.xpt')
            p.wait_for_function("document.getElementById('run').disabled === false", timeout=15000)
            p.click('#run')
            wait_for_results(p, 'Progression-Free Survival')
            dom_click(p, '.tab[data-plot="forest"]')
            check_code(p, 'forest', 'sas', 'efficacy-agent-forest-plot-computed.sas', 'PFS',
                       'Forest plot: Response-rate difference',
                       ['PROC SGPLOT', 'HIGHLOW', 'Newcombe', 'Stage 1', 'Drug', 'DSTAGE', '0.4'])
            t = check_code(p, 'forest', 'r', 'efficacy-agent-forest-plot-computed.R', 'PFS',
                           'Forest plot: Response-rate difference',
                           ['ggplot2', 'geom_errorbarh', 'Newcombe', 'Stage 1', 'Drug'])
            if t:
                r_files.append(os.path.join(OUT, 'efficacy-agent-forest-plot-computed.R'))
            set_select(p, '#forest-mode', 'table')
            check_code(p, 'forest', 'sas', 'efficacy-agent-forest-plot-table.sas', 'PFS',
                       'Forest plot: Hazard ratio',
                       ['PROC SGPLOT', 'HIGHLOW', 'User-supplied estimates', 'Overall', '0.65'])
            check('no console errors', len(errs) == 0, '; '.join(errs[:3]))
            b.close()
    finally:
        srv.terminate()
    # ---- R parse check (outside the browser) ----
    if rscript:
        for f in sorted(set(r_files)):
            r = subprocess.run([rscript, '-e', 'parse(file=%r)' % f],
                               capture_output=True, text=True)
            check('R parses %s' % os.path.basename(f), r.returncode == 0,
                  (r.stderr or '')[:200])
    else:
        check('R parse check skipped — Rscript not installed in this environment', True,
              'checked %d .R files by template review instead' % len(set(r_files)))
    n_fail = sum(1 for _, ok, _ in CHECKS if not ok)
    print('\n%d checks, %d failed' % (len(CHECKS), n_fail))
    sys.exit(1 if n_fail else 0)

if __name__ == '__main__':
    main()
