---
read_if:
  - you judge by play how a driven car looks, sounds and answers its keys
  - you change the driver's view, the cab instruments, the driving sound or the prompts at the wheel
---

# Vehicle drive look

Open the [drive start](/?start-mod=skelly.deadvox.scenario.vehicle-drive-look). The link leaves debug off. You stand
at the driver's door of a hatchback on open ground with gentle rises and room to turn; a cargo truck stands behind
you, its driver's door towards you. The start opens driving for itself; see
`packages/engine/src/core/schema/starts.ts`, `driving`.

- **Get in.** Aim at the driver's door and tap the world-interaction key
  (`packages/mods/skelly.controls/controls.jsonnet`, "world.interact") to open it; then aim at the seat behind it
  and hold the same key.
- **Start and go.** Hold the starter (`packages/mods/skelly.controls/controls.jsonnet`, "drive.starter"), press the
  first gear (`packages/mods/skelly.controls/controls.jsonnet`, "drive.gear") and work the throttle
  (`packages/mods/skelly.controls/controls.jsonnet`, "drive.throttle"). Braking, steering, the handbrake, reverse and
  the other gears have their keys beside those; the box is shifted by hand and nothing on screen names the gear.
- **Get out.** Stop and set the handbrake (`packages/mods/skelly.controls/controls.jsonnet`, "drive.handbrake"), as a
  car in gear creeps and rolls on the site's gentle rises. Tap the world-interaction key to work the door and hold it to get out
  (`packages/mods/skelly.controls/controls.jsonnet`, "world.interact"); it is refused while the door is shut or the car
  still moves. An engine left running is heard from outside.
- **What to judge.** Whether the car moves smoothly, the view from the seat, the engine and road sound, the truck's
  wheel, pedals and speedometer (the hatchback's wheel is built fixed and its cab has no pedals or gauges), and the
  prompts while the car stands. Save on the way and load: the car is where you left it.
