// Screenshot set rendered on the real GPU (headless Chromium + ANGLE/D3D11 on Windows).
//
// Usage (with `npm run dev` or `vite preview` running):
//   node tools/look.cjs [outDir=shots/look] [url=http://localhost:5173/] [quality=high] [sky=day]
//
// Writes title, chase and a few fixed scenery views posed with photo mode, so A/B runs
// show the same frames. Prints the GPU, frame time and any page errors.
const { chromium } = require('playwright');
const fs = require('fs');

const VIEWS = [
  // name, mech position, heading (rad, 0 = north/-Z), pitch (rad)
  { name: 'temple-approach', pos: [60, 690, 60], yaw: 0.05, pitch: -0.08 },
  { name: 'cliffs-high', pos: [900, 900, 300], yaw: -0.5, pitch: -0.25 },
  { name: 'sun-side', pos: [200, 380, -100], yaw: 0.35, pitch: 0.0 },
  { name: 'low-cloudsea', pos: [-600, 180, 600], yaw: 0.6, pitch: 0.02 },
  { name: 'temple-close', pos: [-170, 690, -60], yaw: 0.5, pitch: -0.12, hideMech: true },
  { name: 'temple-detail', pos: [-90, 660, -300], yaw: 0.25, pitch: -0.1, hideMech: true },
  // Mech close-ups: camera zoom factor, orbit yaw and tilt in radians.
  { name: 'mech-back', pos: [300, 700, 1800], yaw: 0, pitch: 0, zoom: 0.6, orbit: -0.2, tilt: 0.25 },
  { name: 'mech-side', pos: [300, 700, 1800], yaw: 0, pitch: 0, zoom: 0.6, orbit: 1.2, tilt: 0.1 },
  { name: 'mech-front', pos: [300, 700, 1800], yaw: 0, pitch: 0, zoom: 0.6, orbit: 2.75, tilt: -0.05 },
  // Landed: press L above the ground and shoot the default landed camera (front three-quarter).
  { name: 'landed-temple', pos: [30, 760, -500], yaw: Math.PI, pitch: 0, land: true },
  { name: 'landed-island', pos: [2400, 640, 1650], yaw: 0.8, pitch: 0, land: true },
  { name: 'stand-34', pos: [2400, 640, 1650], yaw: 0.8, pitch: 0, land: true, zoom: 0.75, orbit: 0, tilt: 0.05 },
  { name: 'stand-front', pos: [2400, 640, 1650], yaw: 0.8, pitch: 0, land: true, zoom: 0.75, orbit: 0.55, tilt: 0.05 },
  { name: 'stand-side', pos: [2400, 640, 1650], yaw: 0.8, pitch: 0, land: true, zoom: 0.75, orbit: -1.05, tilt: 0.05 },
  { name: 'stand-back', pos: [2400, 640, 1650], yaw: 0.8, pitch: 0, land: true, zoom: 0.75, orbit: 2.6, tilt: 0.1 },
];

(async () => {
  const out = process.argv[2] || 'shots/look';
  const url = process.argv[3] || 'http://localhost:5173/';
  const quality = process.argv[4] || 'high';
  const sky = process.argv[5] || 'day';
  // Optional JS run in the page before the flight shots, e.g. to A/B a pass.
  const tweak = process.argv[6] || '';
  const only = (process.env.VIEWS || '').split(',').filter(Boolean);
  fs.mkdirSync(out, { recursive: true });
  const browser = await chromium.launch({
    channel: 'chromium',
    args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist', '--disable-gpu-vsync', '--disable-frame-rate-limit'],
  });
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  const problems = [];
  page.on('pageerror', (e) => problems.push('pageerror: ' + e.message));
  page.on('console', (m) => {
    if (m.type() === 'error') problems.push('console: ' + m.text().slice(0, 300));
  });
  await page.addInitScript(([q, s]) => {
    localStorage.setItem('mecha-drive.settings.v2', JSON.stringify({ quality: q, sky: s, music: false, assist: true, paint: 'seraph' }));
  }, [quality, sky]);
  await page.goto(url, { waitUntil: 'load' });
  await page.waitForFunction(() => document.getElementById('loading')?.className === 'done', null, { timeout: 120000 });
  const gpu = await page.evaluate(() => {
    const gl = document.createElement('canvas').getContext('webgl2');
    const ext = gl && gl.getExtension('WEBGL_debug_renderer_info');
    return ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : 'unknown';
  });
  console.log('GPU:', gpu);
  await page.waitForTimeout(2500);
  await page.screenshot({ path: `${out}/title.png` });

  if (tweak) await page.evaluate(tweak);
  await page.click('[data-go="free"]');
  await page.waitForTimeout(4500);
  await page.screenshot({ path: `${out}/chase.png` });

  // Frame time while flying (rAF deltas; the page is the only one running).
  const ft = await page.evaluate(
    () =>
      new Promise((res) => {
        const d = [];
        let last = performance.now();
        const tick = (t) => {
          d.push(t - last);
          last = t;
          if (d.length < 120) requestAnimationFrame(tick);
          else {
            d.sort((a, b) => a - b);
            res({ median: d[60].toFixed(2), p90: d[108].toFixed(2) });
          }
        };
        requestAnimationFrame(tick);
      }),
  );
  console.log('frame ms (median, p90):', ft.median, ft.p90);

  for (const v of VIEWS.filter((v) => !only.length || only.includes(v.name))) {
    await page.evaluate((v) => {
      const m = window.__mecha;
      m.rig.zoom = 1;
      m.rig.orbitYaw = 0;
      m.rig.orbitPitch = 0;
      m.flight.landed = false;
      m.flight.approaching = false;
      m.flight.position.set(v.pos[0], v.pos[1], v.pos[2]);
      const e = new (Object.getPrototypeOf(m.camera.rotation).constructor)(v.pitch, -v.yaw, 0, 'YXZ');
      m.flight.quaternion.setFromEuler(e);
      m.rig.snap();
    }, v);
    await page.waitForTimeout(300);
    if (v.land) {
      await page.keyboard.press('KeyL');
      await page.waitForFunction(() => window.__mecha.flight.landed, null, { timeout: 20000 }).catch(() => problems.push('did not land: ' + v.name));
      if (v.zoom !== undefined) {
        await page.evaluate((v) => {
          const r = window.__mecha.rig;
          r.zoom = v.zoom;
          r.orbitYaw = v.orbit;
          r.orbitPitch = v.tilt ?? 0;
          r.photo = true; // keep the orbit from easing back
        }, v);
      }
      await page.waitForTimeout(3500);
      await page.screenshot({ path: `${out}/${v.name}.png` });
      await page.evaluate(() => (window.__mecha.rig.photo = false));
      await page.keyboard.press('KeyL');
      await page.waitForTimeout(300);
      continue;
    }
    await page.keyboard.press('KeyP');
    await page.evaluate(() => (document.getElementById('photoBar').hidden = true));
    await page.evaluate((h) => (window.__mecha.mech.root.visible = !h), !!v.hideMech);
    if (v.zoom !== undefined) {
      await page.evaluate((v) => {
        const r = window.__mecha.rig;
        r.zoom = v.zoom;
        r.orbitYaw = v.orbit;
        r.orbitPitch = v.tilt ?? 0;
      }, v);
    }
    await page.waitForTimeout(1500);
    await page.screenshot({ path: `${out}/${v.name}.png` });
    await page.keyboard.press('KeyP');
  }
  console.log(problems.length ? problems.join('\n') : 'no page errors');
  await browser.close();
})();
