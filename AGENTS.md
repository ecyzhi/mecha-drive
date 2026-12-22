# AGENTS.md: handoff notes for Mecha Drive

Read this before changing anything. It covers what the project is, how it is built and shipped, how the code fits together, how to check your work, and what is left to do. For players' controls and features, see `README.md`.

## 1. What this is

- **Mecha Drive** is a browser 3D flight game. You pilot a winged mech above a golden sea of clouds, between granite peaks, floating islands, a temple on a mountain top, a giant stone halo and stone bridges.
- **Live:** https://ecyzhi.com/mecha-drive/. `https://ecyzhi.github.io/mecha-drive/` redirects there through the owner's custom domain.
- **Repo:** `ecyzhi/mecha-drive` (public). The default branch is `main`.
- **Almost everything is procedural.** Geometry, materials, shaders, music and sound effects are generated in code. The exceptions are the mech's sculpted body, `public/mech/mech.glb` (made locally with ComfyUI, see section 7), `public/cover.jpg` (a game screenshot for social previews), `public/favicon.svg` and `public/textures/rock.jpg` (the pillars' sandstone detail, generated with `tools/comfy/rock_texture.json` and made tileable with `tools/tile-texture.cjs`; the owner allowed it on 2026-12-22). The owner allowed generated assets for the mech on 2026-12-18; ask before adding other model or texture files.
- **Inspiration.** The look is inspired by a sea-of-clouds mech flight demo ("Longwind" / changfeng). Names, world, mech design and code here are original. Don't copy another game's assets, characters, names or levels.

## 2. Stack and commands

| Piece | Version / notes |
| --- | --- |
| Vite | 8.x (rolldown). `base: './'` so the build works under `/mecha-drive/`. |
| TypeScript | 7.x, `strict`, `noUnusedLocals`, `noUnusedParameters`. Unused private class fields fail the typecheck too. |
| three | 0.187 with `@types/three` 0.187. WebGL2 renderer, `three/examples/jsm` add-ons. |
| Audio | Web Audio API synthesis (`src/audio/audio.ts`). |

```bash
npm ci
npm run dev         # local dev server
npm run typecheck   # tsc --noEmit; must pass
npm run build       # vite build -> dist/
npx vite preview --port 4173 --strictPort   # serve dist/ for screenshot checks
```

The JS bundle is about 690 KB minified (about 180 KB gzip), mostly three.js. `chunkSizeWarningLimit` is raised in `vite.config.ts` on purpose.

## 3. Shipping

- `.github/workflows/deploy.yml` runs on every push to `main` (or a manual run). It does `npm ci`, then typecheck, build, and deploys `dist/` with `actions/deploy-pages`.
- Pages is set to **Source: GitHub Actions**. The `github-pages` environment allows deployments from `main`.
- **No CI runs on pull requests.** The only automatic check is the deploy after merge, so run typecheck, build and the screenshot check (section 6) yourself before opening a PR.
- **Working agreement with the owner:** work on a branch, open a PR, and the owner merges. Don't push to `main` directly unless the owner asks. After a merge, check the live site.

## 4. Code map

```
index.html            Canvas, loading screen, title menu, HUD, dialogs (hangar, settings, help), touch controls
src/main.ts           Renderer, post-processing chain, quality levels, UI wiring, game state, main loop
src/style.css         Glass UI with a gold accent

src/core/
  settings.ts         Saved settings (localStorage key 'mecha-drive.settings.v2'); default quality by device
  input.ts            Keyboard, mouse (virtual stick, orbit, zoom), gamepad, touch
  cameraRig.ts        Chase / far / close / cinematic / landed cameras, photo-mode orbit, speed-based FOV.
                      Smoothing is relative to the mech, so the chase stays 16 to 19 m behind at any speed
  grade.ts            Final colour grade pass (split tone, saturation, black point, S-curve, vignette)
  noise.ts            mulberry32 RNG, value noise, fbm, small math helpers

src/world/
  atmosphere.ts       Sky presets (dawn "Morning", day "High sun", dusk "Golden hour"), shared atmosphereUniforms, FOG_GLSL
  sky.ts              Sky dome shader: 3-stop gradient, sun disc and glow, high cloud layer
  volumetric.ts       3D cloud noise, CloudPass (raymarched clouds + depth-aware upsample), LightShaftPass
  clouds.ts           Mesh cloud sea, wisps and billboard puffs (Low quality; the mesh sea also sits under the volumetrics)
  karst.ts            Stone-forest pillars (jointed-column geometry, rock/moss shader over the rock texture, mist at the feet), chunked instanced forests
  mountains.ts        Distant ridge rings (the old granite peak builder is still here but unused)
  massif.ts           Mountain massifs: forested granite mountains 12 to 14.5 km out, one merged heightfield mesh
  island.ts           Floating islands (grassy top, rocky root), heightAt / rimRadius, scatter helper
  temple.ts           Cloud Temple: terraces with marble balustrades, red-roofed halls, retaining wall
  bridge.ts           Arched stone footbridges with rails and lanterns
  landmarks.ts        Lantern spire (pagoda), Halo Arch, crystals, ruins
  waterfall.ts        Scrolling waterfall ribbons
  merge.ts            mergeStatic: bakes a still set piece into one mesh per material (fewer draw calls)
  world.ts            World layout: tour route, temple, peaks, islands, bridges, trees, falls, landmarks, groundAt

src/mech/
  mech.ts             The mech: coded wings, thrusters, paints and animation, plus the coded body as a fallback (see section 7)
  mechModel.ts        Loads public/mech/mech.glb (skinned onto a small skeleton, feet and backpack reshaped), livery recolouring
  flight.ts           Arcade flight model, landing, collisions, bounds
  trail.ts            Wing-tip ribbon trails

src/ui/hud.ts         Compass, minimap, flight chart, landmark marker, toasts
src/modes/ringRun.ts  Ring run (18 rings along the route) and timer formatting
src/audio/audio.ts    Wind, engine, boost, ambient pads, chimes
tools/shots.cjs       Headless screenshot and geometry check (section 6)
tools/look.cjs        Real-GPU screenshots of fixed poses, plus frame timing (section 6)
tools/perf.cjs        GPU time per pass, CPU time, triangles, draw calls and hitches (section 6)
tools/turnaround.*    Dev-only page and script: the mech in front/side/back on grey, stacked under the concept sheet
tools/trace.cjs       Cuts the mech's outline out of a turnaround image (concept sheet) as a mask and per-row spans
tools/silhouette.cjs  Outline overlap score and overlay, concept vs our turnaround mask
tools/spans.cjs       Concept vs ours outline spans in metres per height, for sizing parts
tools/comfy/          ComfyUI workflows (local only): mech_turnaround / mech_4view make concept sheets;
                      pixal3d_mech_api.json turns a 4-view sheet into the textured 3D mech
tools/tile-texture.cjs Makes a generated image tileable and writes a JPEG (the pillars' rock texture)
tools/mech-asset.cjs  Converts the raw Pixal3D GLB into public/mech/mech.glb (JPEG textures, cyan cores, glow mask)
```

## 5. Rendering pipeline

**Renderer** (`main.ts`)
- `WebGLRenderer` with ACES filmic tone mapping and `PCFShadowMap` (three 0.187 removed `PCFSoftShadowMap`).
- `THREE.Timer` replaces `Clock`.
- Camera near 1, far 40000.

**Fog**
- The built-in `fog_fragment` chunk is patched to `1 - exp(-pow(depth*density, 1.35))`, the same curve as `FOG_GLSL`, so custom shaders and built-in materials match.

**Shared uniforms**
- `atmosphereUniforms` objects are spread into every custom material. Changing a value once (sky preset, time) updates all of them.

**Post-processing chain** (Medium, High, Ultra)
- The pass order is fixed:

  ```
  RenderPass -> CloudPass -> LightShaftPass -> UnrealBloomPass -> OutputPass -> grade
  ```

- The scene renders into a HalfFloat target with a **Float depth texture**.
- `CloudPass` raymarches the clouds into a low-res buffer, then composites them over the scene with a bilateral (depth-weighted) upsample. That keeps the mech and peak silhouettes sharp.
- The composite also writes a **visible-sky mask into alpha**. `LightShaftPass` uses that mask to blur sunlight through gaps.
- Tone mapping and colour space happen in `OutputPass`. Custom shaders include `<tonemapping_fragment>` and `<colorspace_fragment>`, but these are no-ops while rendering into a render target.
- The cloud composite replaces NaN or Inf scene pixels with black, and clamps scene colour to 4.0. Without that, bloom would smear one bad pixel (or a sun glint on the mech's clearcoat) across the whole frame.

**Low quality**
- Renders directly with `renderer.render`. No post-processing, no shadows. It uses the mesh cloud sea, wisps and puffs.

**Quality levels** (`CLOUD_QUALITY` and `applyQuality` in `main.ts`)

| Level | Cloud steps | Step growth | Cloud buffer scale | Shadows | Notes |
| --- | --- | --- | --- | --- | --- |
| low | none | | | off | mesh clouds, pixel ratio 0.7 |
| medium | 56 | 0.024 | 0.5 | 1024 | |
| high | 96 | 0.016 | 0.5 | 2048 | default on 8+ core desktops |
| ultra | 128 | 0.011 | 0.75 | 4096 | |

**Scenery detail** (`SCENERY_DETAIL` in `main.ts`, `world.setDetail`)
- Trees have three shapes and pillars three index buffers over the same vertices; `World.update` picks one by distance. Low draws 70% of the trees and switches sooner.
- The temple, bridges, arch and ruins go through `mergeStatic`, and the far pillars are merged into 12 sectors. Run new buildings through it too: draw calls are what slow phones down.
- Still scenery has `matrixAutoUpdate` off. If something in `world.group` should move, exclude it in `createWorld` as the altar and floating crystals are.

**Loading**
- `boot` compiles all shaders in parallel, then `warmUp` draws everything once behind the loading screen, so nothing compiles mid-flight. `prepareMesh` does the same for the mech GLBs before they are swapped in.

**Dynamic resolution** (`resolution` in `main.ts`)
- Lowers `resolutionScale` when FPS stays under 50 for 2 s, and raises it after 5 s over 58. It never returns to a level that was too slow, and stops if a cut didn't help (a capped display), because each change reallocates every buffer.
- With post-processing on, only the composer's buffers shrink. The canvas keeps its size, because reallocating it mid-flight showed blank frames.

**Volumetric clouds** (`volumetric.ts`)
- **Noise:** a tiling 64³ RG8 texture generated on the CPU at load. R is Perlin-Worley (shape) and G is Worley fbm (detail erosion).
- **Weather map:** where clouds form (sea height, coverage) is baked once into a 1024² texture covering 49 km (`weatherFrag`). Working it out from noise at every step cost 8 to 18 ms a frame. Change cloud placement there, not in `density`.
- Rays over the cloud sea stride by their height above it (`above`), so clear air is cheap.
- **Two layers:**
  - Cloud sea: from y = −140 up to a top that rolls between about 90 and 770 m, with billowing towers a few hundred metres across heaped between the pillars.
  - Cumulus: 1100 to 2200 m, sparse.
- **Lighting:**
  - 5-step light march toward the sun.
  - Henyey-Greenstein phase, a multi-scatter term and a powder term.
  - Ambient sky light that darkens toward the bottom of each layer.
  - Aerial perspective, and a fade beyond 15 km.
- A **clear bubble** around the camera (18 to 150 m) keeps the mech visible inside clouds.
- Step length grows with distance (`uMinStep`, `uStepK`). The jitter is static interleaved-gradient noise, with no temporal accumulation yet.

**Cost**
- RTX 4060 Ti, 1920x1080, High (`tools/perf.cjs`, December 2026): 4 to 5 ms of GPU time a frame, of which clouds are 1.2 to 2.9 and the scene with shadows 1 to 3.5. Before the weather map and scenery detail it was 14 to 23 ms.
- Re-measure with the same tool whenever you change a pass.

## 6. Checking your work

**Headless screenshots**
1. Build, then start `npx vite preview --port 4173`.
2. Run `node tools/shots.cjs shots high`. It writes title, chase and two mech close-ups, and prints the mech's triangle count. It exits non-zero on page errors or bad vertices.
3. Look at the images yourself. Typecheck passing says nothing about how the game looks.

**Real-GPU screenshots** (`tools/look.cjs`)
- Views `landed-temple` and `landed-island` press L and shoot the landed front view.
- `node tools/look.cjs <outDir> <url> <quality> <sky> [tweakJS]`, for example `node tools/look.cjs shots/v1 http://localhost:5173/ high day`.
- It launches Chromium on the real GPU (ANGLE D3D11), shoots the title, the chase camera and fixed poses (scenery, temple, mech close-ups), and prints the GPU name and the uncapped frame time.
- `VIEWS=chase,mech-back` limits the run to some views. The optional `tweakJS` runs in the page before the shots, which is how to A/B a change (`"window.__mecha.passes.bloom.enabled=false"`).
- On the full scene SwiftShader is too slow for `tools/shots.cjs` to finish loading; use `look.cjs` on a machine with a GPU.

The script needs Playwright and Chromium. Chromium runs WebGL2 on SwiftShader with `--use-angle=swiftshader --enable-unsafe-swiftshader --ignore-gpu-blocklist`.

**Mech turnaround** (`tools/turnaround.html`, `.ts`, `.cjs`)
- With the dev server running, `node tools/turnaround.cjs <outDir>` writes `turnaround.png` (front three-quarter, left profile, back on grey, with ambient occlusion), `flight.png` (the same in the flight pose), `mask.png` (our outline, white on black) and `compare.png` (the concept sheet on top, ours below).
- The concept sheet is not in the repo: ask the owner for `mech-concept-turnaround.png` and put it at `shots/refs/`.
- Judge mech changes on `compare.png`, with a fresh reviewer each round and no earlier scores to anchor on. Reviewers who score progress between rounds inflate the score.

**Outline score** (`tools/trace.cjs`, `tools/silhouette.cjs`, `tools/spans.cjs`)
- Use this before a reviewer: it is objective and cheap to rerun after every change.
- Once: `node tools/trace.cjs shots/refs/mech-concept-turnaround.png shots/trace/concept.json shots/trace/concept-mask.png` cuts the concept's outline out of the grey.
- Each round: `node tools/silhouette.cjs shots/trace/concept-mask.png <outDir>/mask.png <outDir>` lines each view up on the legs and prints the outline overlap (intersection over union) for the whole view, the legs and the rest, plus the total width of both outlines every 0.25 m. `overlay.png` shows white where they agree, red where only the concept is and blue where only ours is.
- To size a part: trace our mask too (`node tools/trace.cjs <outDir>/mask.png <outDir>/ours.json`), then `node tools/spans.cjs shots/trace/concept.json <outDir>/ours.json <view 0|1|2> <shift>` prints both outlines' spans in metres per height. Use the shift `silhouette.cjs` printed.
- The sheet is 62.5 px per metre with the ground at row 725. Its views are posed (knees lead, wings hang behind and lean back), so match the pose before blaming a part's size.
- Last scores (front, side, back): 72%, 72%, 74%. The front view turns the mech 0.7 rad, the best fit to the sheet. Fresh reviewers scored 5/10 at 63%, 69%, 72% and 6/10 at 70%, 70%, 73%, so the remaining gap is mostly part shapes and finish, not outline. They started at 53%, 56%, 69%. The wings, the front view's stance and the head crest are the largest remaining mismatches.

**Debug hooks:** `window.__mecha = { flight, world, rig, startFlight, state(), passes: { cloudPass, shaftPass, bloom }, camera, mech }`.
- A/B a pass: `__mecha.passes.cloudPass.enabled = false`.
- Pose the mech: set `__mecha.flight.position` and `.quaternion`, then press **P** (photo mode). That freezes the simulation, so every A/B shot shows the same frame.
- Settings live in `localStorage['mecha-drive.settings.v2']`. Set `quality` and `sky` before load with `page.addInitScript`.

**Performance** (`tools/perf.cjs`)
- `node tools/perf.cjs <url> <quality|default> <pc|phone> [tweakJS]` times fixed poses and an autopilot tour. `phone` is an iPhone-sized touch screen with the CPU slowed 4x; the GPU is still this PC's, so compare versions, not devices.
- `POSES=start,temple`, `FLY=6` (seconds), `SHOTS=dir` (same frames as pictures), `PROFILE=1` (hottest functions), `AB='{"name":["JS on","JS off"]}'` (cost of one part).
- Always compare `SHOTS` from before and after: a faster frame that looks different is not a win.

**Performance on real GPUs, by hand**
- Don't trust FPS from a background or hidden tab. Browsers throttle it to about 30 to 35 FPS, and dynamic resolution then shrinks the buffers.
- Measure GPU time instead:
  1. Wrap `window.requestAnimationFrame`.
  2. Bracket each frame with `EXT_disjoint_timer_query_webgl2` (`TIME_ELAPSED_EXT`).
  3. Compare with and without a pass.
- The sandbox that built this could not reach the live site. Checks ran in the owner's desktop browser.

## 7. The mech (`src/mech/mech.ts`, `src/mech/mechModel.ts`)

**Sculpted body.** The body, arms, legs and head are a textured mesh, `public/mech/mech.glb` (60K triangles, about 4 MB). The wings, thrusters, flames, energy sheets and underglow stay coded. Until the GLB loads, or if it fails, the coded body (`shell`) shows instead. `Mech.ready` resolves once the swap is done; `tools/turnaround.ts` awaits it.

How the GLB was made, all on the owner's PC (RTX 4060 Ti):
1. `tools/comfy/qwen21_edit.json` (Qwen Image 2.1 Edit, already installed), then `tools/comfy/qwen21_refine.json` on its output, takes the owner's concept sheet (`mech-concept-turnaround.png`, not in the repo) and redraws it without wings as straight front, left-profile and back views (seed 1234, 1536x768 out). This keeps the concept's own design; text-to-image sheets (`mech_4view.json`, z_image_turbo) kept inventing high heels, skirts and horns.
2. The three figures are scaled by 4/3 and laid out on a 4096x1024 sheet as front, left, back, right (right = left mirrored), 1024 px per view, figure about 880 px tall. Put it in ComfyUI's input folder (on the owner's install `ComfyUI-Shared/input`) as `mech-4view-sheet-v3.png`.
3. `tools/comfy/pixal3d_mech_api.json` (Pixal3D multi-view, TRELLIS.2 decoders; about 8.7 GB of models) builds the textured mesh, decimated to 60K faces with 2K baked textures. It is API format on purpose: comfy-cli's conversion of the UI template drops the `ImageCropV2` crop boxes and feeds the default 512 px corner crop for all four views.
4. `node tools/mech-asset.cjs <raw.glb> public/mech/mech.glb` re-encodes the textures as JPEG, lifts the navy, turns green or pink glows cyan (pink is painted navy) and bakes an emissive mask for the core and eyes. It also maps each texel to its place on the body (from the triangles in UV space) to paint stray glow on the helmet back to pearl, draw a single gold line diagonally down the upper shin from the outer side under the knee (zone 3), rim the lower edges of the white shoulder plates in gold where their surface turns under (normals tipping down, also zone 3; a wider band scored lower, as blotches), paint each foot's instep and upper pearl (zone 6) over a navy side panel above the sole (zone 7), and turn the heel block charcoal (zone 8, plus zone 9 for the navy band at its top, which shares heights with the white guard rim, so only navy texels change); the toe cap and sole stay dark. The zone map is 2048 square, the texture's own size, so painted edges don't sawtooth. `zoneAt` gets the surface normal too; the zones are in `zoneAt`, in source units, so re-measure them if the GLB is regenerated.

**Wings are coded.** A sculpted wing pair (`wings.glb`, made the same way) was tried and dropped on 2026-12-22: its blades read as streaky, broad panels. `buildWing` makes each blade from thin extruded plates (0.1 m): a straight navy wedge, widest at the root (1.3 m) and tapering evenly into a short gold cap, with its top rising 0.45 m past the root into a gold-edged point. Gold runs along the top and the upper 45% of the leading edge only, with one short gold slash inset a third of the way down, and a small dark clamp sits on the inner root edge; that is the concept's trim. The inner blade has no gold edge, or it shows between the two in flight. The two blades a side (lengths 6.1 and 5.35, `folded` 1.37 for both, twist 0.75) stack almost flush so they read as one blade with a darker inner layer; reviewers marked fanned-out pairs down as "two blades". The mounts sit at Y(8.45), z 1.35, x = ±1.32 with a folded sweep of −0.33, so the tops rise behind the pauldrons, the blades splay about 25° from vertical and lean back about 15° in profile. The mounts sit 0.6 m off the backpack, so a dark arm runs out from each side of it to a pin at the mount (baked with the core in `useModel`); without them sky shows between wing and body in flight. The wing navy is the paint's navy mixed 22% toward a slate grey, as the concept's wings are softer than its chest; warm paints (Ivory, Ember) skip the mix, which turned their wings pink. `skinWings` then draws every blade of both wings as one skinned mesh per material: each part's mesh is swapped for a bone with its transform, so the animation is unchanged. The skinned meshes get their own copies of the materials (`skinMats`, kept in step by `setPaint`), because one material drawn both skinned and unskinned makes three.js look its program up on every draw, which cost about 2 FPS on the phone test. The thin trim casts no shadow (`userData.noShadow`). In `useModel` the ring core, chevron and thruster bells are merged by material too; the flames stay apart because they scale every frame. Judge wing changes on a wing-only crop of the concept and our turnaround side by side (a fresh reviewer each round): this design went from 4/10 to 5 to 6/10 that way, while the outline overlap fell to 64%, 58% and 67% (front, side, back), so overlap is no guide for the wings.

**Reshaping the sculpt at load.** `shapeFeet` makes each heel a chunky wedge (narrowed 30% toward the ground, half again as deep front to back, raked back), draws the toe to a point around each foot's own heel and toe line, and flares each ankle guard up to 28% wider at its bottom rim so it overhangs the heel, as on the concept. The heel, sole and toe are skinned rigidly to the foot bone (below source y −0.42 to −0.437), like the helmet on the head bone; bent half with the shin, the heel folded into a blade in flight. In flight the toes point along the legs, as in the owner's flight reference; turning them further back made blunt blocks from the chase camera. Feet-only reviews went from 4/10 to 5.5; reviewers still ask for a clean guard rim with a gold tab and bolt, a faceted heel and a glossier, cleaner shin. `addConceptDetails` adds what the sculpt lacks: two thin gold horns rising from the brow between the sculpt's white ones, and a round white horn (0.3 m base radius, 1.5 m, with a rounded buried end so no flat base shows) carrying on outward from each pauldron about 25 degrees above level, set out far enough to show past the wing blades from behind, and a wide white band closing the end of each forearm (squared off, so the forearm's corners don't poke through), gold on its inner side turned a little toward the back, on the elbow bones, all drawn as one skinned mesh per material on the sculpt's own bones (`skinDetails`, rigid weights, like the wings' `skinWings`), so they cost four draw calls; add new coded parts on the sculpt through `addMat` or `detail` so they join them. The back core's outer rim is grey metal, as on the concept; gold stays on the chevron below it. The head tilts back about 1.1 rad in flight, so anything rising from the crown or the back of the helmet passes through the backpack; keep head parts at the front. For the concept's proportions the sculpt's head bone is raised 0.25 m at load (the neck below the rigid head stretches) and scaled 0.84 across and 0.9 up and deep, and the hips splay the legs 0.04 rad further out than the coded pose, to the concept's stance. Proportion reviews went 5.4 → 6.5/10 with the splay and the smaller head; a narrower head scored 5.5 against 5.2. Lifting the knees 0.3 m scored lower (the joint already sits at the concept's 3.6 m), so it was dropped. Waist and skirt reshaping at load were tried and scored lower: narrowing the waist opens a gap under the backpack, and squashing the skirt tears the inner plates through the thighs. Pulling the arms in also scored lower; from behind they already match the concept's. A shorter skirt needs a regenerated body. The sculpt's head bone follows the coded head at 0.8 of its tilt, which keeps the helmet and horns clear of the backpack and wing arms. `shapeBack` flattens the backpack (z beyond −0.06 in source units, by 0.6). The coded ring core sits on it at 0.68 scale with thin cyan rings, and a navy chevron with a gold rim goes under it. `tools/mech-asset.cjs` paints the backpack face dark metal (zone 4, so its baked glow doesn't ring the coded core) and the white plates on the shoulder blades navy (zone 5). A zone texel painted only from a triangle's margin never overwrites another piece's zone, so the paint stays on its own piece of the texture.

**The helmet.** The sculpt keeps its whole head, skinned rigidly to the head bone above source y 0.372 to 0.395 (in `loadMechModel`), so the helmet and its white horns no longer bend with the body in flight. `addHelmetShell` lays a smooth pearl shell (`HELMET` at the top of `mech.ts`, in metres from the neck: a sphere whose back half stretches, narrows and rises into a point) over the sculpt's blocky back of the head, with a smaller navy shell under its rear and a gold ear disc with a domed grey centre each side. A dropped-head variant with a fully coded helmet, a gold V and crown rods was tried and rejected: the sculpt's face came loose at the cut and the concept has no rods. Fresh head-only reviewers scored this shell 5/10 against 3 for the bare sculpt and 4 for a version with a larger navy cap; they still want a cleaner face, a narrower, more faceted helmet and the concept's gold V crest.

`mechModel.ts` scales the mesh to 10 m, turns it to face −Z, and skins it by nearest bone segment (torso, head, shoulders, elbows, hips, knees, feet). The joint positions in source-mesh units are in `J` at the top; if the GLB is regenerated, re-measure them (slice the mesh by height). `Mech.update` still animates the coded joints; `poseModel` copies each joint's offset from the coded standing pose onto the bones, since the sculpt already stands. Paints recolour the texture's white, navy and gold through a shader hook, relative to the Seraph colours.

**Coded body (fallback).**

**Public API**, used by `main.ts`. Keep it stable:
- `Mech`: `root`, `body`, `trailAnchors`, `setPaint(paint)`, `update(dt, MechState)`.
- `PAINTS`: Seraph, Verdant Ronin, Ivory Lancer, Midnight Gold, Ember Hawk.
- `MechState`: `{ throttle, boost, speed, rollRate, pitchRate, landed }`.

**Frames**
- Standing, `body` faces −Z with +Y up.
- In flight, `body.rotation.x` is about −1.35 to −1.47. The back (+Z) then faces the sky and the head points forward.
- The wings live in the body frame, in its back plane. In flight that plane is horizontal.

**Design.** It follows the owner's concept turnaround (ask the owner for it; see section 6):
- About 10 m tall: small head, navy faceted chest with gold vents and a gold V collar, narrow dark waist, long legs.
- Pearl-white armour plates over a dark frame, with gaps between plates.
- Pauldrons: a rounded deltoid shell with a gold rim under a faceted wedge lofted outward from the collar that rises to a point, plus a gold-edged fin swept up, out and back. They sit below the helmet so it shows in profile.
- White helmet swept back to a point over navy, with cyan eyes, gold ear discs, two long white horns sweeping back and two thin gold horns on the brow.
- Thighs full at the top, a narrow knee with a dark joint disc, a shin widest just under the knee that tapers and then flares into an ankle guard, and feet that slope down from a raised charcoal heel block to a pointed dark toe cap, with a white instep over a navy side panel.
- Back: a raised metal housing with a cyan ring core, a gold chevron, two thrusters, navy wing-root housings on the shoulder blades and a white tail plate between the hips.
- Wings: one tapering navy wedge a side (two stacked blades) with a gold-edged pointed top, a gold tip and gold on the upper leading edge, rising behind each pauldron. Each blade trails a cyan energy sheet (`energyBlade`) in flight. Folded they hang down and out behind the back with the tips leaning back (broad from behind, a narrow diagonal from the side); open they fan flat.
- Standing pose: thighs a little forward and shins back so the knees lead, toes turned out.
- Flight pose: legs trailing, knees bent, toes pointed back, arms tucked.

**Ground heights.** The body is modelled in ground heights: `Y(g) = g - LIFT` with `LIFT = 6.35`, and the body rises by `LIFT` when landed so the feet touch the ground.

**Building blocks** (`src/mech/loft.ts` and helpers in `mech.ts`)
- `loftGeometry(sections)`: a smooth part lofted through superellipse cross-sections running up +y (`Section`: `y, w, d, n, x, z, front, back, ridge, ridgeBack, outer`). Sections must ascend in y or the winding flips.
- `plateGeometry(sections)` via `armour(...)`: a curved armour plate with thickness, covering an angle range of the loft. Angles: 0 = +x (outer), 90 = +z (back), 180 = −x, 270 = −z (front); keep `a1 > a0`. Build `arc(sections, ys, a0[], a1[], grow)` to pick the rows, and include the y of every bulge in `ys`, or the dark frame pokes through between rows.
- Limbs are a dark frame loft (`scaled(sections, 0.84)`) with 2 or 3 armour plates over it.
- `facet(mesh)` creases normals for hard-edged panels (chest, pauldrons); use it with a low `radial` count.
- `band` (a ring hugging a loft) and `surfaceLine` (a gold line laid on a loft's front or back) for trim.
- `plate`, `rimmed`, `lathe`, `joint`, `thruster`, `at` and `mirror` as before: extruded outlines, gold-edged plates, turned parts, dark joint discs, nozzles with animated flames, placement, and a mirrored group for the left side.

**Gotchas**
- Rotations aren't mirrored by a negative scale on the same object. Animated limbs use an unmirrored pivot (rotated by `update`) with a `mirror()` child holding the geometry. Wings use `mount` (scaled) → `sweep` → `pivot` → per-blade pivot and twist.
- Keep clearcoat low (about 0.1). At 1.0 the sun glints on the pearl when it is backlit and bloom turns the mech into a glare.
- Every `Mesh` casts shadows except flames and energy blades.
- Tens of thousands of triangles. Watch this if you add parts: shadows double the cost.

**Animation** (`update`)
- Flames scale with thrust.
- Wing spread eases between folded, open and boost. Blade angles interpolate between per-blade `folded` and `open` values; the sweep and twist ease from the folded hang to flat.
- Energy sheets and the underglow light fade out when landed.
- Body lean and bob; the head counter-pitches in flight.
- Legs: the hip trails, the knee bends and the toes point back in flight. Arms tuck.

## 8. World layout (`src/world/world.ts`)

Units are metres. Y is up and the start faces north (−Z).

**Flight**
- **Start:** (0, 430, 1500), heading north toward the temple.
- **Tour route:** a closed Catmull-Rom loop through 14 points (`ROUTE_POINTS`). It is used by attract mode, autopilot and the ring run.
- **Limits** (`flight.ts`):
  - Cloud floor at y = 20, which pushes you up.
  - Soft ceiling at 2600.
  - Boundary at 9000 m from the origin, which turns you back.
  - Landing: press **L** (or the HUD's Land button, lit when there is ground in reach) within 900 m above a summit or island. The mech glides down and settles (`approaching`, then `landed`); flying low and slow onto the ground also lands. Landed, the camera swings to a front three-quarter view (`rig.landed`). L, Space, Shift or pulling up takes off.

**Scenery**
- **Temple summit:**
  - A flat-topped pillar at (0, −600), 620 m high, radius 235.
  - The temple faces south. Its front terrace sits on the south rim (`rimRadius(π/2)`); past the rim, the 32 m retaining wall's foot shows as a slab floating over the drop. The group is scaled 1.3. A waterfall pours off the west side.
- **Stone forest** (`karst.ts`): pillars are rings of upright slabs (columnar jointing) with their own taper and stretched cross-section, pale buff stone with greenery on tops and ledges; the bridged summits east of the temple, a ring of massive pillars, up to 30 random clusters of 3 to 9 pillars capped below the tour route, and 110 low-detail pillars at 9.8 to 16.3 km. Pillar feet start at y = −420 and fade into mist under the cloud sea.
- **Bridges** link the temple to the first bridged summit and the summits to each other.
- **Forests:** trees cover every summit, some cling to cliff faces, and courtyard trees come from `createTemple().trees`. They are one chunked instanced forest (`createForest`).
- **Landmark islands:**
  - Halo Arch: (−2400, 560, −2600), between two western islands.
  - Crystal Shelf: (2600, −2200).
  - Cascade Steps: three islands near (−2800, 750), with waterfalls.
  - Sun Shrine: (2400, 1650).
- **Random scenery** uses a fixed seed (1337): pillar clusters and 12 scattered islands that avoid the route, the landmarks and each other.
- **Mountains:** seven forested granite massifs (`massif.ts`, seed 777) 12 to 14.5 km out, 3 to 5 km tall, and a coarser back range of nine larger ones 17.5 to 21 km out that fades blue. All are one mesh of about 177K triangles, drawn at every quality; far pillars inside a near massif's footprint are skipped.
- **Background:** distant ridge rings at radius 20 and 26 km.

**Collision**
- `groundAt` and `Peak.radiusAt` / `summitAt` drive landing and collision. Peaks push the mech out sideways, and island undersides block it.
- **Bridges, the temple and landmarks have no collision.**

**Changing the layout**
- Adding islands before the random placement changes which random peaks and islands appear, because placement avoids existing islands.
- Add new set pieces after the random placement, or check the result visually.

## 9. Known gaps and good next steps

1. **Mech fidelity.** The body is a sculpted GLB and the wings are coded (section 7). Its heels are high in the sculpt and tapered at load (`shapeFeet`); the helmet crest is thicker than the concept's, and the dark paints (Midnight Gold, Ember Hawk) leave white patches on the calves, thighs and forearms. Small shape fixes can be made at load; regenerate the sheet for bigger design changes.
2. **Cloud noise at half resolution.** Static jitter shows as very faint grain on cloud edges. The clouds are now cheap enough to try more steps or a larger buffer before temporal accumulation.
3. **Bridges have no collision**, and the temple and landmarks don't either. You can fly through them.
4. **Islands still use flat-shaded vertex colours.** The granite peaks already use per-pixel shading. Islands and grass could get the same treatment: grass colour noise, rock strata on the undersides, wind-blown grass cards on the tops.
5. **Mobile and low-end GPUs are untested on real devices.** Touch controls exist. Check that Low quality stays near 60 FPS; if it does, its 0.7 pixel ratio can go up, because phones look blurry.
6. Possible additions the owner has shown interest in: stronger golden-hour mood (warmer key light, god rays through peaks), and more of the key-art composition (more bridges and terraces around the temple).
7. **Title screen.** The mech is small and far away; frame it larger, beside the logo.
8. **Loading time.** About 4 s on the owner's PC, mostly shader compiling and building the pillars on the main thread. The mountains are already built after the title shows (`world.buildDeferred`), and boot waits up to 4 s for the rock texture. The pillar geometry could move to a worker.

## 10. Conventions

- Keep `npm run typecheck` and `npm run build` green. Look at screenshots before you say something looks right.
- Keep randomness seeded (`mulberry32`) so the world is the same for every player.
- Prefer instancing (`InstancedMesh`) for anything repeated: trees, bridge parts, crystals, puffs.
- New custom shaders should spread `atmosphereUniforms` and apply `FOG_GLSL`, so they follow the sky presets and fog.
- Write commit messages that say what changed for the player and why. Don't commit `dist/` or `shots/`; both are ignored.

## 11. Sculta (headless 3D modeling)

Sculta 0.4.7 is set up for agents working in this repo, through the npm WASM build (no install, needs Node 18+):

- **MCP server:** `.mcp.json` registers `sculta` (`npx -y -p sculta-3d@0.4.7 sculta-mcp`), and `.claude/settings.json` enables it so Claude Code picks it up without a prompt. Its 4 tools are `eval`, `inspect`, `tx` and `export`.
- **CLI:** `npm run sculta -- eval --strict --out sculta-out/part.glb --render sculta-out/part.png < part.sculta`. `sculta-out/` is gitignored.
- **Skill:** `.claude/skills/sculta/SKILL.md` has the Sculta-Pipe language reference and recipes.
- **Units:** keep Sculta's default metres, which match the Three.js scene. Sculta is Z-up; `.glb` exports follow glTF's Y-up.
- Always model with `--strict` (`strict: true` over MCP) and check `WT=ok NM=0` before using a mesh.
- To bump the version, change `0.4.7` in both `.mcp.json` and the `sculta` script in `package.json`.
