---
read_if:
  - you're changing forest or foliage movement, sight, sound or rendering rules
  - you're revisiting the forest workload or its performance evidence
---

# Forest behavior and workload

Forest geometry, density and view distance are gameplay constraints, not performance knobs; do not reduce them to improve performance. Concealing foliage uses passable opaque blocks: movement, attacks and hearing follow solidity; sight and aim follow opacity. Leaf litter remains walkable. Furniture and doors keep their existing entity semantics. See `packages/engine/src/core/collision.ts`, `worldSolid` and `worldOpaque`, and `packages/mods/skelly.natural-world/vegetation.jsonnet`.

Brushing a body-overlap cell whose block admits rustling may emit a positioned rustle through the ordinary sound/hearing path. It is not emitted every frame, stillness produces none, and small contact correction is not meaningful movement. The bundled leaf-rustle asset is a placeholder, not a field recording. See `packages/engine/src/core/vegetation.ts` and `packages/engine/src/game/session.ts`, `SessionAudio`.

Keep forest geometry, density, view distance and route workload fixed when measuring renderer changes; otherwise the comparison changes the gameplay workload. Software rendering does not establish reference-GPU performance. A cutout experiment did not establish a reliable budget advantage, so opaque drawing remains. Use `src/bench/run.ts`, `forestWorkload`, for the comparable workload. Issue #2349 is the trigger for revisiting foliage and ground-level visibility.
