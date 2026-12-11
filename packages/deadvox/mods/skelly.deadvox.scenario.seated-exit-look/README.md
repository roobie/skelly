---
read_if:
  - you check by play that a driver gets out of a stopped build, against a wall, on open ground and on a slope
  - you change how a seated driver works the door or gets out
---

# Seated exit look

Open the start [at the wheel of the 4x4 against the wall](/?start-mod=skelly.deadvox.scenario.seated-exit-look#{debug:true,drive:chase}).
The wall stands along the driver's side, too close to stand between. Tap the exit key
(`packages/mods/skelly.controls/controls.jsonnet`, "debug.drive-leave") to work the door by
the seat, and hold it to get out: you get out on the far side.

The same start [at the wheel of the 4x4 on open ground](/?start-mod=skelly.deadvox.scenario.seated-exit-look#{debug:true,at:[0,14.5],drive:chase})
checks the plain case: hold the exit key without driving, or after a short drive and stop, and
you get out on the driver's side. The car settles off the block grid as soon as it is set down,
which is where getting out used to be refused.

For a slope, open the start [at the wheel of the 4x4 below the hill](/?start-mod=skelly.deadvox.scenario.seated-exit-look#{debug:true,at:[18,2.5],drive:chase}),
drive east onto the hill's flank, stop across the slope and hold the exit key. A parked build
stands on a levelled lot, so the slope is reached by driving. See `layouts.content.ts`.

Why the search for a spot goes on past the build's boxes is in `packages/deadvox/docs/vehicles.md`,
"Moving parts carry what rests on them"; why the door and the exit share a key is in
`packages/deadvox/CONTROLS.md`, "Drive spike exit".
