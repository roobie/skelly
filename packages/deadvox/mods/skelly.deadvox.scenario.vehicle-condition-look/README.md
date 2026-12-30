---
read_if:
  - you judge by play what a vehicle's worn or failed parts do to its driving
  - you change what a part's condition takes from a car, or what "Work on" says about it
---

# Vehicle condition look

Open the [condition start](/?start-mod=skelly.deadvox.scenario.vehicle-condition-look). The link leaves debug off. The
rule under judgement is `packages/deadvox/docs/vehicles.md`, "A worn part does less".

Field cars of one build stand side by side, all fuelled and charged, noses to your left. Their lanes run over hard
ground with two dirt lines across it, then up a grass hill. You stand at the driver's door of the worn one.

- The car in front of you wears the parts of the Holdout's car.
- Beyond it, going away from you: a sound car, one with only a worn engine, one with only a worn gearbox.
- Behind you, going away: one with a single badly worn front wheel, one with a failed rear prop shaft, and a sound
  donor to take parts from.

Your backpack holds a wrench and a jack.

- **Get in and start.** Tap the world-interaction key at the driver's door to open it, then aim at the seat behind it
  and hold the same key (`packages/mods/skelly.controls/controls.jsonnet`, "world.interact"). Hold the starter
  (`packages/mods/skelly.controls/controls.jsonnet`, "drive.starter"), press first gear
  (`packages/mods/skelly.controls/controls.jsonnet`, "drive.gear") and work the throttle
  (`packages/mods/skelly.controls/controls.jsonnet`, "drive.throttle").
- **Worn against sound.** Drive the worn car along its lane and up the hill, changing up as you go, then do the same in
  the sound car. Compare the pull away, the gears that go in and the speed at the second line and on the hill. Then stop
  at the foot of the hill and pull away up it.
- **One part at a time.** Do the same run in the worn-engine car, the worn-gearbox car and the bad-wheel car. On the
  last, try the run without steering too.
- **A failed drive path.** Drive the car with the failed shaft, away from the hill and then up it.
- **Ask the car.** Stand outside and hold the world-interaction key at a car
  (`packages/mods/skelly.controls/controls.jsonnet`, "world.interact"): "Work on" opens, and reads what its parts do.
- **Swap.** Park the failed-shaft car back beside the donor and hold the starter again to stop its engine, since the
  shaft can't be worked on while it runs. In "Work on", take the failed shaft off; it lands on the ground. Take the
  donor's rear prop shaft off, carry it over in your hands and fit it. The shafts you can fit are listed below the
  car's parts, so scroll down and pick the one in your hands. Do the same with the bad wheel and the donor's wheel from
  the same corner. Read "Work on" again and drive both.
  Swapping a shaft opens the centre lock these cars start with
  (`packages/engine/src/core/vehicleInstances.ts`, `forgetLockState`), so lock it again with the locks key
  (`packages/mods/skelly.controls/controls.jsonnet`, "drive.locks") before you compare.
- **What to judge.**
  - Whether you can feel each worn part without reading anything, and which of them you cannot.
  - Whether "Work on" tells you which part to fetch.
  - Whether the failed shaft reads as a failure and not as a slow car.
  - Whether the swaps give back what you expected.
