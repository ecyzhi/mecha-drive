// Headless screenshot check for Mecha Drive.
//
// Usage (with a build served by `npm run build && npx vite preview --port 4173`):
//   node tools/shots.cjs [outDir=shots] [quality=high] [url=http://localhost:4173/]
//
// Needs Playwright with Chromium (`npm i -D playwright && npx playwright install chromium`,
// or a machine that already has them). SwiftShader renders WebGL2 on the CPU, so frames
// take ~0.3-1 s each: fine for looks and errors, useless for performance numbers.
const { chromium } = require('playwright');
const fs = require('fs');

(async () => {
  const out = process.argv[2] || 'shots';
  const quality = process.argv[3] || 'high';
  const url = process.argv[4] || 'http://localhost:4173/';
  fs.mkdirSync(out, { recursive: true });
  const browser = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
  const page = await browser.newPage({ viewport: { width: 1000, height: 560 } });
  const problems = [];
  page.on('pageerror', (e) => problems.push('pageerror: ' + e.message));
  page.on('console', (m) => {
    if (m.type() === 'error') problems.push('console: ' + m.text().slice(0, 300));
  });
  await page.addInitScript((q) => {
    localStorage.setItem('mecha-drive.settings.v2', JSON.stringify({ quality: q, sky: 'dusk', music: false, assist: true, paint: 'seraph' }));
  }, quality);
  await page.goto(url, { waitUntil: 'load' });
  await page.waitForFunction(() => document.getElementById('loading')?.className === 'done', null, { timeout: 60000 });
  await page.waitForTimeout(3000);
  await page.screenshot({ path: `${out}/title.png` });

  await page.click('[data-go="free"]');
  await page.waitForTimeout(4000);
  await page.screenshot({ path: `${out}/chase.png` });

  // Photo mode freezes the simulation; right-drag orbits, wheel zooms.
  await page.keyboard.press('KeyP');
  await page.mouse.move(500, 280);
  for (let i = 0; i < 4; i++) await page.mouse.wheel(0, -300);
  await page.waitForTimeout(1200);
  await page.screenshot({ path: `${out}/mech-back.png` });
  await page.mouse.down({ button: 'right' });
  await page.mouse.move(800, 270, { steps: 12 });
  await page.mouse.up({ button: 'right' });
  await page.waitForTimeout(1200);
  await page.screenshot({ path: `${out}/mech-side.png` });

  // Geometry sanity: no NaN positions or zero normals on the mech.
  const geo = await page.evaluate(() => {
    let tris = 0;
    let bad = 0;
    window.__mecha.mech.root.traverse((o) => {
      if (!o.isMesh) return;
      const g = o.geometry;
      const p = g.getAttribute('position');
      const n = g.getAttribute('normal');
      tris += (g.index ? g.index.count : p.count) / 3;
      for (let i = 0; i < p.count; i++) {
        if (!isFinite(p.getX(i) + p.getY(i) + p.getZ(i))) bad++;
        if (n && !(n.getX(i) ** 2 + n.getY(i) ** 2 + n.getZ(i) ** 2 > 1e-8)) bad++;
      }
    });
    return { tris: Math.round(tris), bad };
  });
  console.log('mech triangles', geo.tris, 'bad vertices', geo.bad);
  console.log(problems.length ? problems.join('\n') : 'no page errors');
  await browser.close();
  process.exit(problems.length || geo.bad ? 1 : 0);
})();
