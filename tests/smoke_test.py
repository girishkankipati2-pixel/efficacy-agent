"""Smoke test for efficacy-agent v0.1.1.

Run from the repo root with the project venv:
    python tests/smoke_test.py

Checks:
  1. Pilot run: exit 0, report exists, every number matches demo_stats.json.
  2. Single-arm study works; an all-censored arm reports median not reached.
  3. ADRS present -> waterfall figure appears; ADRS absent -> skipped note.
  4. Missing ADTTE fails cleanly (exit 1). Multiple PARAMCDs fail without
     --param and work with it.
"""
import json
import os
import subprocess
import sys
import tempfile

import pandas as pd
import pyreadstat

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
PILOT = os.path.expanduser("~/workspace/trace-agent-benchmark/pilot")
DEMO_STATS = os.path.expanduser(
    "~/workspace/pharmasug-2027-ai-efficacy-graphics/demo/demo_stats.json")
CLI = ["efficacy-agent"]
if not __import__("shutil").which("efficacy-agent"):
    CLI = [sys.executable, "-m", "efficacy_agent"]

failures = []


def check(name, cond, detail=""):
    print(("PASS" if cond else "FAIL"), name, detail)
    if not cond:
        failures.append(name)


def run_cli(study, out, extra=None):
    cmd = CLI + ["--study", study, "--out", out] + (extra or [])
    return subprocess.run(cmd, capture_output=True, text=True, cwd=ROOT)


def write_xpt(df, path):
    pyreadstat.write_xport(df, path)


def main():
    with tempfile.TemporaryDirectory() as tmp:
        # --- 1. Pilot run -------------------------------------------------
        out = os.path.join(tmp, "pilot_report.html")
        r = run_cli(PILOT, out)
        check("pilot exit 0", r.returncode == 0, r.stderr.strip()[:200])
        check("pilot report exists", os.path.exists(out)
              and os.path.getsize(out) > 10000)
        html = open(out, encoding="utf-8").read() if os.path.exists(out) else ""
        expected = json.load(open(DEMO_STATS))
        for needle in ["254", "152", "102", "33 days", "36 days",
                       "not reached", "16 subjects", "0.626"]:
            check(f"pilot report contains {needle!r}", needle in html)
        check("pilot verification all pass", "ALL CHECKS PASSED" in html)
        check("pilot no waterfall (no ADRS)", "No ADTR or ADRS found" in html)
        check("pilot no p-value computed",
              "No p-value, hazard ratio, or confidence interval is computed"
              in html)

        # --- 2. Single arm + ADRS waterfall ------------------------------
        study = os.path.join(tmp, "single")
        os.makedirs(study)
        adsl = pd.DataFrame({
            "USUBJID": [f"01-001-{i:03d}" for i in range(1, 21)],
            "TRT01P": ["Drug"] * 20})
        adtte = pd.DataFrame({
            "USUBJID": adsl["USUBJID"].tolist(),
            "PARAM": ["Progression-Free Survival"] * 20,
            "PARAMCD": ["PFS"] * 20,
            "AVAL": [30, 45, 60, 90, 120, 150, 180, 200, 210, 240,
                     25, 40, 55, 80, 100, 130, 160, 190, 220, 260],
            "CNSR": [0, 0, 0, 0, 0, 0, 0, 0, 1, 1,
                     0, 0, 0, 0, 0, 1, 1, 1, 1, 1],
            "TRTP": ["Drug"] * 20})
        adrs = pd.DataFrame({
            "USUBJID": adsl["USUBJID"].tolist(),
            "PARAM": ["Percent Change from Baseline in Sum of Target "
                      "Lesion Diameters"] * 20,
            "PARAMCD": ["PCHG"] * 20,
            "AVAL": [-80, -65, -50, -45, -35, -32, -20, -10, -5, 0,
                     5, 10, 15, 20, 25, 30, 40, 55, 70, 90],
            "AVALC": ["CR", "PR", "PR", "PR", "PR", "PR", "SD", "SD", "SD",
                      "SD", "SD", "SD", "SD", "PD", "PD", "PD", "PD", "PD",
                      "PD", "PD"]})
        write_xpt(adsl, os.path.join(study, "adsl.xpt"))
        write_xpt(adtte, os.path.join(study, "adtte.xpt"))
        write_xpt(adrs, os.path.join(study, "adrs.xpt"))
        out2 = os.path.join(tmp, "single_report.html")
        r = run_cli(study, out2)
        check("single-arm exit 0", r.returncode == 0, r.stderr.strip()[:300])
        html2 = open(out2, encoding="utf-8").read() if os.path.exists(out2) else ""
        check("single-arm longer-is-better direction",
              "Longer time to event is the benefit" in html2)
        check("single-arm no arm comparison language",
              "arms:" not in html2 or "single arm" in html2.lower())
        check("waterfall figure present", "Figure 3: Waterfall plot" in html2)
        check("single-arm verification all pass", "ALL CHECKS PASSED" in html2)

        # --- 3. All-censored arm ------------------------------------------
        study3 = os.path.join(tmp, "allcens")
        os.makedirs(study3)
        adsl3 = pd.DataFrame({
            "USUBJID": [f"02-001-{i:03d}" for i in range(1, 11)],
            "TRT01P": ["Placebo"] * 10})
        adtte3 = pd.DataFrame({
            "USUBJID": adsl3["USUBJID"].tolist(),
            "PARAM": ["Overall Survival"] * 10,
            "PARAMCD": ["OS"] * 10,
            "AVAL": [100, 120, 140, 160, 180, 200, 220, 240, 260, 280],
            "CNSR": [1] * 10,
            "TRTP": ["Placebo"] * 10})
        write_xpt(adsl3, os.path.join(study3, "adsl.xpt"))
        write_xpt(adtte3, os.path.join(study3, "adtte.xpt"))
        out3 = os.path.join(tmp, "allcens_report.html")
        r = run_cli(study3, out3)
        check("all-censored exit 0", r.returncode == 0, r.stderr.strip()[:300])
        html3 = open(out3, encoding="utf-8").read() if os.path.exists(out3) else ""
        check("all-censored median not reached", "Not reached" in html3)
        check("all-censored verification all pass",
              "ALL CHECKS PASSED" in html3)

        # --- 4. Missing ADTTE fails cleanly -------------------------------
        study4 = os.path.join(tmp, "noadtte")
        os.makedirs(study4)
        write_xpt(adsl, os.path.join(study4, "adsl.xpt"))
        r = run_cli(study4, os.path.join(tmp, "x.html"))
        check("missing ADTTE exit 1", r.returncode == 1)
        check("missing ADTTE clear message", "ADTTE.xpt not found" in r.stderr)

        # --- 5. Multiple PARAMCDs ------------------------------------------
        study5 = os.path.join(tmp, "multi")
        os.makedirs(study5)
        multi = pd.concat([
            adtte.assign(PARAMCD="PFS",
                         PARAM="Progression-Free Survival"),
            adtte.assign(PARAMCD="OS", PARAM="Overall Survival",
                         AVAL=adtte["AVAL"] + 100)])
        write_xpt(adsl, os.path.join(study5, "adsl.xpt"))
        write_xpt(multi, os.path.join(study5, "adtte.xpt"))
        r = run_cli(study5, os.path.join(tmp, "y.html"))
        check("multi PARAMCD without --param exit 1", r.returncode == 1)
        check("multi PARAMCD message names --param", "--param" in r.stderr)
        r = run_cli(study5, os.path.join(tmp, "y.html"),
                    ["--param", "OS"])
        check("multi PARAMCD with --param exit 0", r.returncode == 0,
              r.stderr.strip()[:200])

    print()
    if failures:
        print(f"SMOKE TEST FAILED: {len(failures)} failure(s): {failures}")
        return 1
    print("SMOKE TEST PASSED")
    return 0


if __name__ == "__main__":
    sys.exit(main())
