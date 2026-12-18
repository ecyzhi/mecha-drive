# Mecha Drive

Fly a winged mech above a sea of clouds, between floating islands, through a giant stone halo and past a temple on a mountain peak. A 3D flight game that runs in the browser.

**Play:** https://ecyzhi.com/mecha-drive/

![Mecha Drive](public/cover.jpg)

Everything is generated in code: the mech, the islands, the clouds, the music and the sound effects. There are no model, texture or audio files.

## Features

- Granite peaks and distant mountain ranges rising out of a billowing 3D cloud sea
- Raymarched volumetric clouds (a rolling cloud sea and towering cumulus) with sun shafts, on Medium and above
- Free flight over a hand-placed archipelago with five landmarks: Cloud Temple, Halo Arch, Crystal Shelf, Cascade Steps and Sun Shrine
- Ring run: a timed course of 18 rings, with your best time saved
- Autopilot tour and a flight chart that flies you to any landmark
- Hangar with five paint schemes plus a custom armour colour
- Photo mode that saves a PNG
- Three skies (morning, high sun, golden hour) and four graphics levels with automatic resolution scaling
- Keyboard, mouse, gamepad and touch controls

## Controls

| Input | Action |
| --- | --- |
| Hold left mouse and drag | Steer |
| W / S | Pitch up / down |
| A / D | Bank left / right |
| Q / E | Yaw |
| Shift / Z | Throttle up / down |
| Space | Boost |
| X | Air brake |
| L | Land on the summit or island below (within 900 m) / take off |
| G | Autopilot tour |
| Tab | Flight chart |
| C | Change camera |
| B (hold) | Look back |
| Right drag, wheel | Orbit and zoom the camera |
| P | Photo mode |
| V | Hide HUD |
| T | Switch free flight / ring run |
| R | Restart |
| M / F | Sound / full screen |
| Esc | Menu |

## Tech stack

- [Three.js](https://threejs.org/) (WebGL 2) with custom GLSL shaders for the sky, volumetric clouds, light shafts, cloud puffs and waterfalls
- [Vite](https://vite.dev/) + TypeScript
- Web Audio API for wind, engine, boost, chimes and ambient music
- Deployed to GitHub Pages by GitHub Actions

## Run locally

```bash
npm install
npm run dev      # http://localhost:5173
npm run build    # outputs dist/
npm run preview  # serves dist/
```

## Deploying to GitHub Pages

The workflow in `.github/workflows/deploy.yml` builds the game and publishes `dist/` on every push to `main`.

Pages is set to **Source: GitHub Actions**, and the `github-pages` environment allows deployments from `main`.

## Project layout

```
src/
  core/    renderer helpers, input, camera rig, settings, noise
  world/   sky, volumetric clouds, peaks, islands, temple, bridges, landmarks, waterfalls, world layout
  mech/    the mech model, flight model, wingtip trails
  audio/   synthesised sound and music
  ui/      HUD, compass and maps
  modes/   ring run
```

The look is inspired by sea-of-clouds flight games; the world, mech, names and code here are original.

Working on the code? Start with [AGENTS.md](AGENTS.md).
