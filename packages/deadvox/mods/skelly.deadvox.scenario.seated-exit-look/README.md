---
read_if:
  - you check by play that a player gets into and out of a build, against a wall, on open ground and on a slope
  - you change how a player gets into a seat, or how a seated driver works the door or gets out
  - you judge by eye how a vehicle's light follows a swinging door or bonnet
---

# Seated exit look

Open the start [on foot by the 4x4 on open ground](/?start-mod=skelly.deadvox.scenario.seated-exit-look#{debug:true}).
Everything below is the world-interaction key
(`packages/mods/skelly.controls/controls.jsonnet`, "world.interact"), on foot and seated alike.

- **Getting in.** You face the driver's door. Tap to open it, wait until it has stopped swinging,
  step into the doorway, aim at the seat and hold: you sit at the wheel. A hold on a seat or its
  backrest that cannot be got into says why, and opens nothing. The starts listed below stand you at
  the door for the refusals a look can set up.
- **Getting out.** Look at the door beside you. Tap to shut it: the prompt says it is still moving until it
  has stopped, and then a hold says the door is shut, and you stay in. Tap to open it again, wait and hold:
  you get out on the driver's side. Looking at nothing of the door or a seat, the key does nothing and no
  prompt names it.
- **Against the wall.** The 4x4 to the north stands with its driver's side against the wall. Its
  door will not swing into the wall, so its wheel is reached from the passenger's side. Open the start
  [by the wall](/?start-mod=skelly.deadvox.scenario.seated-exit-blocked-look#{debug:true}): tap the
  passenger's door, then hold on the passenger's seat once it has stopped, and you are in it, where the
  driving keys do nothing. Look at the driver's seat and hold to move across. Look at the door by the
  wall: a tap says something is in the way, and a hold that the door is shut. Look back at the passenger's
  seat and hold to return, then look at the door beside it and hold: you get out on the clear side.
- **On its driver's door.** Content cannot stand a parked build on its side, so this is checked only by
  `packages/deadvox/test/seatedDriver.test.ts`.
- **On a slope.** Drive east onto the hill's flank, stop across the slope, open the door and hold
  the key. A parked build stands on a levelled lot, so the slope is reached by driving; see
  `layouts.content.ts`. A door that meets the slope as it swings stays shut, and you get out by moving to
  a seat whose door opens.

**Light on a swinging part.** From the same start, tap the driver's door open and shut, watching the door
and the cab, then walk to the nose and do the same with the bonnet. A part moves at once and its light
follows a few frames later (`packages/deadvox/DESIGN.md`, "Light"): judge whether you can see it arrive,
above all as a dark or bright flash.

Why a body gets in and out by an open door and how the search for a spot goes on past the
build's boxes is in
`packages/deadvox/docs/vehicles.md`, "Openings and the way to a seat";
why getting in, moving, the door and getting out are one action is in
`packages/deadvox/CONTROLS.md`, "Seats and doors from the seat".

Starts that stand you outside the driver's door with one thing set up, for getting in and out. The first
two are the 4x4, whose driver's seat slides; the last two are a saloon, whose driver's seat is fixed:
[door open, lane clear](/?start-mod=skelly.deadvox.scenario.seated-entry-open-look#{debug:true}),
[door shut](/?start-mod=skelly.deadvox.scenario.seated-entry-shut-look#{debug:true}),
[door open on a fixed seat](/?start-mod=skelly.deadvox.scenario.seated-entry-fixed-seat-look#{debug:true}) and
[a kit stowed across the open doorway](/?start-mod=skelly.deadvox.scenario.seated-entry-blocked-look#{debug:true}).
Each is its own pack because a start mod supplies exactly one start row.

In the last one, hold the key at the seat: the Look kit across the doorway stops you getting in. Take it off its
hook, and the same hold seats you. The world cannot be built into a doorway, which `validate` keeps free of
blocks, so what blocks it is stowed kit on a fitting of its own beside the door; see
`mods/skelly.deadvox.scenario.seated-entry-blocked-look/vehicles.jsonnet`. These and the start by the wall are opened through their start links and their outcomes held; see
`packages/deadvox/test/seatedLooks.test.ts`, `openLook`.
