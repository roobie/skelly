---
read_if:
  - you review by eye the Holdout rock ground, its stone mosaic, its knobs and its heather and mud neighbours
  - you compare the rock ground with and without knobs
---

# Holdout rock look

One hill of exposed rock between a heath on its east and a wet hollow on its west, with a dirt track across its
foot. The start stands at the foot facing the crest, the heath a short walk right and the hollow left; walk up the
flank to the crest and back down.

A start mod holds one start, so each knob state is its own pack, on the same land from the same spot:

- With knobs: `/?start-mod=skelly.deadvox.scenario.holdout.rock-look#{debug:true}`
- Without knobs: `/?start-mod=skelly.deadvox.scenario.holdout.rock-look-bare#{debug:true}`

The seeded Holdout land with knobs, standing at its overlook, is
`/?start-mod=skelly.deadvox.scenario.holdout.rock-look-seeded#{debug:true,seed:3}`; change `seed` for another land.
The same land without knobs is `/?start-mod=skelly.deadvox.scenario.holdout.overlook-look#{debug:true,seed:3}`.

Judge whether the rock reads as masses split by joints with fine detail only along them, whether loose stone,
heather and grass patch the rock as a mosaic rather than speckle, whether the heather has its own clumped look,
whether the knobs read as outcrops two to five blocks across that belong to the land, and whether the track keeps
its own surface and stays clear of knobs and patches.

The rock's mix and knobs are content; see `packages/deadvox/mods/skelly.deadvox.site-generation/site-generation.jsonnet`
and `packages/deadvox/docs/holdout.md`, "Land cover".
