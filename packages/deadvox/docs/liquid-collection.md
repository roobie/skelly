---
read_if:
  - you mark a liquid block as one a vessel can be filled from
  - you change filling a held vessel from the terrain, its aim, its hint or its refusals
  - you change how reachability funds a liquid collected from the terrain
---

# Filling from the terrain

A liquid block is a source only when its content says which liquid it gives. Wading depth, colour and name promise
nothing, so no water becomes drinkable stock by accident. See `packages/engine/src/core/schema/blocks.ts`,
`BlockSchema`.

The player fills by holding the use of the hand that holds the vessel, so taking liquid costs time spent at the shore.
A vessel whose hand use already does something else keeps that use. See `packages/engine/src/core/terrainFill.ts`,
`isTerrainReceiver`.

Filling asks a second question of the same aim instead of making liquid a target: everything else the player aims at
through water stays as it was. Only a surface met from above counts, and anything nearer that the player can't reach
through hides it. See `packages/engine/src/core/liquidSurfacePick.ts`, `pickLiquidSurface`.

A filler the player aims at answers before the water behind it, its refusal included: a refused pour must not turn into
taking something else. The hint reads the same decision as the press, so it offers only what the press answers. See
`packages/engine/src/game/pourJobs.ts`, `createPourJobs`.

The press picks the surface and the look it picked it by, so turning or pitching while still holding goes on, but
walking out of reach or something put in between ends it. The eye leads the neck, so asking again at the current look
would lose a surface at the limit of reach; see `packages/engine/src/game/pourJobs.ts`, `AimedSurface`. A step moves
liquid only when it finishes, and an unfinished step is never saved. A vessel never mixes liquids, and nothing empties
one onto the ground, so a fuel can lists the fuels it takes: water in it would keep fuel out.

Reachability counts a source only together with a vessel that can already be had and takes that liquid; without one, a
vessel made from the liquid would pay for its own filling. See
`packages/engine/src/core/reachability/operations.ts`, `buildOperations`.
