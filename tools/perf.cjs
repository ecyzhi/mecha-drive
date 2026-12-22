// Frame cost on the real GPU: GPU time per pass, CPU time per frame, triangles and draw calls.
//
// Usage (with a server running):
//   node tools/perf.cjs [url=http://localhost:5173/] [quality=high] [device=pc|phone] [tweakJS]
//
// Poses the mech at fixed spots on the tour route (photo mode, so every run shows the same
// frames) and times each pass with GPU timer queries, then flies the autopilot tour for
// FLY seconds (default 12) and reports frame pacing. `phone` is an iPhone-sized touch screen
// with the CPU slowed 4x; its GPU numbers still come from this PC, so compare runs, not devices.
const { chromium } = require('playwright');

const [url = 'http://localhost:5173/', quality = 'high', device = 'pc', tweak = ''] = process.argv.slice(2);
const FLY = Number(process.env.FLY || 12);
const SKY = process.env.SKY || 'dusk';
const phone = device === 'phone';
// Optional A/B list: {"name": ["JS to apply", "JS to undo"]}, each timed at every pose.
const AB = Object.entries(JSON.parse(process.env.AB || '{}'));
const ONLY = (process.env.POSES || '').split(',').filter(Boolean);

const POSES = [
  { name: 'start', pos: [0, 430, 1500], yaw: 0, pitch: 0 },
  { name: 'temple', pos: [60, 690, 60], yaw: 0.05, pitch: -0.08 },
  { name: 'cliffs', pos: [900, 900, 300], yaw: -0.5, pitch: -0.25 },
  { name: 'cloudsea', pos: [-600, 180, 600], yaw: 0.6, pitch: 0.02 },
  { name: 'arch', pos: [-1600, 620, -2150], yaw: -1.05, pitch: -0.05 },
  { name: 'east', pos: [3100, 560, -350], yaw: -0.4, pitch: 0 },
];

// Runs in the page before any game code.
const inject = () => {
  const P = (window.__perf = { on: false, seg: 'other', gpu: {}, tris: {}, calls: {}, cpu: [], frames: [], pending: [], gl: null, compiles: [] });
  const orig = HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext = function (type, ...a) {
    const gl = orig.call(this, type, ...a);
    if (type === 'webgl2' && this.id === 'game' && gl && !P.gl) {
      P.gl = gl;
      P.ext = gl.getExtension('EXT_disjoint_timer_query_webgl2');
      let shadow = false;
      const vp = gl.viewport.bind(gl);
      let w = 0, h = 0;
      gl.viewport = (x, y, ww, hh) => { w = ww; h = hh; vp(x, y, ww, hh); };
      const count = (mode, n, inst) => {
        if (!P.on) return;
        // Square power-of-two targets are the shadow map.
        shadow = w === h && w >= 512 && (w & (w - 1)) === 0;
        const key = P.seg === 'scene' && shadow ? 'shadow' : P.seg;
        const t = mode === gl.TRIANGLES ? n / 3 : mode === gl.TRIANGLE_STRIP ? Math.max(0, n - 2) : 0;
        P.tris[key] = (P.tris[key] || 0) + t * inst;
        P.calls[key] = (P.calls[key] || 0) + 1;
      };
      for (const [name, f] of [
        ['drawElements', (a) => count(a[0], a[1], 1)],
        ['drawArrays', (a) => count(a[0], a[2], 1)],
        ['drawElementsInstanced', (a) => count(a[0], a[1], a[4])],
        ['drawArraysInstanced', (a) => count(a[0], a[2], a[3])],
      ]) {
        const o = gl[name].bind(gl);
        gl[name] = (...a) => { f(a); return o(...a); };
      }
    }
    return gl;
  };
  let open = null;
  P.begin = (seg) => {
    P.end();
    P.seg = seg;
    if (!P.on || !P.ext) return;
    const q = P.gl.createQuery();
    P.gl.beginQuery(P.ext.TIME_ELAPSED_EXT, q);
    open = { q, seg, frame: P.frame };
  };
  P.end = () => {
    if (open) {
      P.gl.endQuery(P.ext.TIME_ELAPSED_EXT);
      P.pending.push(open);
      open = null;
    }
  };
  P.collect = () => {
    P.pending = P.pending.filter((p) => {
      if (!P.gl.getQueryParameter(p.q, P.gl.QUERY_RESULT_AVAILABLE)) return true;
      const ns = P.gl.getQueryParameter(p.q, P.gl.QUERY_RESULT);
      const f = (P.gpu[p.frame] ||= {});
      f[p.seg] = (f[p.seg] || 0) + ns / 1e6;
      P.gl.deleteQuery(p.q);
      return false;
    });
  };
  P.frame = 0;
  P.reset = () => { P.gpu = {}; P.tris = {}; P.calls = {}; P.cpu = []; P.frames = []; P.counted = 0; };
  const raf = window.requestAnimationFrame.bind(window);
  let last = 0;
  window.requestAnimationFrame = (cb) =>
    raf((t) => {
      const game = P.gl && window.__mecha && cb.name !== '__probe';
      if (!game) return cb(t);
      P.collect();
      P.frame++;
      const t0 = performance.now();
      if (P.on) { P.frames.push(t0 - last); P.counted++; }
      last = t0;
      P.begin('scene');
      cb(t);
      P.end();
      if (P.on) P.cpu.push(performance.now() - t0);
      // Posed shots wait for the GPU each frame, so queued frames can't inflate the timings.
      if (P.sync) P.gl.readPixels(0, 0, 1, 1, P.gl.RGBA, P.gl.UNSIGNED_BYTE, new Uint8Array(4));
    });
};

const med = (a) => (a.length ? [...a].sort((x, y) => x - y)[a.length >> 1] : 0);
const pct = (a, p) => (a.length ? [...a].sort((x, y) => x - y)[Math.min(a.length - 1, Math.floor(a.length * p))] : 0);

(async () => {
  const browser = await chromium.launch({
    channel: 'chromium',
    args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist', '--disable-gpu-vsync', '--disable-frame-rate-limit', '--enable-webgl-developer-extensions'],
  });
  const ctx = await browser.newContext(
    phone
      ? { viewport: { width: 844, height: 390 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true }
      : { viewport: { width: 1920, height: 1080 } },
  );
  const page = await ctx.newPage();
  page.on('pageerror', (e) => console.log('pageerror:', e.message));
  await page.addInitScript(inject);
  await page.addInitScript(([q, s]) => {
    const v = { sky: s, music: false, assist: true, paint: 'seraph' };
    if (q !== 'default') v.quality = q;
    localStorage.setItem('mecha-drive.settings.v2', JSON.stringify(v));
  }, [quality, SKY]);
  const cdp = await ctx.newCDPSession(page);
  if (phone) await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
  const t0 = Date.now();
  await page.goto(url, { waitUntil: 'load' });
  await page.waitForFunction(() => document.getElementById('loading')?.className === 'done', null, { timeout: 180000 });
  console.log(`${url} ${quality} ${device}  load ${((Date.now() - t0) / 1000).toFixed(1)}s`);
  await page.waitForTimeout(1500);
  await page.evaluate(() => {
    const P = window.__perf;
    for (const [name, pass] of Object.entries(window.__mecha.passes)) {
      if (!pass?.render) continue;
      const o = pass.render.bind(pass);
      pass.render = (...a) => {
        P.begin(name.replace('Pass', ''));
        o(...a);
        P.begin('output');
      };
    }
  });
  if (tweak) await page.evaluate(tweak);
  await page.evaluate(() => document.querySelector('[data-go="free"]').click());
  await page.waitForTimeout(1500);

  for (const v of POSES.filter((p) => !ONLY.length || ONLY.includes(p.name))) {
    await page.evaluate((v) => {
      const m = window.__mecha;
      m.flight.landed = false;
      m.flight.position.set(...v.pos);
      m.flight.quaternion.setFromEuler(new (Object.getPrototypeOf(m.camera.rotation).constructor)(v.pitch, -v.yaw, 0, 'YXZ'));
      m.rig.snap();
    }, v);
    await page.waitForTimeout(150);
    await page.keyboard.press('KeyP');
    await page.evaluate(() => { window.__perf.sync = true; });
    for (const [label, [on, off]] of [['', ['', '']], ...AB]) {
      if (on) await page.evaluate(on);
      await page.waitForTimeout(400);
      await page.evaluate(() => { window.__perf.reset(); window.__perf.on = true; });
      await page.waitForTimeout(700);
      const r = await page.evaluate(() => {
        const P = window.__perf;
        P.on = false;
        return { gpu: Object.values(P.gpu), tris: P.tris, calls: P.calls, cpu: P.cpu, frames: P.frames, n: P.counted };
      });
      const segs = [...new Set(r.gpu.flatMap((f) => Object.keys(f)))];
      const total = med(r.gpu.map((f) => Object.values(f).reduce((a, b) => a + b, 0)));
      console.log(
        `${(label || v.name).padEnd(9)} gpu ${total.toFixed(2)}ms (${segs.map((s) => `${s} ${med(r.gpu.map((f) => f[s] || 0)).toFixed(2)}`).join(', ')})  cpu ${med(r.cpu).toFixed(2)}ms  frame ${med(r.frames).toFixed(1)}ms  tris ${Object.entries(r.tris).map(([k, n]) => `${k} ${(n / r.n / 1e6).toFixed(2)}M/${Math.round(r.calls[k] / r.n)}`).filter((s) => !/ 0\.00M/.test(s)).join(', ')}`,
      );
      if (process.env.SHOTS) {
        // The same frames as pictures, to check that a faster version still looks the same.
        require('fs').mkdirSync(process.env.SHOTS, { recursive: true });
        await page.evaluate(() => { document.getElementById('photoBar').hidden = true; });
        await page.screenshot({ path: `${process.env.SHOTS}/${v.name}${label && '-' + label}.png` });
      }
      if (off) await page.evaluate(off);
    }
    await page.evaluate(() => { window.__perf.sync = false; });
    await page.keyboard.press('KeyP');
  }

  if (FLY) {
    await page.evaluate(() => {
      window.__mecha.startFlight('free');
      window.__perf.sync = true; // from here, so the wait below clears any queued frames
      document.querySelector('[data-act="autopilot"]').click();
    });
    await page.waitForTimeout(1000);
    await page.evaluate(() => { window.__perf.reset(); window.__perf.sync = window.__perf.on = true; });
    if (process.env.PROFILE) {
      await cdp.send('Profiler.enable');
      await cdp.send('Profiler.setSamplingInterval', { interval: 500 });
      await cdp.send('Profiler.start');
    }
    await page.waitForTimeout(FLY * 1000);
    if (process.env.PROFILE) {
      // Self time per function, so a hot spot in the game's own code stands out.
      const { profile } = await cdp.send('Profiler.stop');
      const self = {};
      const dt = profile.timeDeltas;
      const byId = new Map(profile.nodes.map((n) => [n.id, n]));
      profile.samples.forEach((id, i) => {
        const c = byId.get(id).callFrame;
        const k = `${c.functionName || '(anon)'}:${c.lineNumber + 1}`;
        self[k] = (self[k] || 0) + dt[i] / 1000;
      });
      const frames = await page.evaluate(() => window.__perf.frames.length);
      console.log('self ms per frame:', Object.entries(self).sort((a, b) => b[1] - a[1]).slice(0, 16).map(([k, v]) => `${k} ${(v / frames).toFixed(2)}`).join(', '));
    }
    const r = await page.evaluate(() => {
      const P = window.__perf;
      P.on = false;
      return { gpu: Object.values(P.gpu).map((f) => Object.values(f).reduce((a, b) => a + b, 0)), cpu: P.cpu, frames: P.frames };
    });
    const f = (a) => `median ${med(a).toFixed(1)}  p90 ${pct(a, 0.9).toFixed(1)}  p99 ${pct(a, 0.99).toFixed(1)}  max ${Math.max(...a).toFixed(0)}`;
    console.log(`tour ${FLY}s: ${r.frames.length} frames, ${(r.frames.length / FLY).toFixed(0)} fps`);
    console.log(`  frame ms  ${f(r.frames)}  over 33ms: ${r.frames.filter((x) => x > 33).length}`);
    // Hitches: when they happened, how long the frame took, and how much of it was the game's own code.
    let at = 0;
    const long = r.frames.map((x, i) => ({ t: (at += x) / 1000, x, cpu: r.cpu[i - 1] || 0 })).filter((h) => h.x > 33);
    if (long.length) console.log('  hitches   ' + long.slice(0, 8).map((h) => `${h.x.toFixed(0)}ms at ${h.t.toFixed(1)}s (cpu ${h.cpu.toFixed(0)})`).join(', '));
    console.log(`  cpu ms    ${f(r.cpu)}`);
    console.log(`  gpu ms    ${f(r.gpu)}`);
  }
  await browser.close();
})();
