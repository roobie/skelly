---
read_if:
  - you review by eye or by play Holdout's military complex, its perimeter, gates, buildings and garrison
  - you review the command post's bunker lighting or the armoury's magazine cellar
  - you change the military complex's plan or a building that stands in it
---

# Holdout military complex look

Open `/?start-mod=skelly.deadvox.scenario.holdout.military-complex-look#{debug:true}`.

Start at the command post door. Turn into the building and take the duty room stair down to judge the operations
room by generator light, without the flashlight. Switch the generator off and back on in the plant room to check
what it lights. Use the flashlight for dark cellars and the regional map to explore the rest of the camp.
See `military-complex-look.jsonnet` and `packages/deadvox/docs/url-mods.md`, "Start state in mods".

Judge these by eye:
- whether the complex reads as one army camp behind its fence: the living half by the gate and the motor pool and
  depot at the back;
- whether the tarmac reads as the camp's own roads, square and aprons, drives as paved ground should, and meets
  the dirt track outside the gate cleanly;
- whether the gate's sight line across the parade square sells the armoury's inner fence as the prize worth crossing
  open ground for;
- whether the motor pool's parked vehicles give cover;
- whether the motor-pool gate makes a second way in worth taking;
- whether the garrison in the yard is guarded to match;
- whether the command post reads as a blockhouse over a bunker: down the duty room's stair to the
  operations room and its plant room, and down again to the strongroom; and up the signals room's stair to the
  sandbagged roof post;
- whether the armoury's magazine, down the railed stair in its ready store, reads as the deepest prize, and
  the bunker's strongroom as a lesser one;
- whether the two guard towers read above the fence, and their ladders and hatches take you into the cab and back.

Walk the perimeter to check that it closes everywhere but at its gates. Open the map with
`map.html?site=holdout&seed=N` to see the complex's outline, its gates and the cell it took; reload with
another seed to see it turned and moved.

The plan is content; see
`packages/deadvox/mods/skelly.deadvox.scenario.holdout/holdout-military-complex.libsonnet` and
`packages/deadvox/docs/holdout.md`, "Large sites".
