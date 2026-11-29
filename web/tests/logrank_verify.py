"""Independent log-rank verification for efficacy-agent (web, try.js).

Written from the textbook formula, separately from the JS code:
per event time t, for each arm g: O_g = events in g at t,
E_g = n_g * D_t / N_t, and the variance-covariance matrix
V_gg' = n_g * (delta_gg' * N_t - n_g') * D_t * (N_t - D_t)
        / (N_t^2 * (N_t - 1)).
U = sum(O - E); chi-square = U' V^{-1} U with the last arm dropped
(df = k - 1). The chi-square survival function uses the regularised
upper incomplete gamma Q(a, x), implemented here from its series /
continued-fraction definitions (not ported from the JS code).

Compares against the JS values in /tmp/logrank_js.json (produced by
node running try.js on the same rows — see logrank_js.js next to
this file). Also checks two small hand-computed datasets.

Usage:
  python logrank_verify.py            # writes /tmp/adtte_*.json + /tmp/logrank_py.json
  node logrank_js.js                  # writes /tmp/logrank_js.json (needs the adtte JSONs)
  python logrank_verify.py            # second run compares JS vs Python
"""
import json, math, sys

import pyreadstat

PILOT = '/home/hatch/workspace/trace-agent-benchmark/pilot/adtte.xpt'
SYNTH = '/home/hatch/workspace/efficacy-agent/web/demo/syn_adtte.xpt'


def logrank(rows, arm_names):
    """rows: list of dicts with ARM, AVAL, CNSR. Returns (chi2, df, p)."""
    k = len(arm_names)
    if k < 2:
        return None
    event_times = sorted({r['AVAL'] for r in rows if r['CNSR'] == 0})
    U = [0.0] * k
    V = [[0.0] * k for _ in range(k)]
    for t in event_times:
        at_risk = [sum(1 for r in rows if r['ARM'] == g and r['AVAL'] >= t)
                   for g in arm_names]
        events = [sum(1 for r in rows if r['ARM'] == g and r['AVAL'] == t and r['CNSR'] == 0)
                  for g in arm_names]
        N = sum(at_risk)
        D = sum(events)
        if N < 2 or D == 0:
            continue
        for g in range(k):
            U[g] += events[g] - at_risk[g] * D / N
            for h in range(k):
                delta = 1.0 if g == h else 0.0
                V[g][h] += (at_risk[g] * (delta * N - at_risk[h]) * D * (N - D)
                            / (N * N * (N - 1)))
    # drop the last arm, invert the (k-1)x(k-1) block by Gauss-Jordan
    m = k - 1
    A = [[V[g][h] for h in range(m)] for g in range(m)]
    u = U[:m]
    inv = invert(A)
    if inv is None:
        return None
    chi2 = sum(u[g] * sum(inv[g][h] * u[h] for h in range(m)) for g in range(m))
    chi2 = max(chi2, 0.0)
    p = chi2_sf(chi2, m)
    return chi2, m, p


def invert(A):
    n = len(A)
    M = [row[:] + [1.0 if i == j else 0.0 for j in range(n)]
         for i, row in enumerate(A)]
    for col in range(n):
        piv = max(range(col, n), key=lambda r: abs(M[r][col]))
        if abs(M[piv][col]) < 1e-12:
            return None
        M[col], M[piv] = M[piv], M[col]
        pv = M[col][col]
        M[col] = [x / pv for x in M[col]]
        for r in range(n):
            if r != col and M[r][col] != 0.0:
                f = M[r][col]
                M[r] = [a - f * b for a, b in zip(M[r], M[col])]
    return [row[n:] for row in M]


def _gammainc_series(a, x):
    # P(a, x) by series expansion
    term = 1.0 / a
    total = term
    n = 1
    while True:
        term *= x / (a + n)
        total += term
        if abs(term) < abs(total) * 1e-14:
            break
        n += 1
        if n > 10000:
            break
    return total * math.exp(-x + a * math.log(x) - math.lgamma(a))


def _gammainc_cf(a, x):
    # Q(a, x) by the modified Lentz continued fraction
    tiny = 1e-300
    b = x + 1.0 - a
    c = 1.0 / tiny
    d = 1.0 / b
    h = d
    for i in range(1, 10000):
        an = -i * (i - a)
        b += 2.0
        d = an * d + b
        if abs(d) < tiny:
            d = tiny
        c = b + an / c
        if abs(c) < tiny:
            c = tiny
        d = 1.0 / d
        delta = d * c
        h *= delta
        if abs(delta - 1.0) < 1e-14:
            break
    return math.exp(-x + a * math.log(x) - math.lgamma(a)) * h


def chi2_sf(chi2, df):
    if chi2 <= 0:
        return 1.0
    a = df / 2.0
    x = chi2 / 2.0
    if x < a + 1.0:
        return 1.0 - _gammainc_series(a, x)
    return _gammainc_cf(a, x)


def main():
    # --- hand-checkable datasets (computed by hand) ---
    # hand1: symmetric — U = 0, chi2 = 0, p = 1.
    hand1 = [
        {'ARM': 'A', 'AVAL': 1, 'CNSR': 0}, {'ARM': 'A', 'AVAL': 2, 'CNSR': 0},
        {'ARM': 'A', 'AVAL': 3, 'CNSR': 1}, {'ARM': 'B', 'AVAL': 1, 'CNSR': 0},
        {'ARM': 'B', 'AVAL': 3, 'CNSR': 0}, {'ARM': 'B', 'AVAL': 2, 'CNSR': 1},
    ]
    # hand2: U_A = -1/12, V_AA = 1.0597, chi2 ~= 0.006553, p ~= 0.9355.
    hand2 = [
        {'ARM': 'A', 'AVAL': 1, 'CNSR': 0}, {'ARM': 'A', 'AVAL': 1, 'CNSR': 0},
        {'ARM': 'A', 'AVAL': 5, 'CNSR': 0}, {'ARM': 'B', 'AVAL': 2, 'CNSR': 0},
        {'ARM': 'B', 'AVAL': 3, 'CNSR': 0}, {'ARM': 'B', 'AVAL': 4, 'CNSR': 0},
    ]
    for name, rows, exp_chi2, exp_p in [
            ('hand-degenerate', hand1, 0.0, 1.0),
            ('hand-nonzero', hand2, 0.006553, 0.9355)]:
        chi2, df, p = logrank(rows, ['A', 'B'])
        print(f'{name}: chi2={chi2:.6f} (expect {exp_chi2}) df={df} p={p:.6f} (expect {exp_p})')
        assert df == 1 and abs(chi2 - exp_chi2) < 1e-4 and abs(p - exp_p) < 1e-3, name

    # --- pilot (3 arms + each pair) and synthetic (1 arm -> None) ---
    pilot_df, _ = pyreadstat.read_xport(PILOT)
    pilot_rows = [{'ARM': str(r['TRTP']).strip(), 'AVAL': float(r['AVAL']),
                   'CNSR': int(r['CNSR'])} for _, r in pilot_df.iterrows()]
    with open('/tmp/adtte_pilot.json', 'w') as f:
        json.dump(pilot_rows, f)
    arms = sorted({r['ARM'] for r in pilot_rows})
    print('pilot arms:', arms)
    results = {}
    for label, subset in [('all3', arms),
                          ('placebo-low', ['Placebo', 'Xanomeline Low Dose']),
                          ('placebo-high', ['Placebo', 'Xanomeline High Dose']),
                          ('low-high', ['Xanomeline Low Dose', 'Xanomeline High Dose'])]:
        rows = [r for r in pilot_rows if r['ARM'] in subset]
        chi2, df, p = logrank(rows, subset)
        results[label] = {'chi2': chi2, 'df': df, 'p': p, 'arms': subset}
        print(f'pilot {label}: chi2={chi2:.6f} df={df} p={p:.6g}')

    s_df, _ = pyreadstat.read_xport(SYNTH)
    synth_rows = [{'ARM': str(r['TRTP']).strip(),
                   'AVAL': float(r['AVAL']), 'CNSR': int(r['CNSR'])}
                  for _, r in s_df.iterrows()]
    with open('/tmp/adtte_synth.json', 'w') as f:
        json.dump(synth_rows, f)
    s_arms = sorted({r['ARM'] for r in synth_rows})
    print('synthetic arms:', s_arms, '-> logrank:', logrank(synth_rows, s_arms))

    with open('/tmp/logrank_py.json', 'w') as f:
        json.dump(results, f, indent=2)

    # --- compare against the JS values (if already produced) ---
    try:
        js = json.load(open('/tmp/logrank_js.json'))
    except FileNotFoundError:
        print('JS values not yet produced — run logrank_js.js, then re-run this script.')
        return 0
    ok = True
    for label, py in results.items():
        j = js[label]
        dchi = abs(py['chi2'] - j['chi2'])
        dp = abs(py['p'] - j['p'])
        good = dchi < 1e-6 and dp < 1e-4 and py['df'] == j['df']
        ok = ok and good
        print(f'compare {label}: dchi2={dchi:.2e} dp={dp:.2e} df {py["df"]} vs {j["df"]} -> {"PASS" if good else "FAIL"}')
    print('ALL MATCH' if ok else 'MISMATCH')
    return 0 if ok else 1


if __name__ == '__main__':
    sys.exit(main())
