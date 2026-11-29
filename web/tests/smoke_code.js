/* Node smoke test: run the real analysis on the demo XPTs and generate
 * every SAS/R code file, printing lengths + key markers. Catches
 * generator runtime errors without a browser. */
const fs = require('fs');
const WEB = '/home/hatch/workspace/efficacy-agent/web';
require(WEB + '/xpt.js');
require(WEB + '/try.js');
const E = globalThis.EffTool;

function buf(p) {
  const b = fs.readFileSync(p);
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
}

function run(label, files, keys) {
  console.log('=== ' + label + ' ===');
  const res = E.analyze(files, null);
  console.log('paramcd=%s arms=%s checks=%d/%d', res.paramcd,
    res.stats.arms.map(a => a.name).join(', '), res.nPass, res.checks.length);
  E.setLastRes(res);
  for (const key of keys) {
    for (const lang of ['sas', 'r']) {
      const code = E.buildCode(key, lang);
      if (code === null || code === undefined) {
        console.log('  %s/%s: NULL (no plot?)', key, lang);
        continue;
      }
      const first = code.split('\n').slice(0, 3).join(' | ');
      const hasParams = code.includes('PARAMETERS');
      const hasAdam = (code.match(/\/path\/to\/adam/g) || []).length;
      console.log('  %s/%s: %d chars params=%s adam-paths=%d :: %s',
        key, lang, code.length, hasParams, hasAdam, first.slice(0, 100));
      fs.writeFileSync(`/tmp/smoke-${label}-${key}.${lang === 'sas' ? 'sas' : 'R'}`, code);
    }
  }
  const kmSvg = E.renderKM(res.adtte, res.stats, res.paramLabel, res.studyLabel, {});
  console.log('KM svg chars=%d has-logrank=%s has-top-legend=%s',
    kmSvg.length, kmSvg.includes('data-kind="logrank-p"'), kmSvg.includes('legend-top'));
  if (res.pchg) {
    const sp = E.renderSpider(res.pchg, res.adtte, res.stats, res.paramLabel, res.bor);
    console.log('spider svg chars=%d title-week=%s symbols=%s',
      sp.svg.length, sp.svg.includes('Tumor Response by Week'), sp.series.hasSymbols);
  }
  console.log('narrate log-rank para: %s',
    res.paras.filter(p => p.includes('log-rank')).join(' | ') || '(none)');
}

run('pilot', { adsl: buf('/home/hatch/workspace/trace-agent-benchmark/pilot/adsl.xpt'),
               adtte: buf('/home/hatch/workspace/trace-agent-benchmark/pilot/adtte.xpt'),
               adtteName: 'adtte.xpt (CDISC pilot)' }, ['km', 'swim', 'bars', 'forest']);
run('synthetic', { adsl: buf(WEB + '/demo/syn_adsl.xpt'),
                   adtte: buf(WEB + '/demo/syn_adtte.xpt'),
                   adrs: buf(WEB + '/demo/syn_adrs.xpt'),
                   adtr: buf(WEB + '/demo/syn_adtr.xpt'),
                   adae: buf(WEB + '/demo/syn_adae.xpt'),
                   adtteName: 'syn_adtte.xpt (synthetic)' },
    ['km', 'swim', 'wf', 'spider', 'bars', 'forest']);
console.log('SMOKE-OK');
