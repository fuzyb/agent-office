# Icathos models

Models for the Icathos look of the office (the Icathos isometric HQ plan). Unlike the rest of
`src/client/models/`, these aren't made by a script in `blender/scripts/`: they're generated elsewhere
and fitted to the office's budgets.

## `worker.glb`

**Meshy rigged worker generated for Sky, 2026-11-30.**

- **Source:** https://d8j0ntlcm91z4.cloudfront.net/user_3LjhJL6UuJyXIDBLJpxwTfMvSST/hf_20261130_223300_7f9b7fe6-2bcf-4fde-bcd8-9498f29c94de.glb
  (Meshy through Higgsfield: textured, rigged with 24 bones, one clip, `Casual_Walk`).
- **As downloaded:** 3.76 MB, 5,154 triangles, a 2048 px JPEG texture (3.0 MB of it), tangents.
- **As committed:** 0.83 MB, 4,900 triangles, a 1024 px JPEG texture (0.22 MB), no tangents. The skin, its
  weights and the walk clip are unchanged.
- **Fitted with:** `node blender/scripts/prep_meshy_glb.mjs <downloaded>.glb src/client/models/icathos/worker.glb --tris 4900 --texture 1024`
  - it decimates with meshoptimizer's attribute-aware simplifier (error 0.3% of the model's size);
  - it drops the tangents, which no normal map uses;
  - it scales the texture down in a headless Chrome canvas.
  - Blender wasn't on the machine that ran it; the script needs only what's already in `node_modules` and a Chrome.
- **Shape:** 1.2 m tall, facing +Z, its left at +X (the office's own way round). The walk clip stays in place
  (the hips move under 4 cm), so the office moves the worker and the clip only moves its legs.
- **Budgets** (the plan's asset table): a worker unit is 5k triangles, rigged; every model together stays under
  3 MB. `tests/units.test.ts` checks the triangles, the texture size, the file size and that every bone a
  pose turns is there.

How it's used is in `src/client/features/units/`.

## `island.glb`, `desk.glb`, `arch.glb`, `pylon.glb`

Generated with Higgsfield SAM 3D for Sky, 2026-11-30. They are drawn on the Icathos map (`world/icathos/assets.ts`,
`MODELS`), loaded only there, the first time the map is put up; until they arrive (or if one doesn't), the shapes built
in code stand in. The obelisk and the walkways are built in code and have no model.

### Sources

| File | Source (as delivered, a trimesh export: one mesh, positions and UVs, one PNG texture) |
| --- | --- |
| `island.glb` | https://d8j0ntlcm91z4.cloudfront.net/user_3LjhJL6UuJyXIDBLJpxwTfMvSST/hf_20261130_223016_b1b8f467-53e6-4157-8996-8a4d49cb81d5.glb |
| `desk.glb` | https://d8j0ntlcm91z4.cloudfront.net/user_3LjhJL6UuJyXIDBLJpxwTfMvSST/hf_20261130_223017_a21d1cc5-a6e4-4cbd-8553-687276533a23.glb |
| `arch.glb` | https://d8j0ntlcm91z4.cloudfront.net/user_3LjhJL6UuJyXIDBLJpxwTfMvSST/hf_20261130_223019_7f1a6a43-0b50-49da-99e6-c722f4c15cc9.glb |
| `pylon.glb` | https://d8j0ntlcm91z4.cloudfront.net/user_3LjhJL6UuJyXIDBLJpxwTfMvSST/hf_20261130_223020_9687c322-524d-44f8-bda1-89c3042bdf8f.glb |

### How they were fitted

There's no Blender on this machine, so they were fitted with `blender/scripts/prep_icathos_glb.mjs` (Node, with the
meshoptimizer and playwright-core already in `node_modules`): fewer triangles (meshoptimizer, weighing the UVs), the
texture down to 1024 px as a JPEG (quality 0.85), scaled uniformly, centred on x and z, and the pivot put at the base
(or, for the island, at its ground). Nothing else was changed; they're shaded flat (they come without normals).

```sh
node blender/scripts/prep_icathos_glb.mjs island.glb src/client/models/icathos/island.glb --tris 8000 --fit x=1 --ground --flatten -0.08,0.015
node blender/scripts/prep_icathos_glb.mjs desk.glb   src/client/models/icathos/desk.glb   --tris 3000 --fit x=1.95 --base
node blender/scripts/prep_icathos_glb.mjs arch.glb   src/client/models/icathos/arch.glb   --tris 3000 --fit x=5.6 --base
node blender/scripts/prep_icathos_glb.mjs pylon.glb  src/client/models/icathos/pylon.glb  --tris 3000 --fit y=4.2 --base
```

| File | Triangles (budget) | Before | After (KB = 1024 bytes) | Size as fitted | Frame |
| --- | --- | --- | --- | --- | --- |
| `island.glb` | 8,000 (8k) | 23,730 tris, 1873 KB | 526 KB | 1 × 0.80 × 0.95 (a unit, stretched per island) | Its ground (the paved top, levelled by `--flatten`) at y = 0; its ruined walls along −x and −z. Its walkable ground is x −0.386…0.5, z −0.331…0.474 (`ISLAND_GROUND`), which is stretched to each island; a unit of its height is 14 m (`ISLAND_HEIGHT`) |
| `desk.glb` | 3,000 (3k) | 17,240 tris, 1744 KB | 419 KB | 1.95 × 1.55 × 1.86 m | Base at y = 0; its top at 0.78 m, 1.6 m across; the hologram panel at the back (−z), facing the worker (+z). Moved 8 cm forward in `MODELS` so its top's front edge is on the seat's line |
| `arch.glb` | 3,000 (3k) | 10,636 tris, 1527 KB | 311 KB | 5.6 × 4.49 × 1.82 m | Base at y = 0; across x, the way through along z; a 2.68 m opening (`ICATHOS_SIZE.arch`) |
| `pylon.glb` | 1,836 (3k) | 1,836 tris, 1008 KB | 72 KB | 1.17 × 4.2 × 1.26 m | A crystal shard, base at y = 0; its texture also lights it (`glow`) |
| **Total** | 15,836 | 6.01 MB | **1.30 MB** (1,361,100 bytes; budget 3 MB) | | |

A real Blender pass (cleaner topology, baked normals, a shared texture atlas) is still open, if the owner wants one.

## All of them

Together the five models are 2,189,836 bytes (2.09 MB): the worker's 828,736 and these four's 1,361,100, within
the plan's 3 MB.
