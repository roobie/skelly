---
read_if:
  - you choose, build or tune how a vehicle's wheels meet the ground
  - you decide which handling model a mod or start gets
  - you change vehicle handling feel, heft, suspension sway or roll
  - you consider jointed physics wheels for driving
tags: [deadvox, adr, vehicles, driving, physics, rapier]
---

# 12. Two driving contact models, selected by mod

**Status:** accepted design constraint; the models are built in Slice 6.

## Context

Where the wheels meet the ground decides how a car feels. The drive spike put an
arcade model, a raycast vehicle and jointed Rapier wheels behind one interface and
had BR drive them on the same car, terrain and input; see
`docs/vehicle-feasibility.md`, "Drive spike contact models". BR found arcade the
more real feel and the raycast model the more game-like, and preferred raycast as
the game's default anyway.

## Decision

Slice 6 builds two contact models: raycast and arcade. Each mod selects which one
applies, so a mod that wants a different feel changes content, not code. Raycast is
the default BR prefers. Arcade is the feel reference: a car conveys its heft through
suspension sway and roll at speed and through momentum under throttle and brake, and
the raycast model is tuned toward that.

Jointed wheels are not built. They gain energy at rest and overturn on flat road
unless the solver's internal passes are raised well beyond its default, and neither
wheel mass nor damping removes the gain.

## Reasons and limits

A contact model is a feel decision that code cannot settle by measurement, so both
survive and a mod chooses; BR's play judgment decides tuning, not contact counts.
The models share one interface, so a car built from parts runs under either.

The arcade model has no airborne state, so it stops dead at a ledge instead of
driving off a drop. Giving it one is Slice 6 work, listed in `SLICE-6.md`,
"Deferred work and its trigger". Raycast's tyre shape-cast is what lets a wheel
find the lip of a step; the surface it drives is decided in
[ADR 0013](0013-ramps-over-voxel-steps.md).

Weight placement shifts raycast turn-in only slightly, so a mass-placement build
needs a drive before its handling difference is trusted.

Both models stay bound by [ADR 0008](0008-deterministic-world.md). Arcade's grip
decay and a start yaw use transcendental math whose last-bit rounding differs
between engines, so a replay is engine-specific until the deterministic math seam
exists; see `docs/vehicle-feasibility.md`, "Missing production seams".
