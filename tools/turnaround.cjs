// Shoots the mech turnaround (tools/turnaround.html) and stacks it under the concept sheet,
// so the model can be judged side by side with the reference.
//
// Usage (with `npm run dev` running):
//   node tools/turnaround.cjs [outDir=shots/turn] [url=http://localhost:5173/]
// Writes turnaround.png, flight.png, mask.png (white outline on black, for
// tools/silhouette.cjs) and compare.png (concept on top, ours below).
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

(async () => {
  const out = process.argv[2] || 'shots/turn';
  const base = (process.argv[3] || 'http://localhost:5173/').replace(/\/$/, '');
  fs.mkdirSync(out, { recursive: true });
  const browser = await chromium.launch({ channel: 'chromium', args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'] });
  const page = await browser.newPage({ viewport: { width: 1536, height: 768 } });
  const problems = [];
  page.on('pageerror', (e) => problems.push('pageerror: ' + e.message));
  page.on('console', (m) => {
    if (m.type() === 'error') problems.push('console: ' + m.text().slice(0, 300));
  });
  for (const [name, q] of [['turnaround', ''], ['flight', '?pose=flight'], ['mask', '?mask=1']]) {
    await page.goto(`${base}/tools/turnaround.html${q}`, { waitUntil: 'load' });
    await page.waitForFunction(() => window.__ready === true, null, { timeout: 60000 });
    await page.screenshot({ path: `${out}/${name}.png` });
  }
  // Compose: concept on top, our render below.
  const ref = fs.readFileSync(path.join('shots', 'refs', 'mech-concept-turnaround.png')).toString('base64');
  const ours = fs.readFileSync(`${out}/turnaround.png`).toString('base64');
  await page.setViewportSize({ width: 1536, height: 1536 });
  await page.setContent(
    `<body style="margin:0;background:#c9c9c9"><img src="data:image/png;base64,${ref}" style="display:block;width:1536px;height:768px"><img src="data:image/png;base64,${ours}" style="display:block;width:1536px;height:768px"></body>`,
  );
  await page.waitForTimeout(300);
  await page.screenshot({ path: `${out}/compare.png` });
  await browser.close();
  console.log(problems.length ? problems.join('\n') : 'no page errors');
  process.exit(problems.length ? 1 : 0);
})();
