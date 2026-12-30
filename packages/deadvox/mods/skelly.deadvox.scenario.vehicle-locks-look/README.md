---
read_if:
  - you judge by play how locking a vehicle's differentials feels
  - you change the locks key, what it says or sounds like, or how a locked differential drives
---

# Vehicle locks look

Open the [locks start](/?start-mod=skelly.deadvox.scenario.vehicle-locks-look). The link leaves debug off. A cab-over
field car stands fuelled with one front wheel and the rear wheel diagonally across from it over holes; you stand on its
driver's side. A second one, set up the same, stands in the next lane for a fresh try. Hard ground to turn on lies
ahead.

- **Get in and start.** Tap the world-interaction key at the driver's door to open it, then aim at the seat behind it
  and hold the same key (`packages/mods/skelly.controls/controls.jsonnet`, "world.interact"). Hold the starter
  (`packages/mods/skelly.controls/controls.jsonnet`, "drive.starter") and press first gear
  (`packages/mods/skelly.controls/controls.jsonnet`, "drive.gear").
- **Stick.** Work the throttle (`packages/mods/skelly.controls/controls.jsonnet`, "drive.throttle") without locking
  anything: two wheels spin and the car stays where it is.
- **Get out.** Come off the throttle, brake to let the wheels stop, tap the locks key once
  (`packages/mods/skelly.controls/controls.jsonnet`, "drive.locks") and work the throttle again. The car climbs out.
- **Turn.** Drive on to the hard ground and turn tightly at low speed. Tap the locks key, on the brake, to lock more;
  hold it to release everything. Compare the turn each way. The low range
  (`packages/mods/skelly.controls/controls.jsonnet`, "drive.range") may be tried on the holes too.
- **What to judge.** Whether you can tell when the differentials engage and pull you out, by the sound and the words,
  and whether leaving them locked makes the tight turn fight you.
