# efficacy-agent — efficacy graphics straight from ADaM

[![MIT License](https://img.shields.io/badge/license-MIT-green.svg)](LICENSE)
[![Python 3.9+](https://img.shields.io/badge/python-3.9%2B-blue.svg)](https://www.python.org/)

**Free, open-source tool that turns ADaM time-to-event data into the
efficacy graphics a reviewer actually reads — and reads them back.**

Given a study folder with `ADSL.xpt` and `ADTTE.xpt`, `efficacy-agent`
renders a **Kaplan-Meier curve by treatment arm** and a **swimmer plot**
(one bar per subject), writes a **deterministic narration** of what the
graphics show, and **verifies every number** in that narration by
recomputing it from the datasets with independent code. If `ADTR.xpt`
is present it also renders a **waterfall plot** of percent change from
the tumour measurements there; when there is no ADTR, the percent
change is read from `ADRS.xpt` instead.
The output is one self-contained HTML report — no upload, no server,
your data never leaves your machine.

Companion paper: ["Let the Machine Read the Curve: AI-Generated Efficacy
Graphics in Oncology"](https://github.com/girishkankipati2-pixel/efficacy-agent)
(PharmaSUG 2027, Generative AI in Statistical Programming). Part of the
open-source `cdisc-*` suite, alongside
[Trace Agent](https://github.com/girishkankipati2-pixel/trace-agent)
(SDTM-to-ADaM traceability) and
[p21-triage](https://github.com/girishkankipati2-pixel/p21-triage)
(Pinnacle 21 findings triage).

## Install

```bash
pip install cdisc-efficacy-agent
```

Or from source:

```bash
git clone https://github.com/girishkankipati2-pixel/efficacy-agent.git
cd efficacy-agent
pip install -e .
```

## Run

```bash
efficacy-agent --study <study-folder> --out report.html
```

The study folder must contain `ADSL.xpt` and `ADTTE.xpt` at the root or
in an `adam/` subfolder. `ADTR.xpt` is optional and is the preferred
source for the waterfall plot: when present and it carries a
percent-change parameter (PARAMCD containing `PCHG`, or a PARAM
containing "percent change"), the waterfall is drawn from ADTR; when
ADTR is absent or has no percent-change parameter, the percent change
is read from `ADRS.xpt` instead. When neither carries one, the
waterfall is skipped and the report says so — including which dataset
the percent change came from when it is drawn. A console
summary is printed and the self-contained HTML report (figures embedded
as base64 PNGs) is written to `--out`.

```bash
efficacy-agent --study my-study --out report.html --figures-dir figures/
```

`--param <PARAMCD>` selects the endpoint when ADTTE carries more than
one. `--figures-dir` also writes the PNG figures separately.

## Demo

Run it on the CDISC SDTM/ADaM Pilot Project data (CDISCPILOT01,
time to first dermatologic event, 254 subjects in three arms):

```bash
efficacy-agent --study <pilot-folder> --out demo_report.html
```

Expected result: 152 events, 102 censored; Kaplan-Meier medians 33 and
36 days on the two active arms against a median not reached on placebo;
16 subjects censored in the first 14 days flagged for follow-up; all
verification checks pass. See `demo_report.html` in this repo for the
reference output.

## What the read-out says — and what it never says

The narration always states the **endpoint direction first**, because
the direction decides how to read the curves:

| PARAMCD | Direction |
|---|---|
| PFS, OS, TTP, EFS, DFS, RFS, DOR | Longer time to event is the benefit |
| Any other time-to-event endpoint | Shorter time means the event happened sooner |

The rule keys on `PARAMCD` and is a heuristic. Confirm the direction
for novel endpoints before relying on the read-out; the report prints
the `PARAM` label verbatim and names the rule it applied.

The narration **describes; it does not test.** No p-value, hazard ratio,
or confidence interval is ever computed. It reports counts, medians,
at-risk numbers, censoring patterns, and the early-censoring flag —
each recomputed by independent code and listed in the report's
verification table. If any check fails, the tool exits non-zero and
says so in the report.

## Inputs

| Dataset | Required | Used for |
|---|---|---|
| `ADTTE` | Yes | `USUBJID`, `PARAM`, `PARAMCD`, `AVAL`, `CNSR`; `TRTP` preferred for arm |
| `ADSL` | Yes | `USUBJID`; `TRT01P` as the arm fallback when ADTTE has no `TRTP` |
| `ADTR` | No | Waterfall plot — the preferred percent-change source (`PARAMCD` containing `PCHG`, or `PARAM` containing "percent change"); `ADY` and/or `VISITNUM`/`AVISIT` for the spider timepoints in the web app |
| `ADRS` | No | Response categories (`AVALC` CR/PR/SD/PD/NE) for the waterfall colours, swimmer markers and response summary; the fallback percent-change source when ADTR has none |

`CNSR` must be 0 (event) or 1 (censored). A single-arm study works
(the arm comparison language is dropped). An arm with no events reports
its median as not reached. Empty or missing `ADTTE` fails with a clear
message.

## Limitations (v0.1.1)

- The narration is deterministic and template-based: it reports what the
  data shows, it does not interpret clinical meaning, and it never tests.
- The endpoint-direction rule is a `PARAMCD` heuristic (see the table
  above); novel endpoints need a human to confirm the direction.
- The waterfall plot is experimental: ADaM layouts vary widely, so the
  tool picks a percent-change parameter by preference order (PARAMCD
  `PCHG` / `PCTCHG` / `CHG`, then a PARAMCD containing `PCHG`, then a
  parameter whose name contains "percent change", then — ADRS only — any
  numeric parameter) and skips the plot with a note when none fits. The
  ADTR pick is strict: an ADTR carrying only measurements (e.g.
  `SUMDIAM`) is never plotted as percent change; the tool falls back to
  ADRS instead.
- Only values needed by the method are read (`AVAL`, `CNSR`, treatment
  arm); no other subject-level values are inspected.
- Response categories on the waterfall use `AVALC` when present
  (CR/PR/SD/PD/NE); without it, the subject's best overall response
  from ADRS is used; without that, bars are a single colour.
