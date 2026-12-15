---
read_if:
  - you review by eye or by play the research campus's holding pen, its stand-off rail or its caged amalgam
  - you change the holding pen's plan, its fixture start or the amalgam's reach
---

# Holdout holding pen look

Open `/?start-mod=skelly.deadvox.scenario.holdout.holding-pen-look#{debug:true}`.

The fixture is the research campus's holding pen alone on flat ground at noon. Its amalgam is always in the cage; in
Holdout the marker raises it only on the seed's chance. The player stands on the apron at the pen's entrance, outside
the stand-off rail and facing the cage. A rifle is in hand with a full magazine fitted, and rounds are in a pocket.
See `layouts.jsonnet` and `starts.content.ts`.

Judge these by play:
- whether the amalgam, seen over the rail and through the mesh, presses at its cage toward you without ever striking,
  wherever you walk round the rail;
- whether the rail reads as a barrier to keep back from rather than a fence to climb, and whether it really can't be
  jumped;
- whether a shot over the rail reaches the amalgam, and whether the fight that follows still keeps it in its cage.

Tests prove the stand-off and the rail's height; see `packages/deadvox/test/holdingPenStandoff.test.ts`. The pen's
place in the campus is judged in
`packages/deadvox/mods/skelly.deadvox.scenario.holdout.research-campus-look/README.md`, "Holdout research campus look".
