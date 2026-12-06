# Commuter variety

Baseline `c0d016f` from `main`.

| Appearance | Before | After |
| --- | --- | --- |
| Standing height | Archetype and build bands bounded by 0.345–0.415 world units | 0.92–1.08× nominal height of 0.380 units, or 0.3496–0.4104 before hair and headwear |
| Shoulder and hip width | Archetype and gender profiles | Independent per-person 0.90–1.10× width multiplier |
| Skin | 6 palette tones | 9 palette tones |
| Clothing | Archetype palettes, with some matched tops and trousers | Separate seeded picks for top, bottom, and shoes. Brighter tops have a 4.5% chance |
| Hair | Archetype-specific styles and headgear | 4 commuter silhouettes and 6 hair colours |
| Accessories | Role- and archetype-driven props | A 40% chance of an optional backpack, shoulder bag, coat, or hat. Existing props and staff uniforms retain their roles |

The new appearance draws use a separate stream keyed by the crowd seed and citizen ID. The hero rigs keep their original animation dimensions and apply the visual scale outside the bones. The background crowd continues to use seven instanced mesh batches. Four shared materials handle the base figure, hair, torso, and footwear.

Trim and fabric on the same varied commuter bone share one matte draw. This keeps the accessory shapes and colours while giving small ties, clips, and other trim the same painted finish as the surrounding figure.

## Render performance

Measured at the same 18.45-second Normal Service snapshot on Intel UHD 630 using Chromium and ANGLE D3D11. Both builds used the shipped High setting with a 1280 × 720 viewport and a fixed internal scale of 0.65.

The benchmark alternated between builds, collected four 65-frame windows per view for each build, and verified matching citizen IDs, modes, positions, and LOD assignments. Each sample had 113 active pedestrians.

| View | Draw calls before → after | Typical FPS before → after | Window throughput before → after |
| --- | ---: | ---: | ---: |
| Signature Macro | 477 → 435 | 24.0 → 23.9 | 24.5 → 17.7 |
| Interior Overview | 659 → 659 | 30.0 → 29.9 | 31.8 → 27.1 |

Typical FPS comes from the median frame interval. Window throughput counts all frames and includes stalls, then takes the median across the four windows. Throughput varied widely, especially in the first macro windows. Typical FPS held within 0.1 FPS and draw calls stayed flat or dropped. The lower throughput in this run leaves strict frame-rate parity unverified.

### Macro startup precompile follow-up

Startup now waits for Three.js to compile the real crowd hierarchy against the HDR scene for both overview and macro lighting. That includes hidden LOD meshes and geometry with merged accessories. Chromium reported both lighting variants of the instanced hair, torso, and shoe programs before the first animation frame. Geometry buffers still upload on their first draw.

The follow-up kept the same High settings, camera, render scale, 18.45-second simulation state, and 113 active pedestrians. It alternated three builds in balanced order for six 65-frame windows per build. Median and p95 are calculated across all 390 browser frame intervals per build after a 25-frame settle in each window.

| Signature Macro build | Draw calls | Median frame time | p95 frame time |
| --- | ---: | ---: | ---: |
| Old main (`c0d016f`) | 477 | 50.1 ms | 317.0 ms |
| Commuter variety before precompile | 435 | 50.1 ms | 333.6 ms |
| Commuter variety with startup precompile | 435 | 50.1 ms | 333.6 ms |

Intervals above 150 ms occurred 30 times on old main, 72 times before precompile, and 32 times after precompile. The long stalls varied sharply even on unchanged main. The median held steady. This run did not establish an improvement in sustained macro frame time or parity at p95.

A second alternating pass measured time to draw each frame and complete its WebGL work using `gl.finish()`. It used six 30-frame windows per build and the same camera and crowd state. This measures render completion without the browser's presentation cadence.

| Signature Macro build | Median render-completion time | p95 render-completion time |
| --- | ---: | ---: | ---: |
| Old main (`c0d016f`) | 30.3 ms | 52.9 ms |
| Commuter variety before precompile | 30.9 ms | 46.9 ms |
| Commuter variety with startup precompile | 31.6 ms | 39.9 ms |

The unwarmed build linked three new commuter programs on its first macro draw. The warmed build went from six cached commuter detail programs to six, confirming the first macro draw reused the startup programs. Precompilation moved that work to startup. The render-completion tail was shorter in this pass, while the browser-frame p95 above remained unchanged relative to the unwarmed variety build.

## Verification

The production build, all 61 unit tests, and both Chromium end-to-end tests passed. The new unit tests cover seeded crowd reproducibility, size bounds, accessory frequency, and shared background batches.

After the startup change, the production build, all 61 unit tests, and the Chromium boot and interaction regression passed again.

## SW-2 self-lock fix

Applied `freeze-fix.diff`. Trains denied entry hold 1.50 world units before a switch node, outside its 1.35-unit conflict zone. A train reported as the sole occupant of the approach zone can align the switch for its route. The wait-for graph excludes self-dependencies and still reports multi-train cycles and prolonged holds.

Three new regression tests cover SW-2 alignment with the requesting train or a different train in the conflict zone, self-waits and two-train cycles, and TRN-02 reaching the east tunnel during 40 seconds of Normal Service.

The production build, all 64 Vitest tests, and both Chromium end-to-end tests passed. The browser visual checks ran in memory without saving screenshots.

## Railway map keyboard access

In desktop Chrome, with the schematic map open, Tab from **Close railway map** skipped every signal dot and moved to **Pause**. The dots were SVG groups with click handlers only, so they were not in the tab order. Clicking a dot (for example Copper Junction Entry Signal) already opened its control panel.

| Behaviour | Before | After |
| --- | --- | --- |
| Signal dots in the tab order | Not focusable; Tab jumped from Close railway map to Pause | Each dot is a `role="button"` control with `tabindex="0"`, after Close railway map and before Pause, in layout order |
| Keyboard to open a signal | No keyboard path | Enter or Space opens the same panel as a click |
| Escape from an open signal panel | Escape closed the map first if it was open | Escape closes the panel and returns focus to the dot that opened it. A second Escape still closes the map |
| Focus when the panel opens | Stayed on the map or click target | Focus moves into the signal panel |
| Accessible name | Tooltip title only | Live `aria-label` such as `Copper Junction Entry Signal, red` |
| Focus appearance | None | A brass `:focus-visible` ring on the existing halo, matching the map style |

Mouse clicks, other map visuals, and the simulation are unchanged.
