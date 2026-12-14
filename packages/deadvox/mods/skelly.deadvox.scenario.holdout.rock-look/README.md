---
read_if:
  - you review by eye the Holdout rock ground, its stone mosaic, its knobs, its soft borders and its heather and mud neighbours
  - you compare the rock ground with and without knobs
---

# Holdout rock look

One hill of exposed rock between a heath on its east and a wet hollow on its west, with a dirt track across its foot.
A start mod holds one start, so each stop is its own pack on the same land (`rock-land.ts`, `STOPS`), and nobody
travels: open the pack and look. Append `#{debug:true}` to a link to open it with the debug tools.

| Stop | Pack | Judge |
| --- | --- | --- |
| Foot of the hill, facing the crest | `skelly.deadvox.scenario.holdout.rock-look` | the whole slope at once |
| The same foot without knobs | `skelly.deadvox.scenario.holdout.rock-look-bare` | what knobs add |
| Crest | `skelly.deadvox.scenario.holdout.rock-look-crest` | the mixed crest with knobs |
| The same crest without knobs | `skelly.deadvox.scenario.holdout.rock-look-crest-bare` | the mosaic alone |
| Flank | `skelly.deadvox.scenario.holdout.rock-look-flank` | exposed rock close up |
| Heather boundary, three metres off | `skelly.deadvox.scenario.holdout.rock-look-heather-edge` | the soft border and the heather |
| Track across the crest | `skelly.deadvox.scenario.holdout.rock-look-track` | the track's own surface and clearance |
| Mud in the hollow | `skelly.deadvox.scenario.holdout.rock-look-mud` | mud in the open, not behind trees |

A link is `/?start-mod=<pack>`. The seeded Holdout land with knobs, standing at its overlook, is
`skelly.deadvox.scenario.holdout.rock-look-seeded` with `#{debug:true,seed:3}`; the same land without knobs is
`skelly.deadvox.scenario.holdout.overlook-look` with the same seed. Change `seed` for another land.

Judge whether the rock reads as masses split by joints with fine detail only along them, whether loose stone, heather
and grass patch the rock as a mosaic rather than speckle, whether borders between surfaces fray rather than cut,
whether the heather has its own clumped look, and whether the knobs read as outcrops that belong to the land. Borders
across a step stay hard by design.

The mix and knobs are content; see `packages/deadvox/mods/skelly.deadvox.site-generation/site-generation.jsonnet`,
the `rock` profile, and `packages/deadvox/docs/holdout.md`, "Land cover".
