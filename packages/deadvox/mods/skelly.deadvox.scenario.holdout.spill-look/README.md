---
read_if:
  - you judge the research laboratory spill, its warning or its frequency
  - you change how a site spill survives a return to the laboratory
---

# Holdout laboratory spill look

Open `/?start-mod=skelly.deadvox.scenario.holdout.spill-look#{debug:true,save:true}`.
Look down the row of benches. Compare the pool's edge with the headlamp off and on, then approach
from the other side. Can you spot the danger before stepping in it?

On separate starts, cross in sneakers and in the rubber boots in hand. Compare shoe condition and
leg injuries. Try saving in the pool and returning. The room has no live source: the chemical is
already on the floor, so removing or repairing the bench cannot clear it. Losing part of that floor
removes the pool; putting a fresh block in the hole does not bring it back.

This start selects a wet example, not a rule for Holdout. Each eligible bench rolls independently,
so a lab can be dry or have several spills. There is no promise of a dry route. Judge frequency
separately from visibility before settling the trial chance in
`packages/deadvox/mods/skelly.deadvox.work-sites/laboratory.ts`, `reagentBench`.
