---
read_if:
  - you judge by play how a car runs out of fuel, stays stopped and is filled again
  - you change the dry stop, its notice, the starter's refusal or the pour into a car
---

# Last drops look

Open the [last drops start](/?start-mod=skelly.deadvox.scenario.last-drops-look). The link leaves debug off. You stand
at the driver's door of a 4x4 with the last drops in its tank, on open flat ground, and a full petrol can stands on the
ground beside you. The engine dies within a minute of starting, so get going at once.

- **Get in.** Aim at the driver's door and tap the world-interaction key
  (`packages/mods/skelly.controls/controls.jsonnet`, "world.interact") to open it; then step up to the doorway, aim
  at the seat behind it and hold the same key.
- **Drive until it dies.** Hold the starter (`packages/mods/skelly.controls/controls.jsonnet`, "drive.starter"), press
  the first gear (`packages/mods/skelly.controls/controls.jsonnet`, "drive.gear") and hold the throttle
  (`packages/mods/skelly.controls/controls.jsonnet`, "drive.throttle").
- **Roll out.** Let the car coast to a stop; brakes and steering still work. Then press the starter and read what the
  wheel says.
- **Walk back.** Get out, fetch the can, and at the car's filler cap hold the use of the hand that holds it.
- **Go again.** Get in. The engine stays off until you hold the starter.

**What to judge.** Whether the engine dying reads as running out of fuel rather than as a fault, how the car rolls out,
whether the notice and the line at the wheel tell you enough, and whether walking back for the can and starting again
feels right.
