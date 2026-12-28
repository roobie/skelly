---
read_if:
  - you judge by driving how soft an ordinary road car's springs should be
  - you check that a road car keeps driving over small uneven ground
---

# Soft springs look

Open the [start](/?start-mod=skelly.deadvox.scenario.soft-springs-look#{debug:true}). It is noon.

Two fuelled saloons stand side by side, facing the same course, each in its own lane. The silver one is the saloon as
shipped, on soft springs. The red one is the same car on stiffer springs, which only this look has. You stand behind
them, between the lanes. The rule under judgement is in
`packages/deadvox/docs/decisions/0015-handling-on-parts.md`, "Reasons and limits".

Each lane has, in order: a shallow rough patch a few steps ahead of the car, a deeper one further on, a bend away
from the other lane, and a long straight. The layout is in `layouts.content.ts`, the patches in `templates.content.ts`
and the stiffer car in `vehicles.content.ts`.

1. Take the red car, on your left. Start it, put it in first and, without steering, hold the throttle. It stops in the first patch
   with the engine at its limit and a front wheel off the ground, and reversing does not free it. Reload the start to get
   it back.
2. Do the same in the silver car. It drives over the first patch.
3. Try each car over the patch in other ways: creeping, or with a run at it. How it goes depends on your line and
   throttle, so either car may cross or stop.
4. In the silver car, take the deeper patch. Soft springs do not clear everything, and it may strand there.
5. If a car strands before the bend, reload the start and drive round the patches.
6. Take both cars round the bend and along the straight: speed up, corner hard, then brake hard.

Judge:

- whether the silver car's roll in the bend and its dip under braking suit a saloon, or whether it wallows;
- whether it still feels planted over the patches, and whether a wheel ever shows through the body;
- whether it gets over enough of what stopped you before;
- whether the sag of a wheel over a hole looks right from outside.
