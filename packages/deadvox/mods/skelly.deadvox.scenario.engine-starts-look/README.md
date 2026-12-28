---
read_if:
  - you review by eye or by play an engine that runs in a car without wheels, gearbox or shafts
  - you judge how a car short of driven wheels goes
  - you judge what "Work on" says a car lacks to drive
  - you review by play getting into the tracked fighting vehicle through its driver's hatch
---

# Engine starts look

Open the [start](/?start-mod=skelly.deadvox.scenario.engine-starts-look#{debug:true}). It starts at noon.

Six cars stand side by side ahead, noses away from you, and a tracked fighting vehicle stands past them on the right.
All have fuel and a full battery. You wear a backpack with a wrench and a scissor jack in it. The rule under judgement
is `packages/deadvox/docs/vehicles.md`, "An engine burns its car's fuel".

To start or stop an engine, get into the driver's seat and hold E. To see what a car lacks, look at it from outside and
hold F, then choose "Work on".

From the left:

1. **A hatchback without wheels.** Start it, rev it and stop it. It lies still all the while. Open "Work on": it asks
   for either front wheel. Take one off the whole hatchback (6), fit it at either front place and open "Work on" again:
   the car no longer asks for anything to drive. Take it back to where it was.
2. **A saloon without its gearbox.** Start it and rev it. It stays where it is. Stop it and open "Work on": it names
   the gearbox and marks its empty place. A transaxle, a wrench and a jack lie on the ground by its front quarter, on
   the side of the 4x4. Fit the box from there, see the mark go, then start it and drive away.
3. **A 4x4 without front wheels.** Drive it.
4. **The same 4x4, also without the shaft to its front axle.** Drive it, and compare the two.
5. **A hatchback without one front wheel.** Drive it.
6. **A whole hatchback.** Start it, get out and take both front wheels off with the engine running. Get in and rev it.
   Put the wheels back and drive away without starting it again.
7. **The tracked fighting vehicle, one track gone.** Walk up the concrete steps onto its roof. Tap the
   world-interaction key (`packages/mods/skelly.controls/controls.jsonnet`, "world.interact") on the driver's hatch,
   the one beside the steps, to open it: the driver's seat shows through the opening. Stand by the open lid, crouch,
   and look down into the hatch until the driver's seat is offered, then hold the same key to get in. Look around
   from the seat. Drive: it pulls round to one side. Stop, look up at the hatch and hold the same key to get out.

Judge:

- whether a car on its belly lies as still as stone while its engine revs;
- whether a car short of driven wheels goes badly enough;
- whether the engine's sound tells you it runs but drives nothing;
- whether "Work on" tells you, on the cars that cannot move, what to fetch and where it goes, and says nothing of the
  kind on the cars that can;
- whether the tracked vehicle's driver sees enough from the seat to drive it.
