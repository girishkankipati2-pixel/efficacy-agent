"""Build the regression-test fixtures under web/tests/fixtures/ (durable —
/tmp is wiped periodically, so the suites and their fixtures live in the
repo now). Run: ~/workspace/trace-agent/.venv/bin/python make_regression_fixtures.py

  notxpt.txt   — 520 bytes of plain text (long enough that the XPT parser
                  reaches the HEADER RECORD check, not the too-short check)
  two-param/   — pilot ADTTE duplicated as a second PARAMCD (TTDE + TTDE2,
                  508 rows) + pilot ADSL, for the PARAMCD dropdown
  bad-cnsr/    — pilot ADTTE with one row CNSR=2 + pilot ADSL
  single-visit/ — synthetic ADRS, first PCHG visit per subject (20 rows);
                  the spider plot then shows single-visit points
  gap/         — synthetic ADRS minus SYN-016's visit-3 PCHG row (154 rows);
                  SYN-016's spider line splits, so 21 spider paths
"""
import os

import pandas as pd
import pyreadstat

HERE = os.path.dirname(os.path.abspath(__file__))
FIX = os.path.join(HERE, 'fixtures')
PILOT = '/home/hatch/workspace/trace-agent-benchmark/pilot'
DEMO = os.path.join(HERE, '..', 'demo')

os.makedirs(FIX, exist_ok=True)

# notxpt.txt: plain text, 520 bytes
with open(os.path.join(FIX, 'notxpt.txt'), 'w') as f:
    f.write('this is not an XPORT file\n' * 20)

# two-param: pilot ADTTE x2 as TTDE + TTDE2
adtte, _ = pyreadstat.read_xport(os.path.join(PILOT, 'adtte.xpt'))
adsl, _ = pyreadstat.read_xport(os.path.join(PILOT, 'adsl.xpt'))
two = pd.concat([adtte.assign(PARAMCD='TTDE'),
                 adtte.assign(PARAMCD='TTDE2')], ignore_index=True)
d = os.path.join(FIX, 'two-param')
os.makedirs(d, exist_ok=True)
pyreadstat.write_xport(two, os.path.join(d, 'ADTTE.xpt'))
pyreadstat.write_xport(adsl, os.path.join(d, 'ADSL.xpt'))
print('two-param: ADTTE %d rows, PARAMCDs %s' % (len(two), sorted(two['PARAMCD'].unique())))

# bad-cnsr: one pilot ADTTE row with CNSR=2
bad = adtte.copy()
bad.loc[bad.index[0], 'CNSR'] = 2
d = os.path.join(FIX, 'bad-cnsr')
os.makedirs(d, exist_ok=True)
pyreadstat.write_xport(bad, os.path.join(d, 'ADTTE.xpt'))
pyreadstat.write_xport(adsl, os.path.join(d, 'ADSL.xpt'))
print('bad-cnsr: one row CNSR=2')

# single-visit: first PCHG visit per subject from the synthetic ADRS
syn_adrs, _ = pyreadstat.read_xport(os.path.join(DEMO, 'syn_adrs.xpt'))
syn_adsl, _ = pyreadstat.read_xport(os.path.join(DEMO, 'syn_adsl.xpt'))
syn_adtte, _ = pyreadstat.read_xport(os.path.join(DEMO, 'syn_adtte.xpt'))
pch = syn_adrs[syn_adrs['PARAMCD'] == 'PCHG'].sort_values(['USUBJID', 'VISITNUM'])
first = pch.groupby('USUBJID').head(1)
d = os.path.join(FIX, 'single-visit')
os.makedirs(d, exist_ok=True)
pyreadstat.write_xport(first, os.path.join(d, 'ADRS.xpt'))
pyreadstat.write_xport(syn_adsl, os.path.join(d, 'ADSL.xpt'))
pyreadstat.write_xport(syn_adtte, os.path.join(d, 'ADTTE.xpt'))
print('single-visit: ADRS %d rows' % len(first))

# gap: synthetic ADRS minus SYN-016's third PCHG visit
gap = syn_adrs[~((syn_adrs['USUBJID'] == 'SYN-016') & (syn_adrs['PARAMCD'] == 'PCHG') &
                 (syn_adrs['VISITNUM'] == 3))]
d = os.path.join(FIX, 'gap')
os.makedirs(d, exist_ok=True)
pyreadstat.write_xport(gap, os.path.join(d, 'ADRS.xpt'))
pyreadstat.write_xport(syn_adsl, os.path.join(d, 'ADSL.xpt'))
pyreadstat.write_xport(syn_adtte, os.path.join(d, 'ADTTE.xpt'))
print('gap: ADRS %d rows (synthetic has %d)' % (len(gap), len(syn_adrs)))
