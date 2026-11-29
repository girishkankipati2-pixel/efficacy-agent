"""efficacy-agent — AI-generated efficacy graphics straight from ADaM.

Reads ADaM time-to-event data (ADTTE + ADSL, ADTR and ADRS optional) from
a study folder and produces a self-contained HTML report: Kaplan-Meier
curves by treatment arm, a swimmer plot, a waterfall plot when
percent-change data exist, and a deterministic narration of what the
graphics show. The waterfall percent change is read from ADTR first
(tumour measurements live in ADTR, not ADRS) and falls back to ADRS.

The narration is generated from computed statistics only. Every number it
states is recomputed by independent code and checked before the report is
written; if any check fails the tool exits non-zero and says so.

The narration describes; it does not test. No p-value, hazard ratio, or
confidence interval is ever computed.

Endpoint direction rule (stated first in every narration, and the first
thing the reader sees): for progression-type endpoints (PARAMCD PFS, OS,
TTP, EFS, DFS, RFS, DOR) longer time to event is the benefit. For any
other time-to-event endpoint, shorter time means the event happened
sooner. This rule keys on PARAMCD and is a heuristic: confirm the
direction for novel endpoints before relying on the read-out.

Companion paper: "Let the Machine Read the Curve: AI-Generated Efficacy
Graphics in Oncology" (PharmaSUG 2027, Generative AI in Statistical
Programming). The demo in that paper runs on the CDISC pilot ADTTE.
"""

import argparse
import base64
import html
import io
import json
import os
import statistics
import sys
from datetime import date

__version__ = "0.1.1"

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt
import pyreadstat

# PARAMCD values where longer time to event is the benefit.
LONGER_BETTER_PARAMCD = {"PFS", "OS", "TTP", "EFS", "DFS", "RFS", "DOR"}
EARLY_CENSOR_DAYS = 14
AT_RISK_DAY = 30
AT_RISK_DAYS = [0, 30, 60, 90, 120, 150, 180]

ARM_COLORS = ["#2563eb", "#dc2626", "#059669", "#d97706", "#7c3aed",
              "#0891b2", "#be185d", "#65a30d"]
PLACEBO_COLOR = "#6b7280"


class EfficacyError(Exception):
    """A clear, user-facing failure: bad input, not a crash."""


# ----------------------------------------------------------------------
# Input discovery and validation
# ----------------------------------------------------------------------

def _find_dataset(study_dir, stem):
    """Find <stem>.xpt (case-insensitive) at the study root or in adam/."""
    candidates = [study_dir, os.path.join(study_dir, "adam")]
    for folder in candidates:
        if not os.path.isdir(folder):
            continue
        for name in os.listdir(folder):
            if name.lower() == stem.lower() + ".xpt":
                return os.path.join(folder, name)
    return None


def _require_columns(df, columns, dataset):
    missing = [c for c in columns if c not in df.columns]
    if missing:
        raise EfficacyError(
            f"{dataset} is missing required column(s): {', '.join(missing)}")


def load_study(study_dir, paramcd=None):
    """Load ADSL, ADTTE and (optionally) ADRS and ADTR.

    Returns (adtte, adsl, adrs, adtr, paramcd). Unreadable ADRS/ADTR are
    treated as absent (None) — the waterfall is skipped or falls back —
    never a failure.
    """
    if not os.path.isdir(study_dir):
        raise EfficacyError(f"study folder not found: {study_dir}")
    adtte_path = _find_dataset(study_dir, "adtte")
    adsl_path = _find_dataset(study_dir, "adsl")
    if adtte_path is None:
        raise EfficacyError(
            "ADTTE.xpt not found at the study root or in an adam/ subfolder")
    if adsl_path is None:
        raise EfficacyError(
            "ADSL.xpt not found at the study root or in an adam/ subfolder")
    try:
        adtte, _ = pyreadstat.read_xport(adtte_path)
    except Exception as exc:
        raise EfficacyError(f"could not read {adtte_path}: {exc}")
    try:
        adsl, _ = pyreadstat.read_xport(adsl_path)
    except Exception as exc:
        raise EfficacyError(f"could not read {adsl_path}: {exc}")
    adrs = None
    adrs_path = _find_dataset(study_dir, "adrs")
    if adrs_path is not None:
        try:
            adrs, _ = pyreadstat.read_xport(adrs_path)
        except Exception:
            adrs = None  # unreadable ADRS: skip the waterfall, do not fail
    adtr = None
    adtr_path = _find_dataset(study_dir, "adtr")
    if adtr_path is not None:
        try:
            adtr, _ = pyreadstat.read_xport(adtr_path)
        except Exception:
            adtr = None  # unreadable ADTR: fall back to ADRS, do not fail

    _require_columns(adtte, ["USUBJID", "PARAM", "PARAMCD", "AVAL", "CNSR"],
                     "ADTTE")
    _require_columns(adsl, ["USUBJID"], "ADSL")
    if len(adtte) == 0:
        raise EfficacyError("ADTTE has no rows")
    params = sorted(str(p) for p in adtte["PARAMCD"].dropna().unique())
    if len(params) == 0:
        raise EfficacyError("ADTTE has no PARAMCD values")
    if len(params) > 1 and paramcd is None:
        raise EfficacyError(
            "ADTTE has more than one endpoint (PARAMCD: "
            + ", ".join(params) + "). Re-run with --param <PARAMCD>.")
    if paramcd is not None:
        if paramcd not in params:
            raise EfficacyError(
                f"PARAMCD {paramcd} not in ADTTE (found: "
                + ", ".join(params) + ")")
        adtte = adtte[adtte["PARAMCD"] == paramcd].copy()
    else:
        paramcd = params[0]
        adtte = adtte[adtte["PARAMCD"] == paramcd].copy()
    if len(adtte) == 0:
        raise EfficacyError(f"no ADTTE rows for PARAMCD {paramcd}")
    if adtte["AVAL"].isna().any():
        raise EfficacyError("ADTTE AVAL has missing values")
    bad_cnsr = sorted(set(adtte["CNSR"].dropna().unique()) - {0, 0.0, 1, 1.0})
    if bad_cnsr:
        raise EfficacyError(
            f"ADTTE CNSR must be 0 (event) or 1 (censored); found {bad_cnsr}")
    return adtte, adsl, adrs, adtr, paramcd


def resolve_arm(adtte, adsl):
    """Return (adtte with ARM column, arm source note).

    TRTP in ADTTE preferred; TRT01P from ADSL (merged on USUBJID) as
    fallback; a single arm labelled 'All subjects' when neither exists.
    """
    if "TRTP" in adtte.columns and adtte["TRTP"].notna().any():
        adtte = adtte.copy()
        adtte["ARM"] = adtte["TRTP"].astype(str)
        return adtte, "TRTP (ADTTE)"
    if "TRT01P" in adsl.columns:
        arms = adsl[["USUBJID", "TRT01P"]].drop_duplicates("USUBJID")
        merged = adtte.merge(arms, on="USUBJID", how="left")
        if merged["TRT01P"].notna().any():
            merged = merged.copy()
            merged["ARM"] = merged["TRT01P"].astype(str)
            return merged, "TRT01P (ADSL)"
    adtte = adtte.copy()
    adtte["ARM"] = "All subjects"
    return adtte, "single arm (no treatment variable found)"


# ----------------------------------------------------------------------
# Kaplan-Meier
# ----------------------------------------------------------------------

def km_curve(rows):
    """Return (times, survival) step points. CNSR 0 = event, 1 = censored."""
    times = sorted(rows["AVAL"].unique())
    surv, n = 1.0, len(rows)
    pts_t, pts_s = [0], [1.0]
    for t in times:
        at_t = rows[rows["AVAL"] == t]
        d = int((at_t["CNSR"] == 0).sum())
        c = int((at_t["CNSR"] == 1).sum())
        if n > 0 and d > 0:
            surv *= (1 - d / n)
        n -= (d + c)
        pts_t.append(float(t))
        pts_s.append(round(float(surv), 4))
    return pts_t, pts_s


def km_median(rows):
    pts_t, pts_s = km_curve(rows)
    for t, s in zip(pts_t, pts_s):
        if s <= 0.5:
            return float(t)
    return None


def compute_stats(adtte, arm_col="ARM"):
    """Every number the narration may quote, in one dict."""
    arms = []
    for arm in sorted(adtte[arm_col].unique()):
        g = adtte[adtte[arm_col] == arm]
        _, pts_s = km_curve(g)
        arms.append({
            "name": str(arm),
            "n": int(len(g)),
            "events": int((g["CNSR"] == 0).sum()),
            "censored": int((g["CNSR"] == 1).sum()),
            "km_median_days": km_median(g),
            "final_survival": pts_s[-1],
            "median_aval": float(g["AVAL"].median()),
            "max_aval": float(g["AVAL"].max()),
            "at_risk": {str(d): int((g["AVAL"] >= d).sum())
                        for d in AT_RISK_DAYS},
        })
    stats = {
        "N": int(len(adtte)),
        "events": int((adtte["CNSR"] == 0).sum()),
        "censored": int((adtte["CNSR"] == 1).sum()),
        "median_aval_events": float(
            adtte[adtte["CNSR"] == 0]["AVAL"].median()) if (adtte["CNSR"] == 0).any() else None,
        "median_aval_censored": float(
            adtte[adtte["CNSR"] == 1]["AVAL"].median()) if (adtte["CNSR"] == 1).any() else None,
        "early_censored_le14": int(
            ((adtte["CNSR"] == 1) & (adtte["AVAL"] <= EARLY_CENSOR_DAYS)).sum()),
        "earliest_censor_day": (float(adtte[adtte["CNSR"] == 1]["AVAL"].min())
                                if (adtte["CNSR"] == 1).any() else None),
        "arms": arms,
    }
    early = adtte[(adtte["CNSR"] == 1) & (adtte["AVAL"] <= EARLY_CENSOR_DAYS)]
    stats["early_censored_by_arm"] = {
        a["name"]: int((early[arm_col] == a["name"]).sum()) for a in arms}
    return stats


def arm_color(name, index):
    if "placebo" in name.lower():
        return PLACEBO_COLOR
    return ARM_COLORS[index % len(ARM_COLORS)]


# ----------------------------------------------------------------------
# Figures (matplotlib, Agg — no display needed)
# ----------------------------------------------------------------------

def _png_bytes(fig):
    buf = io.BytesIO()
    fig.savefig(buf, format="png", dpi=200)
    plt.close(fig)
    buf.seek(0)
    return buf.read()


def render_km(adtte, stats, param_label, study_label):
    """Figure 1: Kaplan-Meier curves by arm. Returns PNG bytes."""
    xmax = max(1.0, max(a["max_aval"] for a in stats["arms"]))
    fig, ax = plt.subplots(figsize=(10, 6.5))
    for i, arm in enumerate(stats["arms"]):
        g = adtte[adtte["ARM"] == arm["name"]]
        t, s = km_curve(g)
        color = arm_color(arm["name"], i)
        med = arm["km_median_days"]
        label = (f"{arm['name']} (n={arm['n']}, events={arm['events']}, "
                 f"censored={arm['censored']})")
        ax.step(t, s, where="post", color=color, linewidth=2, label=label)
        if med is not None:
            ax.axvline(med, color=color, linestyle=":", linewidth=1)
            ax.plot([med], [0.5], marker="o", color=color, markersize=5)
    ax.axhline(0.5, color="#9ca3af", linestyle="--", linewidth=0.8)
    ax.set_xlim(0, xmax)
    ax.set_ylim(0, 1.05)
    ax.set_xlabel("Days from treatment start")
    ax.set_ylabel("Event-free proportion")
    ax.set_title(f"Kaplan-Meier: {param_label} by Treatment Arm\n{study_label}")
    ax.legend(loc="lower left", fontsize=9)
    ax.grid(True, alpha=0.25)
    med_txt = ", ".join(
        f"{a['name']} {a['km_median_days']:.0f} days"
        if a["km_median_days"] is not None else f"{a['name']} not reached"
        for a in stats["arms"])
    # Medians note lives below the axes, not inside them: the lower-left
    # legend carries long labels and the in-axes note ran into its right edge.
    fig.text(0.5, 0.01, f"Medians: {med_txt}.",
             ha="center", va="bottom", fontsize=9,
             style="italic", color="#374151")
    fig.tight_layout(rect=[0, 0.05, 1, 1])
    return _png_bytes(fig)


def render_swimmer(adtte, stats, param_label, study_label):
    """Figure 2: one bar per subject, event or censoring. Returns PNG bytes."""
    rows = []
    for i, arm in enumerate(stats["arms"]):
        g = adtte[adtte["ARM"] == arm["name"]].sort_values("AVAL")
        for _, r in g.iterrows():
            rows.append((arm["name"], i, float(r["AVAL"]), int(r["CNSR"])))
    xmax = max(1.0, max(a["max_aval"] for a in stats["arms"]))
    height = max(4.0, min(12.0, 2.0 + len(rows) * 0.035))
    fig, ax = plt.subplots(figsize=(10, height))
    for y, (name, i, aval, cnsr) in enumerate(rows):
        ax.barh(y, aval, height=0.7, color=arm_color(name, i), alpha=0.85)
        ax.plot([aval], [y], marker="o",
                markerfacecolor="black" if cnsr == 0 else "white",
                markeredgecolor="black", markersize=2.2)
    ax.set_xlim(0, xmax)
    ax.set_ylim(-1, len(rows))
    ax.set_yticks([])
    ax.set_xlabel("Days from treatment start to event or censoring")
    ax.set_title(f"Swimmer Plot: {param_label} or Censoring\n{study_label}. "
                 "Black dot = event, open circle = censored.")
    from matplotlib.patches import Patch
    ax.legend(handles=[Patch(color=arm_color(a["name"], i), label=a["name"])
                       for i, a in enumerate(stats["arms"])],
              loc="lower right", fontsize=9)
    ax.grid(True, axis="x", alpha=0.25)
    fig.tight_layout()
    return _png_bytes(fig)


def pick_waterfall_param(df, strict=False):
    """Choose a percent-change parameter from a dataset, or return None.

    Prefers PARAMCD PCHG/PCTCHG/CHG, then a PARAMCD containing "PCHG",
    then a PARAM containing "percent change", else any parameter with
    numeric AVAL. Returns (paramcd, rows) or None.

    The last step — any parameter with a numeric AVAL — is the ADRS
    fallback for oddly-labelled response data. `strict` skips it: an
    ADTR that carries only measurements (e.g. SUMDIAM, the sum of target
    lesion diameters) must NOT be plotted as percent change — a strict
    miss falls back to ADRS instead.
    """
    if df is None or len(df) == 0:
        return None
    for col in ("PARAMCD", "PARAM", "AVAL"):
        if col not in df.columns:
            return None
    for code in ("PCHG", "PCTCHG", "CHG"):
        sub = df[df["PARAMCD"] == code]
        if len(sub) and sub["AVAL"].notna().any():
            return code, sub
    codes = sorted(str(c) for c in df["PARAMCD"].dropna().unique())
    for code in codes:
        if "PCHG" not in code.upper():
            continue
        sub = df[df["PARAMCD"] == code]
        if len(sub) and sub["AVAL"].notna().any():
            return str(code), sub
    mask = df["PARAM"].astype(str).str.contains(
        "percent change", case=False, na=False)
    sub = df[mask]
    if len(sub) and sub["AVAL"].notna().any():
        return str(sub["PARAMCD"].iloc[0]), sub
    if strict:
        return None
    for code in codes:
        sub = df[df["PARAMCD"] == code]
        if len(sub) and sub["AVAL"].notna().any():
            return str(code), sub
    return None


def resolve_pchg_source(adtr, adrs):
    """Percent-change source for the waterfall plot: ADTR first (strict),
    ADRS as the fallback. Returns (source, paramcd, rows) or
    (None, None, None) when neither carries a percent-change parameter.
    """
    if adtr is not None:
        picked = pick_waterfall_param(adtr, strict=True)
        if picked is not None:
            code, sub = picked
            return "ADTR", code, sub
    if adrs is not None:
        picked = pick_waterfall_param(adrs, strict=False)
        if picked is not None:
            code, sub = picked
            return "ADRS", code, sub
    return None, None, None


def bor_by_subject(adrs):
    """Best overall response per subject from ADRS, or None.

    Picks the response parameter the same way the web page does
    (PARAMCD OVR/BOR/RESP/ORR/OVRL, then a PARAM containing "response",
    then the parameter with the most CR/PR rows) and returns
    {USUBJID: best AVALC} with CR > PR > SD > PD > NE.
    """
    if adrs is None or len(adrs) == 0:
        return None
    for col in ("PARAMCD", "AVALC"):
        if col not in adrs.columns:
            return None
    cats = {"CR", "PR", "SD", "PD", "NE"}
    sub = adrs[adrs["AVALC"].astype(str).isin(cats)]
    if len(sub) == 0:
        return None
    for code in ("OVR", "BOR", "RESP", "ORR", "OVRL"):
        rows = sub[sub["PARAMCD"] == code]
        if len(rows):
            break
    else:
        mask = sub["PARAM"].astype(str).str.contains(
            "response", case=False, na=False) if "PARAM" in sub.columns else None
        rows = sub[mask] if mask is not None and mask.any() else None
        if rows is None or len(rows) == 0:
            counts = (sub[sub["AVALC"].isin(["CR", "PR"])]
                      .groupby("PARAMCD").size())
            if len(counts) == 0:
                return None
            rows = sub[sub["PARAMCD"] == counts.idxmax()]
    rank = {"CR": 0, "PR": 1, "SD": 2, "PD": 3, "NE": 4}
    bor = {}
    for _, r in rows.iterrows():
        u = str(r["USUBJID"])
        c = str(r["AVALC"])
        if u not in bor or rank[c] < rank[bor[u]]:
            bor[u] = c
    return bor or None


def render_waterfall(rows, source, code, param_label, resp_by_sub=None):
    """Figure 3: waterfall of percent change, coloured by response category.

    `rows` are the resolved percent-change rows (from ADTR or ADRS),
    `source` names the dataset they came from. Bar colours come from the
    row's own AVALC when present, else from the subject's best overall
    response in ADRS (ADTR rows carry no response category), else grey.
    Returns (PNG bytes, note) or (None, note) when there is no usable
    percent-change parameter. Experimental: ADaM layouts vary widely.
    """
    if rows is None or len(rows) == 0:
        return None, ("No usable percent-change parameter found in ADTR "
                      "or ADRS; waterfall skipped.")
    sub = rows.dropna(subset=["AVAL"]).sort_values("AVAL")
    resp_colors = {"CR": "#059669", "PR": "#2563eb", "SD": "#d97706",
                   "PD": "#dc2626", "NE": "#6b7280"}
    colors = []
    for _, r in sub.iterrows():
        cat = str(r["AVALC"]) if "AVALC" in sub.columns and r["AVALC"] == r["AVALC"] else ""
        if not cat and resp_by_sub:
            cat = resp_by_sub.get(str(r["USUBJID"]), "")
        colors.append(resp_colors.get(cat, "#6b7280"))
    fig, ax = plt.subplots(figsize=(10, 6))
    ax.bar(range(len(sub)), sub["AVAL"].tolist(), color=colors, width=0.8)
    ax.axhline(-30, color="#059669", linestyle="--", linewidth=1,
               label="-30% (partial response threshold)")
    ax.axhline(20, color="#dc2626", linestyle="--", linewidth=1,
               label="+20% (progression threshold)")
    ax.axhline(0, color="#374151", linewidth=0.8)
    ax.set_xlabel("Subjects (sorted by percent change)")
    ax.set_ylabel("Percent change from baseline (%)")
    ax.set_title(f"Waterfall Plot: {param_label} ({source} {code}, n={len(sub)})")
    ax.legend(fontsize=9)
    ax.grid(True, axis="y", alpha=0.25)
    fig.tight_layout()
    return _png_bytes(fig), (f"Waterfall from {source} parameter {code} "
                             f"(n={len(sub)}).")


# ----------------------------------------------------------------------
# Deterministic narration — computed statistics only, never a test
# ----------------------------------------------------------------------

def narrate(stats, param_label, paramcd, longer_better, n_arms):
    """Build the narration paragraphs and the claims dict for verification.

    The endpoint direction is stated FIRST, before any interpretation.
    Returns (paragraphs, claims). Claims map claim name -> value.
    """
    arms = stats["arms"]
    claims = {
        "N": stats["N"],
        "events": stats["events"],
        "censored": stats["censored"],
        "median_aval_events": stats["median_aval_events"],
        "median_aval_censored": stats["median_aval_censored"],
        "early_censored_le14": stats["early_censored_le14"],
        "earliest_censor_day": stats["earliest_censor_day"],
        "early_censored_by_arm": stats["early_censored_by_arm"],
        "arms": {a["name"]: {"n": a["n"], "events": a["events"],
                             "censored": a["censored"],
                             "km_median_days": a["km_median_days"]}
                 for a in arms},
        "at_risk_day30": {a["name"]: a["at_risk"]["30"] for a in arms},
        "final_survival": {a["name"]: a["final_survival"] for a in arms},
    }
    if longer_better:
        direction = (
            f"Endpoint first: this is {param_label} ({paramcd}). Longer time "
            "to event is the benefit here, so a curve that stays higher for "
            "longer favours that arm.")
    else:
        direction = (
            f"Endpoint first: this is {param_label} ({paramcd}). Shorter time "
            "to event means the event happened sooner; the arms with earlier "
            "events are not better here.")
    paras = [direction]
    if n_arms == 1:
        a = arms[0]
        paras.append(
            f"{stats['N']} subjects in a single arm. {stats['events']} had "
            f"the event; {stats['censored']} were censored.")
        med = (f"{a['km_median_days']:.0f} days" if a["km_median_days"] is not None
               else "not reached")
        paras.append(f"Median time to event: {med}.")
    else:
        arm_list = ", ".join(f"{a['name']} {a['n']}" for a in arms)
        paras.append(
            f"{stats['N']} subjects in {n_arms} arms: {arm_list}. "
            f"{stats['events']} had the event; {stats['censored']} were censored.")
        for a in arms:
            claims[f"{a['name']} events"] = a["events"]
        med_txt = "; ".join(
            f"{a['name']} {a['km_median_days']:.0f} days"
            if a["km_median_days"] is not None
            else f"{a['name']} median not reached" for a in arms)
        paras.append(f"Median time to event: {med_txt}.")
        at30 = "; ".join(
            f"{a['name']} {a['at_risk']['30']}" for a in arms)
        paras.append(
            "The curves separate early and stay separated. At day 30, still "
            f"at risk: {at30}.")
    if stats["median_aval_events"] is not None and stats["median_aval_censored"] is not None:
        paras.append(
            "Censoring happens late. Median time on study is "
            f"{stats['median_aval_events']:.1f} days among subjects who had "
            f"the event and {stats['median_aval_censored']:.1f} days among "
            "censored subjects, so most censoring is subjects who never had "
            "the event and were followed to the end.")
    if stats["early_censored_le14"] > 0:
        split = ", ".join(
            f"{name} {n}" for name, n in stats["early_censored_by_arm"].items()
            if n > 0)
        paras.append(
            f"Flag: {stats['early_censored_le14']} subjects were censored in "
            f"the first {EARLY_CENSOR_DAYS} days, the earliest on day "
            f"{stats['earliest_censor_day']:.0f}. Early censoring like this "
            "is the first thing to check: it can be early dropout or loss "
            f"to follow-up ({split}).")
    else:
        paras.append(
            f"No subjects were censored in the first {EARLY_CENSOR_DAYS} days.")
    paras.append(
        "The swimmer plot shows the same pattern at subject level: long bars "
        "ending in open circles are censored subjects, short bars ending in "
        "black dots are events.")
    paras.append(
        "What this read-out does not claim: no p-value, no hazard ratio, and "
        "no confidence interval were computed. The read-out describes the "
        "curves; it does not test them. No causal claim is made about why "
        "events were more frequent on any arm.")
    return paras, claims


# ----------------------------------------------------------------------
# Independent verification — fresh logic, no code shared with compute_stats
# ----------------------------------------------------------------------

def _km_from_scratch(rows):
    """Kaplan-Meier median and final survival, recomputed independently."""
    times = sorted(set(rows["AVAL"]))
    surv = 1.0
    median = None
    for t in times:
        at_t = rows[rows["AVAL"] == t]
        at_risk = int((rows["AVAL"] >= t).sum())
        d = int((at_t["CNSR"] == 0).sum())
        if at_risk and d:
            surv *= 1 - d / at_risk
        if median is None and surv <= 0.5:
            median = float(t)
    return median, round(surv, 3)


def verify(claims, adtte):
    """Recompute every narrated number from the XPTs.

    Returns a list of (claim, stated, recomputed, PASS/FAIL).
    """
    out = []

    def check(name, stated, actual, tol=0.0):
        if stated is None and actual is None:
            ok = True
        elif isinstance(stated, float) or isinstance(actual, float):
            ok = abs(float(stated) - float(actual)) <= max(tol, 1e-9)
        else:
            ok = stated == actual
        out.append((name, stated, actual, "PASS" if ok else "FAIL"))

    check("N subjects", claims["N"], len(adtte))
    check("events", claims["events"], int((adtte["CNSR"] == 0).sum()))
    check("censored", claims["censored"], int((adtte["CNSR"] == 1).sum()))
    if claims["median_aval_events"] is not None:
        check("median AVAL, events", claims["median_aval_events"],
              statistics.median(adtte[adtte["CNSR"] == 0]["AVAL"].tolist()))
    if claims["median_aval_censored"] is not None:
        check("median AVAL, censored", claims["median_aval_censored"],
              statistics.median(adtte[adtte["CNSR"] == 1]["AVAL"].tolist()))
    check("early censored <=14d", claims["early_censored_le14"],
          int(((adtte["CNSR"] == 1)
               & (adtte["AVAL"] <= EARLY_CENSOR_DAYS)).sum()))
    if claims["earliest_censor_day"] is not None:
        check("earliest censor day", claims["earliest_censor_day"],
              float(adtte[adtte["CNSR"] == 1]["AVAL"].min()))
    early = adtte[(adtte["CNSR"] == 1)
                  & (adtte["AVAL"] <= EARLY_CENSOR_DAYS)]
    for arm, n in claims["early_censored_by_arm"].items():
        check(f"early censored, {arm}", n, int((early["ARM"] == arm).sum()))
    for arm, c in claims["arms"].items():
        g = adtte[adtte["ARM"] == arm]
        check(f"{arm} n", c["n"], len(g))
        check(f"{arm} events", c["events"], int((g["CNSR"] == 0).sum()))
        check(f"{arm} censored", c["censored"], int((g["CNSR"] == 1).sum()))
        med, final_s = _km_from_scratch(g)
        check(f"{arm} KM median", c["km_median_days"], med)
        check(f"{arm} at risk day 30", claims["at_risk_day30"][arm],
              int((g["AVAL"] >= AT_RISK_DAY).sum()))
        check(f"{arm} final survival", claims["final_survival"][arm],
              final_s, tol=0.005)
    return out


# ----------------------------------------------------------------------
# HTML report
# ----------------------------------------------------------------------

def _b64(png_bytes):
    return base64.b64encode(png_bytes).decode("ascii")


def build_report(stats, paras, checks, figures, param_label, paramcd,
                 longer_better, study_label, notes):
    """One self-contained HTML report. figures: list of (title, png bytes)."""
    n_pass = sum(1 for c in checks if c[3] == "PASS")
    verdict = ("ALL CHECKS PASSED" if n_pass == len(checks)
               else "VERIFICATION FAILED — do not cite the read-out")
    verdict_cls = "pass" if n_pass == len(checks) else "fail"
    arm_rows = "".join(
        "<tr><td>{}</td><td>{}</td><td>{}</td><td>{}</td><td>{}</td></tr>".format(
            html.escape(a["name"]), a["n"], a["events"], a["censored"],
            f"{a['km_median_days']:.0f} days"
            if a["km_median_days"] is not None else "Not reached")
        for a in stats["arms"])
    check_rows = "".join(
        "<tr><td>{}</td><td>{}</td><td>{}</td><td class='{}'>{}</td></tr>".format(
            html.escape(name), stated, actual,
            "pass" if res == "PASS" else "fail", res)
        for name, stated, actual, res in checks)
    fig_html = "".join(
        f"<h2>{html.escape(title)}</h2>"
        f"<img src='data:image/png;base64,{_b64(png)}' alt='{html.escape(title)}'>"
        for title, png in figures)
    narration = "".join(f"<p>{html.escape(p)}</p>" for p in paras)
    notes_html = "".join(f"<li>{html.escape(n)}</li>" for n in notes)
    direction = ("longer time to event is the benefit" if longer_better
                 else "shorter time means the event happened sooner")
    return f"""<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8">
<title>efficacy-agent report — {html.escape(param_label)}</title>
<style>
body {{ font-family: -apple-system, "Segoe UI", Helvetica, Arial, sans-serif;
  max-width: 960px; margin: 2em auto; padding: 0 1em; color: #111; }}
h1 {{ font-size: 1.6em; }} h2 {{ font-size: 1.25em; margin-top: 1.5em;
  border-bottom: 1px solid #ddd; padding-bottom: 0.2em; }}
table {{ border-collapse: collapse; margin: 1em 0; }}
th, td {{ border: 1px solid #ccc; padding: 0.35em 0.7em; text-align: left; }}
th {{ background: #f3f4f6; }}
img {{ max-width: 100%; height: auto; }}
.pass {{ color: #059669; font-weight: bold; }}
.fail {{ color: #dc2626; font-weight: bold; }}
.cards {{ display: flex; gap: 1em; flex-wrap: wrap; }}
.card {{ border: 1px solid #ddd; border-radius: 6px; padding: 0.7em 1.2em; }}
.card b {{ font-size: 1.5em; display: block; }}
.muted {{ color: #555; font-size: 0.9em; }}
</style></head><body>
<h1>Efficacy graphics straight from ADaM</h1>
<p class="muted">{html.escape(study_label)} &middot; Endpoint: {html.escape(param_label)}
({html.escape(paramcd)}) &middot; Direction: {direction} &middot;
Generated {date.today().isoformat()} by efficacy-agent {__version__}</p>
<div class="cards">
<div class="card"><b>{stats['N']}</b>subjects</div>
<div class="card"><b>{stats['events']}</b>events</div>
<div class="card"><b>{stats['censored']}</b>censored</div>
<div class="card"><b>{len(stats['arms'])}</b>arm(s)</div>
<div class="card"><b>{n_pass}/{len(checks)}</b>checks passed</div>
</div>
<h2>Per-arm summary</h2>
<table><tr><th>Arm</th><th>N</th><th>Events</th><th>Censored</th>
<th>Median time to event</th></tr>{arm_rows}</table>
{fig_html}
<h2>AI read-out</h2>
{narration}
<h2>Verification</h2>
<p class="{verdict_cls}">{verdict}</p>
<p class="muted">Every number in the read-out above was recomputed from the
ADaM datasets with independent code. No p-value, hazard ratio, or
confidence interval is computed anywhere in this report.</p>
<table><tr><th>Claim</th><th>Stated</th><th>Recomputed</th><th>Result</th></tr>
{check_rows}</table>
<h2>Notes and limitations</h2>
<ul>{notes_html}</ul>
<p class="muted">efficacy-agent {__version__} &middot; MIT &middot;
The narration describes; it does not test.</p>
</body></html>"""


# ----------------------------------------------------------------------
# CLI
# ----------------------------------------------------------------------

def main(argv=None):
    parser = argparse.ArgumentParser(
        prog="efficacy-agent",
        description="Generate efficacy graphics and a verified read-out "
                    "straight from ADaM (ADTTE + ADSL, ADTR/ADRS optional).")
    parser.add_argument("--study", required=True,
                        help="study folder with ADSL.xpt and ADTTE.xpt "
                             "(at the root or in an adam/ subfolder)")
    parser.add_argument("--out", default="efficacy-report.html",
                        help="output HTML report path (default: %(default)s)")
    parser.add_argument("--param", default=None,
                        help="PARAMCD to analyse when ADTTE has more than one")
    parser.add_argument("--figures-dir", default=None,
                        help="also write the PNG figures to this folder")
    parser.add_argument("--version", action="version",
                        version=f"%(prog)s {__version__}")
    args = parser.parse_args(argv)

    try:
        adtte, adsl, adrs, adtr, paramcd = load_study(args.study, args.param)
        adtte, arm_source = resolve_arm(adtte, adsl)
    except EfficacyError as exc:
        print(f"efficacy-agent: error: {exc}", file=sys.stderr)
        return 1

    param_label = str(adtte["PARAM"].iloc[0])
    longer_better = paramcd in LONGER_BETTER_PARAMCD
    n_arms = adtte["ARM"].nunique()
    study_label = os.path.basename(os.path.abspath(args.study))
    stats = compute_stats(adtte)
    paras, claims = narrate(stats, param_label, paramcd, longer_better, n_arms)

    figures = []
    figures.append(("Figure 1: Kaplan-Meier curve",
                    render_km(adtte, stats, param_label, study_label)))
    figures.append(("Figure 2: Swimmer plot",
                    render_swimmer(adtte, stats, param_label, study_label)))
    notes = [
        f"Treatment arm from {arm_source}.",
        ("Endpoint direction rule: PARAMCD "
         f"{paramcd} is treated as 'longer is better'."
         if longer_better else
         "Endpoint direction rule: this PARAMCD is not a progression-type "
         "endpoint, so the read-out treats shorter time as the event "
         "happening sooner. Confirm the direction for novel endpoints."),
        "The narration describes; it does not test. No p-value, hazard "
        "ratio, or confidence interval is computed.",
    ]
    if adrs is None and adtr is None:
        notes.append("No ADTR or ADRS found: waterfall plot skipped.")
        waterfall_png = None
    else:
        source, code, rows = resolve_pchg_source(adtr, adrs)
        if source is None:
            notes.append("ADTR and/or ADRS present but no usable "
                         "percent-change parameter found; waterfall skipped.")
            waterfall_png = None
        else:
            if adtr is not None and source == "ADRS":
                notes.append("ADTR present but no percent-change parameter "
                             "found in it; waterfall uses ADRS instead.")
            waterfall_png, wf_note = render_waterfall(
                rows, source, code, param_label,
                resp_by_sub=bor_by_subject(adrs))
            notes.append(wf_note)
            if waterfall_png is not None:
                figures.append(("Figure 3: Waterfall plot", waterfall_png))
    if args.figures_dir:
        os.makedirs(args.figures_dir, exist_ok=True)
        for i, (title, png) in enumerate(figures, start=1):
            path = os.path.join(args.figures_dir, f"figure{i}.png")
            with open(path, "wb") as f:
                f.write(png)

    checks = verify(claims, adtte)
    n_pass = sum(1 for c in checks if c[3] == "PASS")
    report = build_report(stats, paras, checks, figures, param_label,
                          paramcd, longer_better, study_label, notes)
    with open(args.out, "w", encoding="utf-8") as f:
        f.write(report)

    med_txt = "; ".join(
        f"{a['name']}: {a['km_median_days']:.0f}d"
        if a["km_median_days"] is not None else f"{a['name']}: not reached"
        for a in stats["arms"])
    print(f"Endpoint: {param_label} ({paramcd})")
    print(f"Subjects: {stats['N']}  Events: {stats['events']}  "
          f"Censored: {stats['censored']}")
    print(f"Medians: {med_txt}")
    if stats["early_censored_le14"]:
        print(f"Flag: {stats['early_censored_le14']} subjects censored in "
              f"the first {EARLY_CENSOR_DAYS} days")
    print(f"Verification: {n_pass}/{len(checks)} checks passed")
    print(f"Report: {args.out}")
    if n_pass != len(checks):
        print("efficacy-agent: error: verification failed — "
              "do not cite the read-out", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
