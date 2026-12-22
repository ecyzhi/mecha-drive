// Score how well our mech's outline matches the concept sheet's, view by view.
// Usage: node tools/silhouette.cjs <conceptMask.png> <ourMask.png> <outDir>
//   conceptMask: from `node tools/trace.cjs shots/refs/mech-concept-turnaround.png <json> <mask>`
//   ourMask:     mask.png from `node tools/turnaround.cjs <dir>`
// For each view (thirds of the 1536x768 sheet) it slides ours sideways until the legs line up,
// then prints the overlap (intersection over union) for the whole view, the legs and the rest,
// and every 0.25 m of height the concept's and our total width, so it is clear which parts are
// too fat or too thin. overlay.png shows both: white where they agree, red where only the
// concept is, blue where only ours is.
// Heights assume 62.5 px per metre with the ground at row 725, as in the turnaround page.
const { chromium } = require('playwright');
const fs = require('fs');

const [, , refPath, oursPath, outDir] = process.argv;
if (!refPath || !oursPath || !outDir) {
  console.error('usage: node tools/silhouette.cjs <conceptMask.png> <ourMask.png> <outDir>');
  process.exit(2);
}

(async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage();
  const enc = (p) => 'data:image/png;base64,' + fs.readFileSync(p).toString('base64');
  const res = await page.evaluate(
    async ([a, b]) => {
      const load = async (src) => {
        const img = new Image();
        img.src = src;
        await img.decode();
        const c = document.createElement('canvas');
        c.width = img.width;
        c.height = img.height;
        const ctx = c.getContext('2d');
        ctx.drawImage(img, 0, 0);
        const d = ctx.getImageData(0, 0, c.width, c.height).data;
        const m = new Uint8Array(c.width * c.height);
        for (let i = 0; i < m.length; i++) m[i] = d[i * 4] > 127 ? 1 : 0;
        return { W: c.width, H: c.height, m };
      };
      const R = await load(a);
      const O = await load(b);
      const W = R.W;
      const H = R.H;
      // Ignore the floor band, where the concept's contact shadow is cut out with the mech.
      const floorY = 722;
      const third = Math.round(W / 3);
      const views = [];
      const over = new Uint8ClampedArray(W * H * 4);
      for (let v = 0; v < 3; v++) {
        const x0 = v * third;
        const x1 = v === 2 ? W : (v + 1) * third;
        // Line the views up on the legs (below 5 m), which the wings cannot drag sideways.
        const score = (dx, y0 = 0) => {
          let inter = 0;
          let uni = 0;
          for (let y = y0; y < floorY; y++) {
            for (let x = x0; x < x1; x++) {
              const r = R.m[y * W + x];
              const ox = x - dx;
              const o = ox >= x0 && ox < x1 ? O.m[y * W + ox] : 0;
              inter += r & o;
              uni += r | o;
            }
          }
          return inter / Math.max(1, uni);
        };
        const legs = Math.round(725 - 5 * 62.5);
        let fit = -1;
        let bdx = 0;
        for (let dx = -120; dx <= 120; dx += 4) {
          const s = score(dx, legs);
          if (s > fit) (fit = s), (bdx = dx);
        }
        for (let dx = bdx - 3; dx <= bdx + 3; dx++) {
          const s = score(dx, legs);
          if (s > fit) (fit = s), (bdx = dx);
        }
        const best = score(bdx);
        const upper = (() => {
          let inter = 0;
          let uni = 0;
          for (let y = 0; y < legs; y++) {
            for (let x = x0; x < x1; x++) {
              const r = R.m[y * W + x];
              const ox = x - bdx;
              const o = ox >= x0 && ox < x1 ? O.m[y * W + ox] : 0;
              inter += r & o;
              uni += r | o;
            }
          }
          return inter / Math.max(1, uni);
        })();
        const widths = [];
        for (let hm = 0.25; hm <= 10.5; hm += 0.25) {
          const y = Math.round(725 - hm * 62.5);
          let rw = 0;
          let ow = 0;
          for (let x = x0; x < x1; x++) {
            rw += R.m[y * W + x];
            const ox = x - bdx;
            ow += ox >= x0 && ox < x1 ? O.m[y * W + ox] : 0;
          }
          widths.push([hm, rw / 62.5, ow / 62.5]);
        }
        for (let y = 0; y < H; y++) {
          for (let x = x0; x < x1; x++) {
            const r = R.m[y * W + x];
            const ox = x - bdx;
            const o = ox >= x0 && ox < x1 ? O.m[y * W + ox] : 0;
            const k = (y * W + x) * 4;
            over[k] = r ? 255 : 0;
            over[k + 1] = r && o ? 255 : 0;
            over[k + 2] = o ? 255 : 0;
            over[k + 3] = 255;
          }
        }
        views.push({ iou: best, legs: fit, upper, dx: bdx, widths });
      }
      const c = document.createElement('canvas');
      c.width = W;
      c.height = H;
      c.getContext('2d').putImageData(new ImageData(over, W, H), 0, 0);
      return { views, overlay: c.toDataURL('image/png') };
    },
    [enc(refPath), enc(oursPath)],
  );
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(`${outDir}/overlay.png`, Buffer.from(res.overlay.split(',')[1], 'base64'));
  const names = ['front 3/4', 'side', 'back'];
  res.views.forEach((v, i) => console.log(`${names[i]}: overlap ${(v.iou * 100).toFixed(1)}%  legs ${(v.legs * 100).toFixed(1)}%  above the legs ${(v.upper * 100).toFixed(1)}%  (ours shifted ${v.dx}px)`));
  console.log('height  side: concept/ours   back: concept/ours  (total width in m)');
  for (let j = res.views[2].widths.length - 1; j >= 0; j--) {
    const [h, rs, os] = res.views[1].widths[j];
    const [, rb, ob] = res.views[2].widths[j];
    console.log(`${h.toFixed(2).padStart(5)}   ${rs.toFixed(2)}/${os.toFixed(2)}   ${rb.toFixed(2)}/${ob.toFixed(2)}`);
  }
  await browser.close();
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
