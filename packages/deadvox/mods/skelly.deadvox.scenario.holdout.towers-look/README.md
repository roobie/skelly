---
read_if:
  - you review the military complex guard tower silhouettes, landing or view from the cab
---

# Holdout tower look

Use these debug starts and press Play. They pin the same land so the two placements can be judged together.

- Southeast corner: `/?start-mod=skelly.deadvox.scenario.holdout.towers-look#{debug:true,seed:73,cam:[474,21.5,738,135,9,0]}`
- North perimeter: `/?start-mod=skelly.deadvox.scenario.holdout.towers-look#{debug:true,seed:73,cam:[552,21.5,713.5,146,11,0]}`
- North cab: `/?start-mod=skelly.deadvox.scenario.holdout.towers-look#{debug:true,seed:73,cam:[546,24.5,720,-135,-25,0]}`

Check whether the cab reads clearly above the fence and whether the light leaves room to come through the hatch.
From the north perimeter walk to the ladder, face south, interact to grab it and move forward. Look up and
interact with the hatch to open it. Continue forward onto the deck. To return, look down through the opening,
grab the ladder again and move backward. The floodlight should stay dark: its building has no supply.

This is a silhouette and access check, not an encounter. The separate site in `towers.content.ts` keeps waves
out of the look. Height against enemies and damaged supports need separate play checks before integration.
