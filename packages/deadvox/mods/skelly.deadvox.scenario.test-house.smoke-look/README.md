---
read_if:
  - you compare one smoke diffusion rate with a separate vertical rate
  - you check indoor cover and outdoor plume width in the smoke look fixture
---

# Smoke look comparison

Open the one-rate scene first, then its vertical-rate twin. Both use the same
room, fire, residual amount, lamps and calm targets. Residual smoke is ready on
arrival: there is no burn warmup or manual room setup.

1. Open the [one-rate exterior](/?start-mod=skelly.deadvox.scenario.test-house.smoke-look#{debug:true,seed:73,radius:32}).
   Look at the open-air plume and its widening outline beside the covered rooms.
2. Open the [fixed doorway view](/?start-mod=skelly.deadvox.scenario.test-house.smoke-look#{debug:true,seed:73,radius:32,cam:[2.5,21,17.25,0,0,0]}).
   Compare the lintel and closed door with the smoke above them: physical cover
   must not be mistaken for smoke cover.
3. Open the [fixed inside view](/?start-mod=skelly.deadvox.scenario.test-house.smoke-look#{debug:true,seed:73,radius:32,cam:[2.5,21,16.1,0,0,0]}).
   Watch the head-height cloud around the target and the ceiling layer. Let a few
   game seconds pass so the ready residual cloud rearranges under the real rule.
4. Open the [separate-vertical-rate inside view](/?start-mod=skelly.deadvox.scenario.test-house.smoke-vertical-look#{debug:true,seed:73,radius:32,cam:[2.5,21,16.1,0,0,0]}).
   Watch for the same short interval. Compare ceiling-edge spread against layer
   thickness and target cover, rather than comparing clouds of different ages.

Each link starts the authored state again. The debug clock seek changes the
calendar, not the smoke's age, so it is not a shortcut for transport. The ready
cloud removes the need to wait for banking; sustained-fire banking is a separate
time-property check in `packages/engine/test/smoke.test.ts`.

The extra covered floors make growth cost visible without changing the rule.
Their dimension labels, windows, floor barrier and timber patches belong to
`layouts.jsonnet`, `templates`; the prepared amount and lights belong to
`starts.jsonnet`, `starts`. The twin changes only smoke tuning through
`packages/deadvox/mods/skelly.deadvox.scenario.test-house.smoke-vertical-look/starts.jsonnet`,
`fireTuning`.

These views support the unresolved one-rate versus separate-rate choice. They do
not decide the renderer or establish a laptop frame budget; those require the
real hardware look and timing export.
