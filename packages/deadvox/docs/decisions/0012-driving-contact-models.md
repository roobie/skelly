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
compared them on the same car, terrain and input; see
`docs/vehicle-feasibility.md`, "Drive spike contact models". Arcade feels more real
and raycast more game-like; raycast is the default.

## Decision

Slice 6 builds two contact models: raycast and arcade. Each mod selects which one
applies, so a mod that wants a different feel changes content, not code. Raycast is
the default. Arcade is the feel reference. Heft is the target for raycast: a car
conveys it through suspension sway and roll at speed and through momentum under
throttle and brake.

Jointed wheels are not built. At the solver's default they gain energy at rest, so a
parked car bounces and overturns; raising the internal passes settles every car in
the matrix, but wheel mass and damping do not remove the gain, and the model has no
steering or suspension.

## Reasons and limits

A contact model is a feel decision that code cannot settle by measurement, so both
survive and a mod chooses; play judgment decides tuning, not contact counts.
The models share one interface, so a car built from parts runs under either.

The arcade model has no airborne handling, so it refuses drops (it cuts throttle
and brakes at a drop limit) and stops at a ledge. Slice 6 gives it airborne handling
so it can drive off one; listed in `SLICE-6.md`,
"Deferred work and its trigger". Raycast's tyre shape-cast lets a wheel
find the lip of a step; the surface it drives is decided in
[ADR 0013](0013-ramps-over-voxel-steps.md).

Weight placement shifts raycast turn-in only slightly, so a mass-placement build
needs a drive before its handling difference is trusted.

Both models stay bound by [ADR 0008](0008-deterministic-world.md). Arcade's grip
decay and a start yaw use transcendental math whose last-bit rounding differs
between engines, so a replay is engine-specific until the deterministic math seam
exists; see `docs/vehicle-feasibility.md`, "Missing production seams".
