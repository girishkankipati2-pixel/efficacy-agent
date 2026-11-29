"""Build web/tests/fixtures/forest-study/ — a two-arm study with ADRS response data,
for testing the forest plot's computed mode (the pilot has no ADRS and
the synthetic demo has one arm, so neither covers it).

80 subjects: 40 Drug, 40 Placebo. Per arm, 20 per DSTAGE level and 20
per SEX, in 10-subject Stage x Sex cells. Responders per cell:
  Drug:    S1F 8, S1M 6, S2F 4, S2M 4  (22/40)
  Placebo: S1F 2, S1M 4, S2F 3, S2M 3  (12/40)
So the margins are: Stage 1 Drug 14/20 vs Placebo 6/20 (diff 0.40);
Stage 2 Drug 8/20 vs Placebo 6/20 (diff 0.10); F Drug 12/20 vs Placebo
5/20 (diff 0.35); M Drug 10/20 vs Placebo 7/20 (diff 0.15).
Responders get CR (first half of responders in each cell) or PR;
non-responders SD, except 2 per arm PD. ADTTE is valid PFS data
(events/censored) so the run's verification passes.
"""
import os
import pandas as pd
import pyreadstat

import os
HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, 'fixtures', 'forest-study')
os.makedirs(OUT, exist_ok=True)

RESP = {  # responders per (arm, stage, sex) cell of 10
    ('Drug', 'Stage 1', 'F'): 8, ('Drug', 'Stage 1', 'M'): 6,
    ('Drug', 'Stage 2', 'F'): 4, ('Drug', 'Stage 2', 'M'): 4,
    ('Placebo', 'Stage 1', 'F'): 2, ('Placebo', 'Stage 1', 'M'): 4,
    ('Placebo', 'Stage 2', 'F'): 3, ('Placebo', 'Stage 2', 'M'): 3,
}
adsl_rows, adtte_rows, adrs_rows = [], [], []
idx = 0
for arm in ['Drug', 'Placebo']:
    for stage in ['Stage 1', 'Stage 2']:
        for sex in ['F', 'M']:
            for k in range(10):
                idx += 1
                usubjid = 'FOR-%03d' % idx
                n_resp = RESP[(arm, stage, sex)]
                if k < n_resp:
                    bor = 'CR' if k < n_resp // 2 else 'PR'
                else:
                    bor = 'PD' if k >= 9 and idx % 2 == 0 else 'SD'
                adsl_rows.append({
                    'STUDYID': 'FOR01', 'USUBJID': usubjid, 'TRT01P': arm,
                    'AGE': 50 + (idx % 25), 'SEX': sex, 'DSTAGE': stage,
                })
                adtte_rows.append({
                    'STUDYID': 'FOR01', 'USUBJID': usubjid,
                    'PARAM': 'Progression-Free Survival', 'PARAMCD': 'PFS',
                    'AVAL': float(60 + (idx * 7) % 240),
                    'CNSR': float(1 if idx % 5 == 0 else 0), 'TRTP': arm,
                })
                adrs_rows.append({
                    'STUDYID': 'FOR01', 'USUBJID': usubjid,
                    'PARAM': 'Overall Response', 'PARAMCD': 'OVR',
                    'AVAL': None, 'AVALC': bor,
                    'AVISIT': 'Week 12', 'VISITNUM': 3.0, 'ADY': 84.0,
                })

for name, rows in [('ADSL', adsl_rows), ('ADTTE', adtte_rows), ('ADRS', adrs_rows)]:
    df = pd.DataFrame(rows)
    pyreadstat.write_xport(df, os.path.join(OUT, name + '.xpt'))
    print('wrote %s: %d rows' % (name, len(df)))

# margins check
adsl = pd.DataFrame(adsl_rows)
adrs = pd.DataFrame(adrs_rows)
bor = adrs.set_index('USUBJID')['AVALC'].to_dict()
adsl['RESP'] = adsl['USUBJID'].map(lambda u: bor[u] in ('CR', 'PR'))
for col in ['DSTAGE', 'SEX']:
    for lvl, g in adsl.groupby(col):
        for arm, gg in g.groupby('TRT01P'):
            print('%s=%s %s: %d/%d = %.0f%%' % (col, lvl, arm, gg['RESP'].sum(), len(gg), 100 * gg['RESP'].mean()))
