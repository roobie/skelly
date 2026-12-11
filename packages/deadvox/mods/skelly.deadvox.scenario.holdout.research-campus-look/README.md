---
read_if:
  - you review by eye or by play Holdout's research campus, its perimeter, gates, laboratory wall, buildings or occupants
  - you change the research campus's plan or a building that stands in it
---

# Holdout research campus look

Open `/?start-mod=skelly.deadvox.scenario.holdout.research-campus-look#{debug:true}`.

The fixture is the Holdout land at noon with no wave due. The player stands just outside the research campus's main
gate, facing in, with the regional map in a pocket. See `research-campus-look.jsonnet`.

Judge these by eye:
- whether the campus reads as an institute's grounds rather than a second army camp: the lodge and staff houses by
  the gate, the field laboratories round the green, the utility yard and the walled laboratory at the back;
- whether the axis from the main gate through the laboratory wall's gate sells the closed laboratory's steel door as
  the prize worth crossing the green for;
- whether the wall hides the laboratory enough to make its gate and its service door feel like the only ways to it;
- whether the service gate and the utility yard make a second way in worth taking;
- whether the specimen pens feel wrong enough, and whether what stands in the grounds is few and strange enough
  beside the military complex's garrison. The amalgam in the holding pen is caged on purpose, too big for its
  gateway, behind a stand-off rail at the lane's end: judge whether seeing it over the rail and through the mesh is
  strange enough. Each pen's marker raises its occupant on the seed's chance, so a run may find the holding pen
  empty; the stand-off itself, with the amalgam always caged and a rifle in hand, is checked in
  `packages/deadvox/mods/skelly.deadvox.scenario.holdout.holding-pen-look/README.md`, "Holdout holding pen look".

Tests prove the perimeter and the laboratory wall shut. Open the map
with `map.html?site=holdout&seed=N` to see the campus's outline, its gates and the cell it took; reload with
another seed to see it turned and moved.

The plan is content; see
`packages/deadvox/mods/skelly.deadvox.scenario.holdout/holdout-research-campus.libsonnet` and
`packages/deadvox/docs/holdout.md`, "Large sites".
