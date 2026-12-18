// Print the outline spans of the concept and of our mech side by side, in metres from the
// view centre, every 0.25 m of height. Usage:
//   node tools/spans.cjs <concept.json> <ours.json> <view 0|1|2> <oursShiftPx>
// Both JSON files come from tools/trace.cjs; the shift is the one tools/silhouette.cjs prints.
const [, , refJ, oursJ, viewArg, shiftArg] = process.argv;
const R = require(require('path').resolve(refJ));
const O = require(require('path').resolve(oursJ));
const v = Number(viewArg ?? 2);
const dx = Number(shiftArg ?? 0);
const rv = R.views[v];
const ov = O.views[v];
// Centre: the middle of the concept's outline between 1.5 and 3 m (the legs).
let sum = 0;
let n = 0;
for (let h = 1.5; h <= 3; h += 0.05) {
  const sp = rv.rows[Math.round(725 - h * 62.5)];
  if (sp.length) (sum += (sp[0][0] + sp[sp.length - 1][1]) / 2), n++;
}
const cx = sum / n;
const fmt = (sp, shift) =>
  sp
    .filter((s) => s[1] - s[0] >= 3)
    .map((s) => `${((s[0] + shift - cx) / 62.5).toFixed(2)}..${((s[1] + shift - cx) / 62.5).toFixed(2)}`)
    .join(' ');
for (let h = 10.25; h >= 0.25; h -= 0.25) {
  const y = Math.round(725 - h * 62.5);
  console.log(`${h.toFixed(2).padStart(5)} | ${fmt(rv.rows[y], 0).padEnd(60)} | ${fmt(ov.rows[y], dx)}`);
}
