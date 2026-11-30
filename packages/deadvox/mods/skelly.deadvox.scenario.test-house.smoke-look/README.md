---
read_if:
  - you compare one smoke diffusion rate with a separate vertical rate
  - you check indoor cover and outdoor plume width in the smoke look fixture
  - you collect paired smoke measurements on a tester's hardware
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

## Paired measurement

Open the debug panel, expand Smoke pass, and press Run smoke comparison. The
button changes to Stop comparison; Escape also cancels. Completion or cancellation
downloads one JSON file automatically. Run the same button in the vertical-rate
start for its half of the comparison: tuning belongs to the loaded registry and
is not swapped beneath a running session.

The runner retains the fixture's starting smoke save and remaining fire-source
intervals before play advances. Every phase resets to that baseline, so time spent
finding the button cannot age one rate more than its twin. Other simulation stays
frozen, so replaying just those intervals through the normal smoke owner isolates
transport without resetting inventory, actors or terrain into invented states.
Every phase follows the same camera route and advances the same game-time steps.
Completion, cancellation and errors restore the smoke captured at the button press
and the touched controls. Adaptive render scale stays held while recording. Reset setup and a draw
warmup are excluded at each phase boundary; canonical supply and renderer caches remain warm
across phases, and their growth is evidence rather than a promise of cold-start
parity. This is a smoke-only measurement, not a whole-session fire benchmark.

Each phase is copied out before the shared recorder can overwrite it. Raw samples
and distribution summaries travel together so a faster but clearer cloud cannot
masquerade as an optimization. Unsupported GPU measurements are omitted; query
availability does not promise every frame receives a result. Upload counters
measure submitted payloads, not driver allocations or GPU completion. Managed
container overhead and initial render-resource creation are outside the typed
buffer accounting. Presentation supplies the diagnostic clock so system time never
enters the simulation dependency graph. See `packages/deadvox/src/debug/smokeMeasurement.ts`,
`smokeMeasurement`; `packages/presentation/src/render/smokePass.ts`, `SmokePass`;
and `packages/engine/src/core/smoke.ts`, `SmokeStepMeasurement`.

These views support the unresolved one-rate versus separate-rate choice. They do
not decide the renderer or establish a laptop frame budget; those require the
real hardware look and timing export.
