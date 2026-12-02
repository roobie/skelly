---
read_if:
  - you decide what surface a vehicle drives on over voxel terrain
  - you author a block type's ramp length or a block that must keep a hard edge
  - you change the terrain colliders a driven vehicle meets
  - you ask why a car climbs a one-block rise or stops at a plinth
tags: [deadvox, adr, vehicles, driving, terrain, voxels]
---

# 13. Eased ramps over voxel steps, with ramp length per block type

**Status:** accepted design constraint; the production colliders are built in Slice 6.

## Context

Arcade and jointed cars stop at a voxel step, and the raycast model climbs it only
where the hull clears a block, so a contact model alone does not make voxel ground
drivable. The spike compared voxels, a smoothed heightfield and ramp cells; see
`docs/vehicle-feasibility.md`, "Drive spike physics world". A heightfield cannot show
an overhang or a tunnel, and ramp cells keep the voxel solids and ease only the rises.
Ramps drove best.

## Decision

The driving surface is the voxel terrain with each one-block rise eased into a ramp
over a run of flat cells. The run length, N, is a property of the block type: each
block type sets its N in cells, and 0 means no ramp, a hard edge, as for concrete
plinths and highway rails. A rise takes its N from the block that forms the step. A
block type that sets no N takes the run that drove best on the spike's bench; see
`src/debug/driveSpike/terrainSurfaces.ts`, `DEFAULT_RAMP_RUN_CELLS`.

Where blocks of differing N meet at a corner, or three levels meet, no single height
fits, so a step of up to a block remains there. That follows from the three-level
geometry in `docs/vehicle-feasibility.md`, "Drive spike physics world"; the spike
never built differing N. A rise of two blocks or more gets no ramp and stays a wall,
so a car cannot climb a cliff.

## Reasons and limits

Per block type, N lets soil ease over a long run while man-made edges stay hard, so
the ground reads as what it is. Ramps are collision only: the walk surface and the
look stay voxels, so a ramp the car climbs can look like a step. Terrain that looks
the way ramps act is #2147, designed after the spike closes.

The ramp rule is geometric over live cells, so a dug pit or placed pillar grows or
loses ramps like other terrain. Building those colliders is the cost that matters, and
an edit changes ramps a whole run away, so they are kept in pieces that an edit
replaces only near it: see `SLICE-6.md`, "Driving and unattended motion".
