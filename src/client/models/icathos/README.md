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
