---
read_if:
  - you check by play that a player gets into and out of a build, against a wall, on open ground and on a slope
  - you change how a player gets into a seat, or how a seated driver works the door or gets out
---

# Seated exit look

Open the start [on foot by the 4x4 on open ground](/?start-mod=skelly.deadvox.scenario.seated-exit-look#{debug:true}).
Everything below is the world-interaction key
(`packages/mods/skelly.controls/controls.jsonnet`, "world.interact") on foot and the exit key
("drive.leave") at the wheel; both are F by default and rebind independently.

- **Getting in.** You face the driver's door. Tap to open it, wait until it has stopped swinging,
  step into the doorway, aim at the seat and hold: you sit at the wheel. The seat's prompt names
  getting in for the hold only while the seat is within reach and the door is settled open. From
  where you start the seat is not in reach, so the prompt offers no getting in and a hold there
  inspects the 4x4. The starts listed below stand you at the door for the refusals a look can set up.
- **Getting out.** Tap to shut the door and hold: a notice says the door is shut, and you stay in. Tap to open
  it again and hold: you get out on the driver's side.
- **Against the wall.** The 4x4 to the north stands with its driver's side against the wall. Its
  door will not swing into the wall, so its driver's seat cannot be reached. To sit at a wheel by a
  wall, open the start [by the wall](/?start-mod=skelly.deadvox.scenario.seated-exit-blocked-look#{debug:true}):
  look down to the seat and hold, then tap, and hold once the door has stopped. The far door opens and lets you out.
- **On its driver's door.** Content cannot stand a parked build on its side, so this is checked only by
  `packages/deadvox/test/seatedDriver.test.ts`.
- **On a slope.** Drive east onto the hill's flank, stop across the slope, open the door and hold
  the key. A parked build stands on a levelled lot, so the slope is reached by driving; see
  `layouts.content.ts`. A door that meets the slope as it swings stays shut, and keeps you in only if no
  other door of the cab serves.

Getting into a second 4x4 hands the first back to where it is parked, as the drive spike holds
one car; see `packages/deadvox/docs/vehicle-feasibility.md`, "Drive spike driver and views".

Why a body gets in and out by an open door and how the search for a spot goes on past the
build's boxes is in
`packages/deadvox/docs/vehicles.md`, "Openings and the way to a seat";
why getting in, the door and the exit share a default key and a gesture is in
`packages/deadvox/CONTROLS.md`, "Seat entry and exit".

Starts that stand you outside the driver's door with one thing set up, for getting in and out. The first
three are the 4x4, whose driver's seat slides; the last two are a saloon, whose driver's seat is fixed:
[door open, lane clear](/?start-mod=skelly.deadvox.scenario.seated-entry-open-look#{debug:true}),
[door shut](/?start-mod=skelly.deadvox.scenario.seated-entry-shut-look#{debug:true}),
[the driver's door against a wall](/?start-mod=skelly.deadvox.scenario.seated-exit-blocked-look#{debug:true}),
[door open on a fixed seat](/?start-mod=skelly.deadvox.scenario.seated-entry-fixed-seat-look#{debug:true}) and
[a kit stowed across the open doorway](/?start-mod=skelly.deadvox.scenario.seated-entry-blocked-look#{debug:true}).
Each is its own pack because a start mod supplies exactly one start row.

In the last one, hold the key at the seat: the Look kit across the doorway stops you getting in. Take it off its
hook, and the same hold seats you. The world cannot be built into a doorway, which `validate` keeps free of
blocks, so what blocks it is stowed kit on a fitting of its own beside the door; see
`mods/skelly.deadvox.scenario.seated-entry-blocked-look/vehicles.jsonnet`. All five are opened through their start links and their outcomes held; see
`packages/deadvox/test/seatedLooks.test.ts`, `openLook`.
