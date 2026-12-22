---
read_if:
  - you're collecting or comparing a real-GPU Deadvox performance baseline
  - you're changing the performance harness, its workload starts or its sampling policy, or interpreting its evidence
  - you're tracing browser presentation gaps or comparing query-free frame cadence
  - you're diagnosing browser backend fallback or attributing texture uploads
  - you're changing the moving-sky observer or interpreting its collection overhead
  - you're reading a Chrome trace that a player or tester recorded
  - you're deciding whether a rejected measurement can support a performance claim
  - you're reducing main-thread inventory or collision work without changing simulation rules
  - you change cell-query addressing, lookup reuse or its invalidation ownership
  - you're considering a broad phase for actor separation
  - you're recording or reading a performance recording of a real play session, or changing what it samples
---

# Real-GPU baseline

Performance changes need the same workload on real hardware: software GL does not predict
GPU cost, and lower cost does not authorize a different look. See `packages/deadvox/GRAPHICS.md`,
"Look decisions". Keep machine evidence outside the repository; it is a comparison artifact,
not a portable performance promise.

See `packages/deadvox/tools/perf-baseline.mjs`, `run`, for collection and the same file's usage
message for invocation. Workloads and sampling policy belong in
`packages/deadvox/src/config/perf-baseline.content.ts` so comparisons can share an explicit fixture.
Each run gets a fresh browser context so an operator's saved preferences cannot change the
comparison workload. The measurement build is unminified to retain useful profiler symbols.
Do not publish diagnostic bundles as ordinary game builds.

Fixed input does not promise bit-identical AI trajectories: frame cadence still controls
live simulation time. Inspect scene evidence before comparing runs; a repeatable camera
alone cannot establish that the intended workload was exercised.

Whole-frame and segmented GPU timers run separately because elapsed queries cannot nest.
Alternating order reduces drift bias; it cannot eliminate driver overhead from segment
boundaries. Rank passes using segmented means, including zero on frames without a pass,
but gate total cost with whole queries. Do not add CPU and GPU timings as if they were
serial budget components. Frame intervals include presentation and browser scheduling;
main-thread frame timing covers the game callback, not all browser tasks. CPU profiles run
separately without GPU queries, so profiling overhead cannot contaminate the GPU baseline.

A shader compile failure can leave geometry undrawn without throwing a page exception. Treat browser console errors as collection failures too; otherwise missing work can masquerade as a GPU improvement. See `packages/deadvox/tools/perf-baseline.mjs`, `run`.

Compare only like measurement builds. Reject invalid measurements rather than retrying
until a run succeeds: selecting only successful attempts hides instability and can make an
unreliable workload appear to meet its budget. Investigate the rejected attempt before
collecting replacement evidence. See `packages/deadvox/tools/perf-baseline.mjs`, `run`, for the
collection checks rather than treating a separate prose checklist as the acceptance contract.

Some stalls happen only intermittently and only on hardware the maintainers cannot reach, so a
frame wait that times out while animation frames still tick slowly captures its own evidence
before the run fails: a short main-thread CPU profile and a screenshot, bounded by a deadline so
a stuck page still fails promptly. Evidence finished before a later step fails is still reported.
See `packages/deadvox/tools/perf-baseline-page.mjs`, `waitForFrames`. That profile separates
main-thread work (script, collection, native layout or paint) from a main thread that sits idle
while frames are slow. Idle time does not show where frames wait: a GPU process or compositor wait
is one hypothesis, and browser scheduling, throttling or recovery during the capture look the same.
It cannot show how long shaders take either. A cpu-mode measurement profile ends before the stall
profile starts, so the two never sample together. Starting the profiler itself costs a stall, so
the first frames of the capture are not the game's cost.

See `packages/deadvox/tools/perf-baseline-stats.mjs`, `rankProfile`, for CPU attribution. Categories
are inclusive stack-based samples, mutually exclusive, not exact subsystem timers. Worker
execution is outside this main-thread profile. Native/unattributed samples are not AI,
streaming or idle evidence. Preserve raw profiles so a ranking can be investigated instead
of treating incomplete sampling as proof that a subsystem is free.

See `packages/deadvox/tools/perf-baseline-stats.mjs`, `summarize`, for the JSON summary contract.
Scene attribution must be independent of post effects so plain rendering cannot be mistaken
for an undrawn workload. The measurement adapter reuses the enclosing GPU probe for resolution
adaptation because elapsed queries cannot nest. Record the effective scene scale with each frame so delayed
results from an older size cannot steer the resized target. Warm-up must allow resolution to
settle before comparing sustained-load costs; see `packages/deadvox/tools/perf-baseline-browser.mjs`,
`install`, and `packages/deadvox/src/config/perf-baseline.content.ts`, `warmFrames`.

## Browser interval attribution

A short game callback and a short GPU query do not account for the interval between animation
frames. Browser scheduling, worker callbacks, compositing and presentation can consume or defer
the rest. Capture a browser-wide trace rather than treating a main-thread CPU profile's
unattributed samples as waiting. See `packages/deadvox/tools/perf-baseline.mjs`, `run`, and
`packages/deadvox/tools/perf-baseline-trace.mjs`, `startTrace`. Trace capture is restricted to
orbit workloads so warm-up and the sampled window have separate boundaries.

Tracing is a separate diagnostic condition: its overhead must not be folded into an untraced
baseline. Preserve the raw trace and its sample-boundary marks alongside frame records, and
compare traced and untraced repeats before attributing a gap. Browser-wide capture includes
other contexts and processes, so inspect process and frame identity before joining events.
An accelerated WebGL renderer does not establish accelerated compositing: the browser can copy
the canvas back to software outside the measured game callback. Preserve the browser's GPU
feature status before and after drawing, as well as WebGL identity, before transferring a result
to another browser or GPU. See `packages/deadvox/tools/perf-baseline.mjs` for that evidence.
A backend probe must exercise the workload, not just create a context: native presentation can
fail after accelerated initialization succeeds. WebGL, shared-image interop and the browser's
presentation surface are separate failure boundaries. Keep machine-specific backend workarounds
outside tracked launch defaults; a working alternative on one driver is not a portable policy.
Require matching look evidence and a trace without the suspected fallback before comparing cost.
Accelerated compositing is not a zero-copy presentation guarantee: an alternative output device
can still copy the composed image to the window even when WebGL no longer reads its canvas back.
Trace categories belong to the workload config so repeated captures request the same evidence.
See `packages/deadvox/src/config/perf-baseline.content.ts`, `traceCategories`.

Query-free collection must not silently start a CPU profiler: either diagnostic can perturb
cadence. The `off` sampling mode preserves callback and scene evidence without elapsed GPU
queries or profiling; GPU cost remains absent rather than zero. See
`packages/deadvox/tools/perf-baseline-browser.mjs`, `install`, and
`packages/deadvox/tools/perf-baseline-stats.mjs`, `summarize`. Query-free collection also suspends
the adapter's GPU-driven resolution feedback, so compare only frames at matching effective
scene scale. Sampling configs are not proposed game defaults.

Raw warm frames accompany each summary, enabling different aggregation without repeating
the expensive hardware run. Compare repeat spreads as well as pooled results; no automatic
pass/fail claim substitutes for the operator's fidelity approval.

## Recording a play session

The harness above reproduces one fixed workload; it cannot show what a player's own session
costs, which varies with where they are, what they look at and what the scale or settings were.
The debug panel's play recorder keeps one row per drawn frame of real play and offers it as
JSON, so a report of a slow session can be read without reproducing it. See
`packages/deadvox/src/debug/playPerf/recorder.ts`, `PlayPerfRecorder`, for what a row means
and `packages/deadvox/src/debug/playPerf/summary.ts`, `segmentsOf`, for why summaries are
per segment: runs under different scales, pause states or resolutions are not comparable.
Its length is content, not code; see `packages/mods/skelly.graphics/graphics.jsonnet`,
`perfRecording`. It only measures, and ordinary play pays nothing for it, so no clock it
reads can reach the simulation.

## Recorded play traces

A trace recorded in play comes from a minified build, where a function's name and position change
with every build. Methods keep their names, so rows match methods by call ancestry and traces of
different builds stay comparable. See `packages/deadvox/tools/trace-report.mjs` for the tool and
`packages/deadvox/tools/trace-profile.mjs`, `ROWS`, for what it matches. A renamed method would
read as free, so the tool's test refuses a row whose owner file does not declare its method. A
trace that carries its scripts is checked the same way, and a row the build does not declare shows
as unknown rather than zero; a trace without scripts cannot be checked, and the tool says so.

Rows overlap because they're inclusive: a draw inside a shadow map counts in both. They explain
where time goes but don't add up to a frame. A play trace has no controlled workload, so compare
shares rather than totals unless the scene and camera match. Debug play adds work that ordinary
play doesn't do, and starting the profiler stalls the page; neither is the game's cost. GPU
process activity is the CPU side of the GPU, so it can't tell how long shaders take.

The tool can only attribute what the trace sampled. Draw counts and material switches aren't in
a trace; measure them in the game before acting on a guess about them.

## Texture upload attribution

Upload attribution must not grow with the number of materials: repeatedly scanning shader
records makes the observer dominate the work it measures. Shared live uniform cells bound
that work without freezing texture ownership; resource handles can change when textures are
replaced or the context is restored. Binding ownership also depends on the active texture
unit, not only the target. See `packages/deadvox/src/debug/skyRouteObserver.ts`, `observeSkyRoute`.
Compare observer-on and observer-off captures before interpreting moving-sky frame costs;
owned upload timers exclude the observer's own classification work.

An upload's first consumer is not necessarily its owner: a shadow draw can first bind an actor's
pose texture, charging the upload to the shadow stack even though later colour draws need it too.
Identify the texture and compare its bytes between uploads before calling repeated uploads waste.
The shared actor texture's producer and dirtying boundary are in
`packages/presentation/src/render/mobActors.ts`, `MobActorMeshes.sync`; its material binding is in
`MobActorMeshes` in the same file. Keep byte comparisons and upload hooks in separate diagnostic
captures because copying texture data perturbs the callback being measured. A changing texture
can still contain unchanged regions, but reducing its transfer needs separate evidence and must
preserve all consumers' pose data.

## Simulation CPU reductions

Prefer excluding impossible work to retaining mutable simulation projections. Inventory ownership,
light power and terrain edits must be visible immediately, without a second invalidation protocol.
See `packages/engine/src/core/lights.ts`, `inventoryLightSources`, and `packages/engine/src/core/physics.ts`,
`moveTerrainAxis`. Handling cancellation must follow live ownership so moving a gun between steps
cannot leave its handling running; see `packages/engine/src/game/revolverHandling.ts`, `cancelUnheld`.

Lookup reuse belongs inside the authoritative owner, where replacement, removal and publication can
invalidate it before observers run. It must not retain an obstruction answer across live furniture or
vehicle changes. See `packages/engine/src/core/world.ts`, `World.getChunk`;
`packages/engine/src/core/simulationTerrain.ts`, `SimulationTerrain.getBlock`;
`packages/engine/src/core/blockEntities.ts`, `BlockEntities.isSolid`; and
`packages/engine/src/core/vehicleOccupancy.ts`, `VehicleOccupancy`. Keep independent world-coordinate
axes rather than packing an unbounded position into an inexact integer: a cheaper key must never
turn distant cells into the same obstruction. Blocker traversal order follows from the occupied
cells alone, never from the lookup index or the order builds changed in, so neither a new index
nor an incremental update can change downstream accumulation order.

A broad-phase grid is not justified for actor separation: retaining the pair scan keeps the work
quadratic, while non-touching pairs are already cheap to reject with a box overlap test. The costly
work is pushing touching bodies and checking terrain, so reducing pair calls alone does not establish
a saving. See `packages/engine/src/core/physics.ts`, `separateBodies` and `separatePair`.

Performance evidence belongs outside the repository, not in timing assertions that depend on the
execution host. Frame callback counts are not simulation rates: distinguish selected actor counts
from scheduler ticks and elapsed-time catch-up before proposing cadence changes.
