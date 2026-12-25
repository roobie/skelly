---
read_if:
  - you judge by play how a car runs out of fuel, stays stopped and is filled again
  - you change the dry stop, its notice, the starter's refusal or the pour into a car
---

# Last drops look

Open the [last drops start](/?start-mod=skelly.deadvox.scenario.last-drops-look). The link leaves debug off. You stand
at the driver's door of a cab-over 4x4 with the last drops in its tank, on open flat ground. It carries a petrol can,
nearly full, in the bracket on its back. The engine dies within half a minute of pulling away.

- **Get in.** Aim at the driver's door and tap the world-interaction key
  (`packages/mods/skelly.controls/controls.jsonnet`, "world.interact") to open it; then step up to the doorway, aim
  at the seat behind it and hold the same key.
- **Drive until it dies.** Hold the starter (`packages/mods/skelly.controls/controls.jsonnet`, "drive.starter"), press
  the first gear (`packages/mods/skelly.controls/controls.jsonnet`, "drive.gear") and hold the throttle
  (`packages/mods/skelly.controls/controls.jsonnet`, "drive.throttle").
- **Roll out.** Let the car coast or brake to a stop; brakes and steering still work. Once it stands, read the line at
  the bottom left, then press the starter.
- **Take the can.** Get out and walk to the back of the car. Open the inventory
  (`packages/mods/skelly.controls/controls.jsonnet`, "ui.inventory-toggle"), select the can in the bracket under "Around
  you" and move it to your hands (`packages/mods/skelly.controls/controls.jsonnet`, "inventory.hands").
- **Pour.** At the car's filler cap hold the use of the hand that holds the can.
- **Go again.** Get in. The engine stays off until you hold the starter.

**What to judge.** Whether the engine dying reads as running out of fuel rather than as a fault, how the car rolls out,
whether the notice and the line at the wheel tell you enough, and whether fetching the can, pouring and starting again
feels right.
