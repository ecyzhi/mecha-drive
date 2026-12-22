// Lands the mech next to many trees and counts how often the landed camera ends up inside a tree
// crown, or with a crown between it and the mech. Usage: node tools/landings.cjs <url> [n] [shotsDir]
const { chromium } = require('playwright');
const fs = require('fs');
(async () => {
  const url = process.argv[2] || 'http://localhost:5173/';
  const n = +(process.argv[3] || 24);
  const dir = process.argv[4];
  if (dir) fs.mkdirSync(dir, { recursive: true });
  const b = await chromium.launch({ args: ['--use-angle=d3d11', '--ignore-gpu-blocklist', '--enable-gpu'] });
  const page = await b.newPage({ viewport: { width: 1280, height: 720 } });
  await page.addInitScript(() => localStorage.setItem('mecha-drive.settings.v2', JSON.stringify({ quality: 'medium', sky: 'day' })));
  await page.goto(url);
  await page.waitForFunction(() => window.__mecha && document.querySelector('[data-go="free"]'), null, { timeout: 120000 });
  await page.waitForTimeout(1500);
  await page.click('[data-go="free"]');
  await page.waitForTimeout(2500);
  // Tree spots: centres and radii of the foliage instances, from the scene.
  const spots = await page.evaluate((n) => {
    const m = window.__mecha;
    const all = [];
    const M = new m.camera.matrix.constructor();
    m.world.group.traverse((o) => {
      if (!o.isInstancedMesh || !o.material.vertexColors) return;
      o.geometry.computeBoundingSphere();
      const r0 = o.geometry.boundingSphere.radius;
      for (let i = 0; i < o.count; i += 1) {
        o.getMatrixAt(i, M);
        const e = M.elements;
        const s = Math.hypot(e[0], e[1], e[2]);
        all.push([e[12], e[13], e[14], r0 * s]);
      }
    });
    // Spread the picks: a fixed stride through the list.
    const out = [];
    for (let k = 0; k < n; k++) out.push(all[Math.floor(((k + 0.5) / n) * all.length)]);
    return { picks: out, count: all.length };
  }, n);
  console.log('trees', spots.count);
  let inside = 0, blocked = 0, landed = 0;
  for (let k = 0; k < spots.picks.length; k++) {
    const [x, y, z] = spots.picks[k];
    const yaw = (k * 2.399) % (Math.PI * 2);
    await page.evaluate(({ x, y, z, yaw }) => {
      const m = window.__mecha;
      m.rig.zoom = 1; m.rig.orbitYaw = 0; m.rig.orbitPitch = 0;
      m.flight.landed = false; m.flight.approaching = false;
      // Beside the tree, a little above it.
      m.flight.position.set(x + 9 * Math.cos(yaw), y + 120, z + 9 * Math.sin(yaw));
      const E = Object.getPrototypeOf(m.camera.rotation).constructor;
      m.flight.quaternion.setFromEuler(new E(0, -yaw, 0, 'YXZ'));
      m.rig.snap();
    }, { x, y, z, yaw });
    await page.waitForTimeout(200);
    await page.keyboard.press('KeyL');
    const ok = await page.waitForFunction(() => window.__mecha.flight.landed, null, { timeout: 15000 }).then(() => true, () => false);
    if (!ok) { await page.keyboard.press('KeyL'); continue; }
    landed++;
    await page.waitForTimeout(3000);
    const r = await page.evaluate(() => {
      const m = window.__mecha;
      const c = m.camera.position, p = m.flight.position.clone();
      p.y += 5.8;
      const M = new m.camera.matrix.constructor();
      let ins = 0, blk = 0;
      m.world.group.traverse((o) => {
        if (!o.isInstancedMesh || !o.material.vertexColors) return;
        const r0 = o.geometry.boundingSphere.radius;
        for (let i = 0; i < o.count; i++) {
          o.getMatrixAt(i, M);
          const e = M.elements;
          const s = Math.hypot(e[0], e[1], e[2]);
          // The crown: most of the bounding sphere, centred a little above the instance origin.
          const R = r0 * s * 0.7;
          const cx = e[12], cy = e[13] + r0 * s * 0.5, cz = e[14];
          const dc = Math.hypot(c.x - cx, c.y - cy, c.z - cz);
          if (dc < R) { ins++; continue; }
          // Distance from the crown's centre to the camera-to-chest line.
          const ax = p.x - c.x, ay = p.y - c.y, az = p.z - c.z;
          const L2 = ax * ax + ay * ay + az * az;
          const t = Math.max(0, Math.min(1, ((cx - c.x) * ax + (cy - c.y) * ay + (cz - c.z) * az) / L2));
          const d = Math.hypot(c.x + ax * t - cx, c.y + ay * t - cy, c.z + az * t - cz);
          if (d < R * 0.8 && t < 0.85) blk++;
        }
      });
      return { ins, blk, cam: [c.x, c.y, c.z].map((v) => v.toFixed(0)).join(',') };
    });
    if (r.ins) inside++;
    if (r.blk) blocked++;
    console.log(k, 'camera', r.cam, 'inside', r.ins, 'blocking', r.blk);
    if (dir && (r.ins || r.blk)) await page.screenshot({ path: `${dir}/land-${k}.png` });
    await page.keyboard.press('KeyL');
    await page.waitForTimeout(300);
  }
  console.log(`landed ${landed}/${spots.picks.length}: camera inside a crown ${inside}, crown in the way ${blocked}`);
  await b.close();
})();
