"""Build the multi-visit synthetic study for the efficacy-agent Try-it page.

Writes web/demo/syn_adsl.xpt, syn_adtte.xpt, syn_adrs.xpt, syn_adae.xpt,
syn_adtr.xpt (deterministic, random.Random(42)):

  * 20 subjects, single arm ("Treatment"), PARAMCD PFS.
  * ADTTE: 13 events, 7 censored. Event days chosen so the KM median is
    exactly 120 days: the 10th event falls on day 120 and every censored
    time is > 120, so survival after the 10th event is 10/20 = 0.5.
  * ADSL carries DSTAGE ("Stage 1".."Stage 4", five subjects each) so the
    swimmer plot can colour bars by disease stage. It also carries PADUSE
    and PRIRAD (Y/N) so the bar-chart tab can demo the stratified outcome
    mode: PRIRAD Y for 8 subjects, PADUSE Y for 8 subjects (4 of the 8
    with prior radiation, 4 of the 12 without).
  * ADRS: PCHG (percent change from baseline in sum of target lesion
    diameters) at up to 5 visits (Week 6/12/18/24/30). A subject gets the
    visits whose day is <= their ADTTE AVAL, with at least the first two
    visits, so every subject has 2-5 visits (62 PCHG rows total).
    Subjects with late events/censoring (good outcome) shrink (best
    change <= -30% -> PR); subjects with early events (poor outcome) grow
    (best change is the first visit, +5..+13% -> SD). AVALC per row:
    <= -30 -> PR, >= +20 -> PD, else SD.
  * ADRS also carries OVR (overall response) with ADY, so the swimmer plot
    can draw response markers: assessments on days 21/42/84/126/168/210/252
    while the subject is on study, plus a PD row on the event day for
    subjects who progress. Responders start PR at day 21 or 42; the three
    longest-followed subjects deepen to CR; five subjects (PR from day 21
    still responding at day 210+) are durable responders (response
    >= 183 days). Expected marker counts: 3 CR starts, 20 PR starts,
    13 response-episode ends, 7 continued-response arrows, 5 durable.
  * ADTR: tumor measurements for the same 20 subjects — SUMDIAM (sum of
    target lesion diameters, mm) at baseline (ADY 0) and at each
    post-baseline visit, plus PCHG at the same visits. The PCHG values
    are copied exactly from the ADRS PCHG rows (same -57.4 to +20.6
    range), so the waterfall and spider plots read the same numbers from
    ADTR as they did from ADRS; the demo now loads ADTR, so those plots
    are sourced from ADTR. SUMDIAM at a visit is the subject's baseline
    diameter (50..89 mm, deterministic from the subject index) scaled by
    (1 + PCHG/100). ADTR carries no response categories — the waterfall
    bar colours still come from the ADRS best overall response.
  * ADAE: a handful of adverse events so the bar-chart tab can demo AE
    incidence — Fatigue 14/20 (70%), Nausea 8/20 (40%), Rash 6/20 (30%),
    Diarrhoea 5/20 (25%), across three system organ classes (General
    disorders, Gastrointestinal disorders, Skin and subcutaneous tissue
    disorders). One row per subject-term; TRTA "Treatment".

Run: ~/workspace/trace-agent/.venv/bin/python make_synthetic.py
Then verify with the CLI: efficacy-agent --study <demo dir> --out /tmp/syn-report.html
"""
import os
import random

import pandas as pd
import pyreadstat

HERE = os.path.dirname(os.path.abspath(__file__))
rng = random.Random(42)

# ---- ADTTE: 13 events, 7 censored, KM median exactly 120 days ----
EVENT_DAYS = [30, 45, 60, 75, 85, 95, 100, 105, 112, 120, 135, 160, 200]
CENSOR_DAYS = [150, 180, 210, 240, 270, 300, 330]
N = 20
STAGES = ["Stage 1", "Stage 2", "Stage 3", "Stage 4"]

# ---- ADSL: DSTAGE + PADUSE/PRIRAD (Y/N) for the stratified bar mode ----
PRIRAD_Y = {0, 1, 5, 6, 10, 11, 15, 16}          # 8 with prior radiation
PADUSE_Y = {0, 5, 10, 15, 2, 7, 12, 17}          # 8 using pads (4/8 with, 4/12 without prior radiation)
adsl_rows, adtte_rows = [], []
for i in range(N):
    usubjid = "SYN-%03d" % (i + 1)
    if i < len(EVENT_DAYS):
        aval, cnsr = EVENT_DAYS[i], 0
    else:
        aval, cnsr = CENSOR_DAYS[i - len(EVENT_DAYS)], 1
    adsl_rows.append({
        "STUDYID": "SYN01", "USUBJID": usubjid, "TRT01P": "Treatment",
        "AGE": rng.randint(45, 75), "SEX": "M" if i % 2 == 0 else "F",
        "DSTAGE": STAGES[i % 4],
        "PADUSE": "Y" if i in PADUSE_Y else "N",
        "PRIRAD": "Y" if i in PRIRAD_Y else "N",
    })
    adtte_rows.append({
        "STUDYID": "SYN01", "USUBJID": usubjid,
        "PARAM": "Progression-Free Survival", "PARAMCD": "PFS",
        "AVAL": float(aval), "CNSR": float(cnsr), "TRTP": "Treatment",
    })

# ---- ADRS: PCHG at Week 6/12/18/24/30 (visit days 42/84/126/168/210) ----
VISITS = [(1, "Week 6", 42), (2, "Week 12", 84), (3, "Week 18", 126),
          (4, "Week 24", 168), (5, "Week 30", 210)]
adrs_rows = []
for i in range(N):
    usubjid = "SYN-%03d" % (i + 1)
    aval_tte = adtte_rows[i]["AVAL"]
    # good outcome (late event / censored) -> tumour shrinks; poor outcome -> grows
    responder = aval_tte > 120
    visits = [v for v in VISITS if v[2] <= aval_tte]
    if len(visits) < 2:
        visits = VISITS[:2]
    for k, (vnum, avisit, _day) in enumerate(visits):
        if responder:
            base = [-8, -18, -28, -38, -48][k]
            pchg = round(base - rng.uniform(0, 10), 1)
        else:
            base = [8, 15, 25, 35, 45][k]
            pchg = round(base + rng.uniform(0, 8), 1)
        if pchg <= -30:
            avalc = "PR"
        elif pchg >= 20:
            avalc = "PD"
        else:
            avalc = "SD"
        adrs_rows.append({
            "STUDYID": "SYN01", "USUBJID": usubjid,
            "PARAM": "Percent Change from Baseline in Sum of Target Lesion Diameters",
            "PARAMCD": "PCHG", "AVAL": pchg, "AVALC": avalc,
            "AVISIT": avisit, "VISITNUM": float(vnum),
        })

# ---- ADRS, OVR: overall response with ADY, for the swimmer markers ----
OVR_DAYS = [(1, "Week 3", 21), (2, "Week 6", 42), (3, "Week 12", 84),
            (4, "Week 18", 126), (5, "Week 24", 168), (6, "Week 30", 210),
            (7, "Week 36", 252)]
# (first PR day, first CR day or None) per subject index
OVR_PLAN = {
    0: (21, None), 1: (21, None), 2: (42, None), 3: (42, None),
    4: (42, None), 5: (42, None), 6: (21, None), 7: (21, None),
    8: (42, None), 9: (42, None), 10: (42, None), 11: (42, None),
    12: (42, None), 13: (42, None), 14: (42, None), 15: (21, None),
    16: (21, None), 17: (21, 84), 18: (21, 126), 19: (21, 42),
}
for i in range(N):
    usubjid = "SYN-%03d" % (i + 1)
    aval_tte = adtte_rows[i]["AVAL"]
    censored = adtte_rows[i]["CNSR"] == 1
    pr_start, cr_start = OVR_PLAN[i]
    for vnum, avisit, day in OVR_DAYS:
        # assessments while on study: before the event, up to censoring
        if day > aval_tte or (not censored and day >= aval_tte):
            continue
        if cr_start is not None and day >= cr_start:
            avalc = "CR"
        elif day >= pr_start:
            avalc = "PR"
        else:
            avalc = "SD"
        adrs_rows.append({
            "STUDYID": "SYN01", "USUBJID": usubjid,
            "PARAM": "Overall Response", "PARAMCD": "OVR",
            "AVAL": None, "AVALC": avalc,
            "AVISIT": avisit, "VISITNUM": float(vnum), "ADY": float(day),
        })
    if not censored:
        # progression observed on the event day: the response episode ends
        adrs_rows.append({
            "STUDYID": "SYN01", "USUBJID": usubjid,
            "PARAM": "Overall Response", "PARAMCD": "OVR",
            "AVAL": None, "AVALC": "PD",
            "AVISIT": "Progression", "VISITNUM": 90.0, "ADY": float(aval_tte),
        })

# ---- ADTR: SUMDIAM + PCHG at the same visits as the ADRS PCHG rows ----
# PCHG values are copied exactly from the ADRS PCHG rows, so the
# waterfall/spider numbers are identical whichever dataset supplies them.
# The baseline diameter is deterministic from the subject index (no rng
# calls here, so the ADRS values above are untouched).
baseline_by_sub = {"SYN-%03d" % (i + 1): 50.0 + (i * 13 % 40) for i in range(N)}
visit_day = {vnum: day for vnum, _avisit, day in VISITS}
adtr_rows = []
for i in range(N):
    usubjid = "SYN-%03d" % (i + 1)
    adtr_rows.append({
        "STUDYID": "SYN01", "USUBJID": usubjid,
        "PARAM": "Sum of Target Lesion Diameters (mm)", "PARAMCD": "SUMDIAM",
        "AVAL": baseline_by_sub[usubjid],
        "ADY": 0.0, "VISITNUM": 0.0, "AVISIT": "Baseline",
    })
for r in adrs_rows:
    if r["PARAMCD"] != "PCHG":
        continue
    usubjid = r["USUBJID"]
    pchg = r["AVAL"]
    day = visit_day[int(r["VISITNUM"])]
    base = baseline_by_sub[usubjid]
    adtr_rows.append({
        "STUDYID": "SYN01", "USUBJID": usubjid,
        "PARAM": "Sum of Target Lesion Diameters (mm)", "PARAMCD": "SUMDIAM",
        "AVAL": round(base * (1 + pchg / 100.0), 1),
        "ADY": float(day), "VISITNUM": r["VISITNUM"], "AVISIT": r["AVISIT"],
    })
    adtr_rows.append({
        "STUDYID": "SYN01", "USUBJID": usubjid,
        "PARAM": r["PARAM"], "PARAMCD": "PCHG", "AVAL": pchg,
        "ADY": float(day), "VISITNUM": r["VISITNUM"], "AVISIT": r["AVISIT"],
    })

for name, rows in [("syn_adsl", adsl_rows), ("syn_adtte", adtte_rows),
                   ("syn_adrs", adrs_rows), ("syn_adtr", adtr_rows)]:
    df = pd.DataFrame(rows)
    path = os.path.join(HERE, name + ".xpt")
    pyreadstat.write_xport(df, path)
    print("wrote %s: %d rows x %d cols" % (path, len(df), len(df.columns)))

# ---- ADAE: a handful of AE terms across three SOCs, for AE incidence ----
AE_PLAN = [
    ("Fatigue", "General disorders and administration site conditions",
     [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13]),
    ("Nausea", "Gastrointestinal disorders", [0, 2, 4, 6, 8, 10, 12, 14]),
    ("Rash", "Skin and subcutaneous tissue disorders", [1, 3, 5, 7, 9, 11]),
    ("Diarrhoea", "Gastrointestinal disorders", [0, 5, 10, 15, 18]),
]
adae_rows = []
seq = 0
for term, soc, subjects in AE_PLAN:
    for i in subjects:
        seq += 1
        adae_rows.append({
            "STUDYID": "SYN01", "USUBJID": "SYN-%03d" % (i + 1),
            "AESEQ": float(seq), "AEDECOD": term, "AEBODSYS": soc,
            "TRTA": "Treatment",
        })
df = pd.DataFrame(adae_rows)
path = os.path.join(HERE, "syn_adae.xpt")
pyreadstat.write_xport(df, path)
print("wrote %s: %d rows x %d cols" % (path, len(df), len(df.columns)))
for term, _soc, subjects in AE_PLAN:
    print("  %s: %d/20 = %.0f%%" % (term, len(subjects), 100.0 * len(subjects) / N))
print("PADUSE Y: %d/20, PRIRAD Y: %d/20; PADUSE Y among PRIRAD Y: %d/8, among PRIRAD N: %d/12"
      % (len(PADUSE_Y), len(PRIRAD_Y),
         len(PADUSE_Y & PRIRAD_Y), len(PADUSE_Y - PRIRAD_Y)))
