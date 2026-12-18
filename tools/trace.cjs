// Cut the mech out of a turnaround image (concept sheet or our render) and measure it.
// Usage: node tools/trace.cjs <image.png> <out.json> [maskOut.png]
// The background is a smooth grey: it is flood-filled from the image border, stepping only
// between near-identical neighbours that stay close to the local grey. Everything left is
// the mech. For each of the three views (thirds of the image) it writes, per pixel row, the
// filled spans, plus the outline extents. Runs in headless Chromium so it needs no image
// libraries beyond Playwright.
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

const [, , inPath, outPath, maskPath] = process.argv;
if (!inPath || !outPath) {
  console.error('usage: node tools/trace.cjs <image.png> <out.json> [mask.png]');
  process.exit(2);
}

(async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage();
  const b64 = fs.readFileSync(inPath).toString('base64');
  const result = await page.evaluate(async (src) => {
    const img = new Image();
    img.src = src;
    await img.decode();
    const W = img.width;
    const H = img.height;
    const c = document.createElement('canvas');
    c.width = W;
    c.height = H;
    const ctx = c.getContext('2d');
    ctx.drawImage(img, 0, 0);
    const d = ctx.getImageData(0, 0, W, H).data;
    const at = (x, y) => (y * W + x) * 4;
    const lum = (i) => 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
    const sat = (i) => Math.max(d[i], d[i + 1], d[i + 2]) - Math.min(d[i], d[i + 1], d[i + 2]);
    // Local background grey per row: the median of the two side margins.
    const bgRow = new Float32Array(H);
    for (let y = 0; y < H; y++) {
      const v = [];
      for (let x = 0; x < 12; x++) v.push(lum(at(x, y)), lum(at(W - 1 - x, y)));
      v.sort((a, b) => a - b);
      bgRow[y] = v[v.length >> 1];
    }
    const bg = new Uint8Array(W * H);
    const qx = new Int32Array(W * H);
    const qy = new Int32Array(W * H);
    let qh = 0;
    let qt = 0;
    const ok = (x, y) => {
      const i = at(x, y);
      return sat(i) < 16 && Math.abs(lum(i) - bgRow[y]) < 48;
    };
    const push = (x, y) => {
      const k = y * W + x;
      if (bg[k] || !ok(x, y)) return;
      bg[k] = 1;
      qx[qt] = x;
      qy[qt++] = y;
    };
    for (let x = 0; x < W; x++) push(x, 0), push(x, H - 1);
    for (let y = 0; y < H; y++) push(0, y), push(W - 1, y);
    while (qh < qt) {
      const x = qx[qh];
      const y = qy[qh++];
      const l0 = lum(at(x, y));
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const nx = x + dx;
        const ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
        if (Math.abs(lum(at(nx, ny)) - l0) > 3.5) continue;
        push(nx, ny);
      }
    }
    // Gaps enclosed by the mech (between the legs, inside the wing V) are not reachable from
    // the border. Fill each remaining smooth grey region too if it is large and sits close to
    // the background grey on average; armour panels are brighter, darker or smaller.
    const seen = new Uint8Array(W * H);
    for (let y0 = 0; y0 < H; y0++) {
      for (let x0 = 0; x0 < W; x0++) {
        const k0 = y0 * W + x0;
        if (bg[k0] || seen[k0] || !ok(x0, y0)) continue;
        const comp = [];
        let sum = 0;
        seen[k0] = 1;
        const st = [k0];
        while (st.length) {
          const k = st.pop();
          comp.push(k);
          const x = k % W;
          const y = (k - x) / W;
          sum += Math.abs(lum(at(x, y)) - bgRow[y]);
          const l0 = lum(at(x, y));
          for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
            const nx = x + dx;
            const ny = y + dy;
            if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
            const nk = ny * W + nx;
            if (seen[nk] || bg[nk] || !ok(nx, ny)) continue;
            if (Math.abs(lum(at(nx, ny)) - l0) > 3.5) continue;
            seen[nk] = 1;
            st.push(nk);
          }
        }
        if (comp.length > 600 && sum / comp.length < 22) for (const k of comp) bg[k] = 1;
      }
    }
    const views = [];
    const third = Math.round(W / 3);
    for (let v = 0; v < 3; v++) {
      const x0 = v * third;
      const x1 = v === 2 ? W : (v + 1) * third;
      const rows = [];
      let top = H;
      let bottom = -1;
      let left = W;
      let right = -1;
      for (let y = 0; y < H; y++) {
        const spans = [];
        let s = -1;
        for (let x = x0; x <= x1; x++) {
          const fg = x < x1 && !bg[y * W + x];
          if (fg && s < 0) s = x;
          if (!fg && s >= 0) {
            if (x - s >= 2) spans.push([s - x0, x - 1 - x0]);
            s = -1;
          }
        }
        rows.push(spans);
        if (spans.length) {
          top = Math.min(top, y);
          bottom = Math.max(bottom, y);
          left = Math.min(left, spans[0][0]);
          right = Math.max(right, spans[spans.length - 1][1]);
        }
      }
      views.push({ x0, width: x1 - x0, top, bottom, left, right, rows });
    }
    // Mask image for checking: mech white, background black.
    const out = ctx.createImageData(W, H);
    for (let k = 0; k < W * H; k++) {
      const val = bg[k] ? 0 : 255;
      out.data[k * 4] = out.data[k * 4 + 1] = out.data[k * 4 + 2] = val;
      out.data[k * 4 + 3] = 255;
    }
    ctx.putImageData(out, 0, 0);
    return { W, H, views, mask: c.toDataURL('image/png') };
  }, 'data:image/png;base64,' + b64);
  if (maskPath) fs.writeFileSync(maskPath, Buffer.from(result.mask.split(',')[1], 'base64'));
  delete result.mask;
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, JSON.stringify(result));
  for (const [i, v] of result.views.entries()) {
    console.log(`view ${i}: top ${v.top} bottom ${v.bottom} left ${v.left} right ${v.right}`);
  }
  await browser.close();
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
