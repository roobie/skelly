---
read_if:
  - you decide what surface a vehicle drives on, or a body walks on, over voxel terrain
  - you author a block type's ramp length or a block that must keep a hard edge
  - you choose whether a road's grass verge spills its slope onto the paving
  - you add a way to break or place terrain and must say whether it is the player's own work
  - you change how terrain is drawn, collided with, ray cast or picked where it slopes
  - you ask why a car climbs a one-block rise or stops at a plinth
  - you change how a lying body, or a crawler's hit regions, follow a slope
tags: [deadvox, adr, vehicles, driving, terrain, voxels]
---

# 13. Eased ramps over voxel steps, with ramp length per block type

**Status:** accepted.

## Context

Arcade cars stop at a voxel step, and the raycast model climbs it only
where the hull clears a block, so a contact model alone does not make voxel ground
drivable. A spike compared voxels, a smoothed heightfield and ramp cells. A heightfield
cannot show an overhang or a tunnel, and ramp cells keep the voxel solids and ease only
the rises. Ramps drove best.

A one-cell ramp is 45 degrees, steeper than a low car's approach angle, which is why
loose ground eases over a run of several cells. A wedge per direction was rejected: it
catches wheels at the corners of a raised area and when crossed at an angle, on its
side faces, gaps and steps, where one height per corner node meets any approach angle
with a slope.

## Decision

The ground is the voxel terrain with each one-block rise eased into a slope over the
flat cells before it. The run length, N, is a property of the block type, 0 when a
block sets none: a hard edge. Loose ground eases, because it settles into slopes where
rock and built edges stand square; which blocks ease is content, see
`packages/mods/skelly.natural-world/natural-blocks.jsonnet`, `rampLengths`.

- **Which ground a slope lies on.** A slope forms only where the raised block and the
  ground it covers both have N above 0, and the ground takes that raised block's
  slopes; it runs over the smaller N. Otherwise a grass verge one block above a road
  would lay a grass slope across the asphalt. A block with an N states whose slopes it
  takes: any raised block's, or only its own.
- **A routed road's paving eases along its length.** A routed road climbs the land's
  own rises, so its surface is a paving block with an N, which a car drives up without
  a stair of hard risers; a kerb, and asphalt in yards, on pads and in templates, keeps
  N 0 and stands square. Whether a grass verge one block above the paving spills its
  slope onto the road's edge is the road's look, chosen by the paving its profile lays:
  laid asphalt takes any slope, so the verge creeps over the road as over a neglected
  one, and tidy asphalt takes only its own, so its verge edge stands square. Spill is
  the default paving, and a profile goes tidy by naming tidy asphalt as its surface: the
  setting is a block because slopes read only blocks, and the road profile is where a
  road's blocks are chosen. See
  `packages/mods/skelly.manufactured-blocks/manufactured-blocks.jsonnet`, `laidAsphalt`
  and `tidyLaidAsphalt`, and
  `packages/deadvox/mods/skelly.deadvox.scenario.holdout/holdout-roads.libsonnet`,
  `profiles`.
- **One height per corner.** Cells of differing N share one height at a shared corner,
  and a corner that touches hard flat ground stays on it, so slopes meet with no crack.
  Where a rise and a drop meet at a corner, no one height fits the three levels, so a
  step of up to a block remains there. A rise of two blocks or more gets no slope and
  stays a wall, so a car cannot climb a cliff.
- **The cap on N is the mesher's border,** so an edit dirties no more chunks than a
  cube edit does. See `packages/engine/src/core/world.ts`, `MESH_REACH`.
- **One surface.** Everything that touches the ground meets the slope: feet, actors,
  items, shots, sight, picking, falling corpses and cars. They read one surface, built by
  `packages/engine/src/core/rampSurface.ts`, `rampField`: the game's queries through
  `packages/engine/src/core/rampGround.ts`, `RampGround`, and the vehicle
  colliders directly. So none can stand, land, see or hit where another does not. The
  rigid-body worlds build each slope from its two triangles,
  `packages/engine/src/core/rampSurface.ts`, `rampTriangles`, so no world's slope can
  differ from the surface the others query: a falling corpse's as solids, `rampPrisms`,
  and a driven car's as one mesh, `packages/deadvox/src/vehicleMotion/terrainSurfaces.ts`,
  `pieceColliders`. The vehicle colliders are the gap: they build slopes whatever the slope
  switch says, and read no player work, so a car meets dug and placed cells eased; see
  `packages/deadvox/src/vehicleMotion/terrainSurfaces.ts`, `patchOf`. Grid
  systems stay on blocks:
  support, liquids, light, sound, placement and saves, so a slope lies only under open
  air. An actor's sense of a light stays with light, on blocks. Placement aims through
  the slope but fills whole cells, so it places in the cell the slope faces most.
- **Player work stays crisp; blasts and collapse ease.** A placed block raises no
  slope and a dug pit keeps its edges; ground changed by explosions or collapse eases
  like natural ground.
- **A slope wears the ground it lies on,** blending toward the raised block's colour.
  Damage and digging on a slope go to that ground block.

## Reasons and limits

Per block type, N lets soil ease over a long run while man-made edges stay hard, so
the ground reads as what it is. A slope that is drawn but not walked is worse than
none: bodies would sink into visible ground, and a prone player could see and shoot
out of it. One surface for every ground query avoids that. Its accepted cost is that
prone cover at the foot of a natural one-block bank goes.

A placed block that grew a cone, or a pit drawn and walked as filled, would make
player work read wrong, so player-changed cells are told apart and keep hard edges.
The mark is on the cell, not the block type: a dug cell is open air, so only a mark
on that cell can say the ground beneath was dug rather than blasted. Only two kinds
of player work mark a cell: building marks the block it places, and the player's
blows and tools that break standing ground mark the cell they empty. Blasts,
collapse and actors leave no mark, since that ground is to ease. Breaking a block the
player placed digs nothing, because its cell was open before it. Clearing rubble
digs nothing either: it takes away debris that fell, and leaves the ground as it
was. The mark ends with any later change of its cell, so ground that fills a pit
eases again. The marks are saved because they change where feet stand.

A body walking down a slope follows it rather than falling a little each step, so it
stays grounded and can still jump and step.

Every body lying on a slope lies along it: the prone or knocked-out player, a crawling
actor and a placed dead body. A level body on drawn sloped ground sinks in at one end
and floats at the other, and one rule for all of them keeps any one from looking sunk
beside another. Each rests on the highest ground under
its length, as a stiff body would, so over a crest it bridges rather than sinks. A
step between blocks is no slope, and the ground decides which is which by how
steeply it rises, not the size of the body on it, so the steepest slope is still
lain along. The body's lie is fitted only to the ground that runs on from under
its middle without a step: the part of it past a hard edge overhangs that edge,
and a body held up by an edge over a slope lies level, not along the slope below.
The reasons for where the player's lie is owned are in `packages/deadvox/DESIGN.md`,
"Crouching and lying prone".

A crawling actor's hit regions lie along the slope with its drawn body, while the prone
player's box stays upright. An actor is hit on the boxes of its drawn bones, so a shot
meets what the player sees; regions left level would let a shot pass through the
raised end of a body drawn on a slope and strike air at the lowered end. The player is
hit on the box that movement and clearance use, and turning that box would change
where a prone body fits; the actor's own movement box stays upright for the same reason.

A corpse falls onto the slope and rests on it, because one that fell to the blocks
would lie sunk in drawn ground. When the switch flips, a corpse at rest falls again
onto the ground that is then there, since left where it lay it would hang over
steps or lie under a slope for as long as it lasts, and a downed body lasts until
it dies. See `packages/presentation/src/render/ragdoll.ts`, `groundChanged`.

A pile rests on the slope in its cell, each item on the highest of the slope under it,
so an item never sinks into the slope and a pick from above meets the item first. The
pile itself stays keyed by its cell, so saves and grid rules see it where they did.

A chunk's slopes are worked out once and kept, and working them out costs far more than
asking of them. Left to the first query, that cost lands inside an actor's step or a
sight ray, in whichever frame a body first nears new ground. So the slopes are built as
the terrain streams in, and they share the per-frame column budget of the terrain's
publication to the simulation: a frame that builds slopes publishes that much less, so
slopes add no second allowance of their own to a frame. The share is counted in whole
columns, so one column's slopes may run past it. A column waits until the columns around
it have arrived, because its slopes read them: built sooner they would be thrown away,
or would make this thread work out terrain a worker is bringing. Slopes turned on in
mid-game are built the same way for the terrain already there, so the switch costs a
few frames of the budget rather than a hitch at every first step. See
`packages/engine/src/game/streamer.ts`, `warmGround`. An edit is the case left to the
next query, so it drops only the slopes that read the changed cell: what a player's
blow costs the frame after it is then mostly one chunk's slopes, not a neighbourhood's.

Slopes are drawn at every distance, since a ring where ground turns back into steps
would show. They cost more triangles than flat faces; see
`packages/engine/src/core/rampMesh.ts`, `rampMesh`. That cost passed its reading on
the reference laptop class, so slopes are on in every start; how to measure it again
is in `docs/deferred-assertions.md`. One switch turns them on and off for the drawing
and every game ground query at once, all but the vehicle colliders', because a slope drawn
but not walked, or walked but not drawn, is worse than none; see
`packages/engine/src/core/rampSwitch.ts`, `RampSwitch`. The debug hash and the debug
action can turn them off, so a look or a measurement can compare both; see
`packages/engine/src/game/config.ts`, `ramps`.
