/* Run the in-page log-rank (try.js) in Node on the same rows the
 * Python verification reads, and write /tmp/logrank_js.json.
 * try.js guards its DOM init, so it loads in Node; EffTool lands on
 * globalThis. Rows are the {ARM, AVAL, CNSR} dicts the app builds
 * from the XPT files. */
const fs = require('fs');
require('/home/hatch/workspace/efficacy-agent/web/try.js');
const E = globalThis.EffTool;

const hand1 = [
  { ARM: 'A', AVAL: 1, CNSR: 0 }, { ARM: 'A', AVAL: 2, CNSR: 0 },
  { ARM: 'A', AVAL: 3, CNSR: 1 }, { ARM: 'B', AVAL: 1, CNSR: 0 },
  { ARM: 'B', AVAL: 3, CNSR: 0 }, { ARM: 'B', AVAL: 2, CNSR: 1 },
];
const hand2 = [
  { ARM: 'A', AVAL: 1, CNSR: 0 }, { ARM: 'A', AVAL: 1, CNSR: 0 },
  { ARM: 'A', AVAL: 5, CNSR: 0 }, { ARM: 'B', AVAL: 2, CNSR: 0 },
  { ARM: 'B', AVAL: 3, CNSR: 0 }, { ARM: 'B', AVAL: 4, CNSR: 0 },
];
for (const [name, rows, arms] of [['hand-degenerate', hand1, ['A', 'B']],
                                  ['hand-nonzero', hand2, ['A', 'B']]]) {
  const lr = E.logrank(rows, arms);
  const lr2 = E.logrankScratch(rows, arms);
  console.log(`${name}: logrank chi2=${lr.chi2.toFixed(6)} df=${lr.df} p=${lr.p.toFixed(6)} | scratch chi2=${lr2.chi2.toFixed(6)} p=${lr2.p.toFixed(6)} | dchi2=${Math.abs(lr.chi2 - lr2.chi2).toExponential(2)}`);
}

const pilot = JSON.parse(fs.readFileSync('/tmp/adtte_pilot.json', 'utf8'));
const out = {};
for (const [label, arms] of [
  ['all3', ['Placebo', 'Xanomeline Low Dose', 'Xanomeline High Dose']],
  ['placebo-low', ['Placebo', 'Xanomeline Low Dose']],
  ['placebo-high', ['Placebo', 'Xanomeline High Dose']],
  ['low-high', ['Xanomeline Low Dose', 'Xanomeline High Dose']],
]) {
  const rows = pilot.filter(r => arms.includes(r.ARM));
  const lr = E.logrank(rows, arms);
  const lr2 = E.logrankScratch(rows, arms);
  out[label] = { chi2: lr.chi2, df: lr.df, p: lr.p, arms };
  console.log(`pilot ${label}: logrank chi2=${lr.chi2.toFixed(6)} df=${lr.df} p=${lr.p.toExponential(4)} | scratch chi2=${lr2.chi2.toFixed(6)} p=${lr2.p.toExponential(4)} | dchi2=${Math.abs(lr.chi2 - lr2.chi2).toExponential(2)} dp=${Math.abs(lr.p - lr2.p).toExponential(2)}`);
}
const synth = JSON.parse(fs.readFileSync('/tmp/adtte_synth.json', 'utf8'));
console.log('synthetic (1 arm):', JSON.stringify(E.logrank(synth, ['Treatment'])));
fs.writeFileSync('/tmp/logrank_js.json', JSON.stringify(out, null, 2));
console.log('wrote /tmp/logrank_js.json');
