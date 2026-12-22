// Turns the raw Pixal3D GLB from ComfyUI into the game's mech asset (public/mech/mech.glb):
// drops tangents, uses 16-bit indices, re-encodes the textures as JPEG, recolours the chest and
// back cores (the model paints them pink and green) to cyan and bakes an emissive mask for the
// cores and eyes. Usage: node tools/mech-asset.cjs <raw.glb> <out.glb>
const fs = require('fs');
const { chromium } = require('playwright');
const [, , src, out] = process.argv;

function readGlb(buf) {
  const jl = buf.readUInt32LE(12);
  const json = JSON.parse(buf.slice(20, 20 + jl).toString());
  const bl = buf.readUInt32LE(20 + jl);
  const bin = buf.slice(28 + jl, 28 + jl + bl);
  return { json, bin };
}
function view(j, bin, ai) {
  const a = j.accessors[ai], v = j.bufferViews[a.bufferView];
  const off = (v.byteOffset || 0) + (a.byteOffset || 0);
  const comps = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 }[a.type];
  const T = { 5126: Float32Array, 5125: Uint32Array, 5123: Uint16Array }[a.componentType];
  return new T(bin.buffer.slice(bin.byteOffset + off, bin.byteOffset + off + a.count * comps * T.BYTES_PER_ELEMENT));
}
function imageBytes(j, bin, i) {
  const v = j.bufferViews[j.images[i].bufferView];
  return bin.slice(v.byteOffset || 0, (v.byteOffset || 0) + v.byteLength);
}

(async () => {
  const { json: j, bin } = readGlb(fs.readFileSync(src));
  const prim = j.meshes[0].primitives[0];
  const mat = j.materials[0];
  const pos = view(j, bin, prim.attributes.POSITION);
  const nrm = view(j, bin, prim.attributes.NORMAL);
  const uv = view(j, bin, prim.attributes.TEXCOORD_0);
  const idx32 = view(j, bin, prim.indices);
  const count = pos.length / 3;
  const idx = count < 65536 ? Uint16Array.from(idx32) : idx32;

  const texOf = (info) => j.textures[info.index].source;
  const baseI = texOf(mat.pbrMetallicRoughness.baseColorTexture);
  const ormI = texOf(mat.pbrMetallicRoughness.metallicRoughnessTexture);
  const nrmI = texOf(mat.normalTexture);

  const b = await chromium.launch();
  const p = await b.newPage();
  const enc = (png, mode, q, size) =>
    p.evaluate(
      async ({ data, mode, q, size }) => {
        const img = new Image();
        img.src = 'data:image/png;base64,' + data;
        await img.decode();
        const c = document.createElement('canvas');
        c.width = c.height = img.width;
        const g = c.getContext('2d', { willReadFrequently: true });
        g.drawImage(img, 0, 0);
        const d = g.getImageData(0, 0, c.width, c.height);
        const px = d.data;
        const mask = new Uint8ClampedArray(px.length);
        if (mode !== 'plain') {
          for (let i = 0; i < px.length; i += 4) {
            const r = px[i] / 255, gg = px[i + 1] / 255, bb = px[i + 2] / 255;
            const mx = Math.max(r, gg, bb), mn = Math.min(r, gg, bb), dlt = mx - mn;
            const s = mx ? dlt / mx : 0;
            let h = 0;
            if (dlt) h = mx === r ? ((gg - bb) / dlt) % 6 : mx === gg ? (bb - r) / dlt + 2 : (r - gg) / dlt + 4;
            h = (h * 60 + 360) % 360;
            // From 65: yellow-green bleeds round the core too (gold trim sits near 40).
            const green = h > 65 && h < 170 && s > 0.35 && mx > 0.25;
            const pink = h > 290 && h < 345 && s > 0.18 && mx > 0.35;
            const cyan = h >= 170 && h < 205 && s > 0.45 && mx > 0.45;
            if (green) {
              // The back core: keep the shading, swap the hue to the cyan glow.
              const v = Math.min(1, mx * 1.05);
              px[i] = v * 0.16 * 255; px[i + 1] = v * 0.86 * 255; px[i + 2] = v * 0.95 * 255;
            }
            if (pink) {
              // The chest gem is not in the concept: paint it over in the chest navy.
              const v = 0.35 + mx * 0.3;
              px[i] = v * 0.17 * 255; px[i + 1] = v * 0.24 * 255; px[i + 2] = v * 0.55 * 255;
            }
            const navy = !green && !pink && h > 205 && h < 290 && s > 0.3 && bb > r + 0.05;
            if (navy) {
              // The sculpt's navy reads near black in game light; lift it toward the concept's.
              const k = Math.min(1.3, 0.3 / Math.max(mx, 0.05));
              const kk = Math.max(1, k);
              // Pin the hue to the concept's navy: some bakes drift violet.
              const v = Math.min(1, mx * kk);
              px[i] = v * 0.42 * 255; px[i + 1] = v * 0.54 * 255; px[i + 2] = v * 255;
            }
            if (!green && !pink && !navy && !cyan && s < 0.14 && mx > 0.42) {
              // Pearl armour: the bake leaves grey blotches on the white plates. Pull mid greys
              // up toward an even pearl, fading in from 0.42 so the dark frame stays dark.
              const f = Math.min(1, (mx - 0.42) / 0.16);
              const target = 0.86 + (mx - 0.86) * 0.35;
              const k = 1 + ((target / mx) - 1) * f;
              px[i] = Math.min(255, px[i] * k); px[i + 1] = Math.min(255, px[i + 1] * k); px[i + 2] = Math.min(255, px[i + 2] * k);
            }
            if (green || cyan) {
              const e = Math.min(255, mx * 255 * 1.1);
              mask[i] = mask[i + 1] = mask[i + 2] = e;
            }
            mask[i + 3] = 255;
          }
        }
        const out = (arr, w) => {
          const cc = document.createElement('canvas');
          cc.width = cc.height = w;
          const t = document.createElement('canvas');
          t.width = t.height = c.width;
          t.getContext('2d').putImageData(new ImageData(arr, c.width, c.height), 0, 0);
          cc.getContext('2d').drawImage(t, 0, 0, w, w);
          return cc.toDataURL('image/jpeg', q).split(',')[1];
        };
        return { img: out(px, size), mask: mode === 'plain' ? null : out(mask, 1024) };
      },
      { data: png.toString('base64'), mode, q, size },
    );
  const base = await enc(imageBytes(j, bin, baseI), 'cores', 0.9, 2048);
  const orm = await enc(imageBytes(j, bin, ormI), 'plain', 0.9, 1024);
  const nm = await enc(imageBytes(j, bin, nrmI), 'plain', 0.93, 2048);
  await b.close();

  // Assemble a fresh GLB.
  const parts = [];
  let off = 0;
  const views = [];
  const add = (buf, target) => {
    const pad = (4 - (off % 4)) % 4;
    if (pad) { parts.push(Buffer.alloc(pad)); off += pad; }
    views.push({ buffer: 0, byteOffset: off, byteLength: buf.length, ...(target ? { target } : {}) });
    parts.push(buf); off += buf.length;
    return views.length - 1;
  };
  const B = (ta) => Buffer.from(ta.buffer, ta.byteOffset, ta.byteLength);
  const bbox = (arr) => {
    const mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < arr.length; i += 3) for (let k = 0; k < 3; k++) { mn[k] = Math.min(mn[k], arr[i + k]); mx[k] = Math.max(mx[k], arr[i + k]); }
    return { min: mn, max: mx };
  };
  const accessors = [
    { bufferView: add(B(pos), 34962), componentType: 5126, count, type: 'VEC3', ...bbox(pos) },
    { bufferView: add(B(nrm), 34962), componentType: 5126, count, type: 'VEC3' },
    { bufferView: add(B(uv), 34962), componentType: 5126, count, type: 'VEC2' },
    { bufferView: add(B(idx), 34963), componentType: idx instanceof Uint16Array ? 5123 : 5125, count: idx.length, type: 'SCALAR' },
  ];
  const imgs = [base.img, orm.img, nm.img, base.mask].map((s) => ({ bufferView: add(Buffer.from(s, 'base64')), mimeType: 'image/jpeg' }));
  const gl = {
    asset: { version: '2.0', generator: 'mecha-drive tools/mech-asset.cjs' },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0, name: 'mech' }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0, NORMAL: 1, TEXCOORD_0: 2 }, indices: 3, material: 0 }] }],
    materials: [{
      pbrMetallicRoughness: { baseColorTexture: { index: 0 }, metallicRoughnessTexture: { index: 1 }, metallicFactor: 1, roughnessFactor: 1 },
      occlusionTexture: { index: 1 },
      normalTexture: { index: 2 },
      emissiveTexture: { index: 3 },
      emissiveFactor: [1, 1, 1],
    }],
    samplers: [{ magFilter: 9729, minFilter: 9987, wrapS: 33071, wrapT: 33071 }],
    textures: [0, 1, 2, 3].map((s) => ({ source: s, sampler: 0 })),
    images: imgs,
    accessors,
    bufferViews: views,
    buffers: [{ byteLength: off }],
  };
  const binBuf = Buffer.concat(parts);
  const binPad = Buffer.concat([binBuf, Buffer.alloc((4 - (binBuf.length % 4)) % 4)]);
  let js = Buffer.from(JSON.stringify(gl));
  js = Buffer.concat([js, Buffer.alloc((4 - (js.length % 4)) % 4, 0x20)]);
  const header = Buffer.alloc(12);
  header.writeUInt32LE(0x46546c67, 0); header.writeUInt32LE(2, 4);
  header.writeUInt32LE(12 + 8 + js.length + 8 + binPad.length, 8);
  const ch = (len, type) => { const h = Buffer.alloc(8); h.writeUInt32LE(len, 0); h.writeUInt32LE(type, 4); return h; };
  fs.writeFileSync(out, Buffer.concat([header, ch(js.length, 0x4e4f534a), js, ch(binPad.length, 0x004e4942), binPad]));
  console.log(`${out}: ${count} vertices, ${idx.length / 3} triangles, ${(fs.statSync(out).size / 1e6).toFixed(2)} MB`);
})();
