---
title: Graph Unpainted Frame Guard & Past Observation Seeding Invariants
tags: [graph, layout, observations, memory, invariants]
updated: 2026-11-28
---

# Graph Unpainted Frame Guard & Past Observation Seeding Invariants

Two engine invariants discovered and fixed during live scenario debugging:

1. **Unpainted graph world coordinate frame guard (`static/js/graph/layout-engine.ts`, `task-1017`, commit `27d4c065`):**
   - `GraphLayoutEngine.paintedFrame()` originally returned `null` on unpainted (non-grid) worlds like `mansion.json`, letting `seedFor()` trust arbitrary saved `x`/`y` values.
   - Mixed coordinate scales (areas in `40..520px` vs stale items at `3000..41897px` and a runaway way at `68418.8, 53321.4`) drew diagonal laser beams across the canvas and crushed `fit()` zoom.
   - Fix: when no painted cells exist, `paintedFrame()` computes a robust median/MAD bounding frame from `area` nodes so runaway and cross-frame saved coords are dropped and re-seeded cleanly around their parent rooms.

2. **Past Observation Seeding & `world_datetime` (`player.py`, `routes/player_ops.py`, `task-1014`, commit `1e07e4ce`):**
   - `Player.record_observation` must stamp `world_datetime` alongside `tick` so time-locked recall (`engine/memory_retrieval.py`) and intermediator relative ages stay accurate.
   - `POST /api/world/seed-observations` extends `handle_mark_visited` with multi-player + scope expansion, visible items with `_item_tags`, connected ways + `learn_way_aspect` (`locked`/`blocked`/`needs_force`), staggered `spread_days` past timestamps, optional custom notes, and zero LLM cost by default.
   - Also keep `tools/unit/run.cjs` resilient to deleted legacy JS modules (`if (!fs.existsSync(fullPath)) return;`).

## Links
- [[static/js/graph/layout-engine.ts]]
- [[routes/player_ops.py]]
- [[player.py]]
