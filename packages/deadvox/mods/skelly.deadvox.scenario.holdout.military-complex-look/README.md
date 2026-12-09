---
read_if:
  - you review by eye or by play Holdout's military complex, its perimeter, gates, buildings and garrison
  - you change the military complex's plan or a building that stands in it
---

# Holdout military complex look

Open `/?start-mod=skelly.deadvox.scenario.holdout.military-complex-look#{debug:true}`.

The fixture is the Holdout land at noon with no wave due. The player stands just outside the military complex's main
gate, facing in, with the regional map in a pocket. See `military-complex-look.jsonnet`.

Judge these by eye:
- whether the complex reads as one army camp behind its fence: the living half by the gate and the motor pool and
  depot at the back;
- whether the gate's sight line across the parade square sells the armoury's inner fence as the prize worth crossing
  open ground for;
- whether the motor pool's parked vehicles give cover;
- whether the motor-pool gate makes a second way in worth taking;
- whether the garrison in the yard is guarded to match.

Walk the perimeter to check that it closes everywhere but at its gates. Open the map with
`map.html?site=holdout&seed=N` to see the complex's outline, its gates and the cell it took; reload with
another seed to see it turned and moved.

The plan is content; see
`packages/deadvox/mods/skelly.deadvox.scenario.holdout/holdout-military-complex.libsonnet` and
`packages/deadvox/docs/holdout.md`, "Large sites".
