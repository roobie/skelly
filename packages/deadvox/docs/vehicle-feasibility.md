---
read_if:
  - you're implementing or reviewing the vehicle feasibility harness or Rapier driving probes
  - you're building or evaluating the project-owned double-precision Rapier bindings
  - you're promoting physics into simulation identity, saves or residency
  - you're checking the driving spike's findings and remaining integration obligations
  - you're comparing, tuning or adding a drive spike contact model, or retagging a car's steered and driven wheels
---

# Vehicle feasibility admission

The selected physics build is project-owned deterministic Rapier f64 for driving, parked collision and ragdolls; see `docs/decisions/0009-rapier-f64-build.md`, "Decision". Engine selection is settled, while production integration and handling acceptance still need evidence. The spike is not that integration. Keep library initialization behind adapters so the harness does not define game saves: the collision-free continuation seam is `src/feasibility/contract.ts`, `Candidate`, and the driving seam is `src/feasibility/driving.ts`, `Driver`.

## Numeric eligibility and supply

The world computes in doubles under `docs/decisions/0008-deterministic-world.md`, "Decision". The upstream npm build computes in f32, so the game uses project-owned double-precision WASM from the official bindings and Rust crate. Ragdolls must migrate to this same build and npm Rapier must then be removed; the migration is not implemented by these probes. Pin the supply and upgrade only on demand under `AGENTS.md`, "Dependency age". Double arithmetic alone proves neither agreement nor road safety.

The reproducible build owner is `tools/rapier-f64/build.py`, `main`. Its precision transformation widens physical scalars and buffers while retaining integer handles, indices and byte snapshots; debug colors remain upstream presentation floats. Checked conversions at the voxel-grid boundary fail on unrepresentable coordinates instead of wrapping. Keeping the upstream solver unchanged avoids owning a solver fork. Pin a non-yanked binding-generator pair so a clean build can resolve the same supply without depending on a registry cache.

Commit the f64 WASM and its generated bindings and load them from the repository. This avoids package or CI-build infrastructure solely to supply physics. The builder owns regeneration, provenance and rebuild verification; `test/rapierBuild.test.ts` checks the committed supply without requiring Rust in CI. The optional local f32 control isolates precision from upstream-version differences; it is not a second game build.

The supply reaches product code through one core seam: `src/core/rapier.ts`, `awaitRapier`, is its only product importer; the feasibility experiment's own page, tests and harness keep direct loads outside the identity graphs. A browser loads the WASM through the bundler's emitted asset URL; Node passes the vendored bytes. `tools/rapier-f64/local.mjs`, `runLocal`, exercises that supply; `tools/rapier-f64/candidate.ts`, `rapierCandidate`, preserves its collision-free fixture through the seam's types. Missing internal-work instrumentation is not evidence of bounded cost. Do not infer agreement from a library name or a source hash: the parked panel fixture `test/fixtures/vehicleRapierReplay.ts`, `replayPanelQueries`, must answer identically in Node and each supported browser (`test/browser/vehicle-rapier.mjs`, `compare`) on every release of the supply.

## Harness boundaries

Schedule partitioning, compression and restoration must not alter the experiment's continuation; see `src/feasibility/runner.ts`, `TickDispatch`. Wall-time conversion remains a caller concern, so this experiment does not supply a production clock.

Agreement evidence must expose distinctions a digest can conceal and preserve the information needed to continue safely; see `src/feasibility/trace.ts`, `trace`. Unsafe edges still need defined production invariants; falling in a probe does not decide the game's drop or recovery policy.

Cross-runtime evidence uses the same module in Node and each supported browser; see `test/browser/vehicle-feasibility.mjs`, `engines`. Timings cannot establish reference-class performance acceptance, and the collision-free moving body cannot establish road collision-work bounds.

## Driving probes

The f64 0.36 build agreed bit for bit across Node, Chromium, Firefox and WebKit. The slope probe climbed and reversed; the edge probe lost support and kept falling; the thin obstacle stopped forward travel without tunnelling; the scrape retained forward travel while removing inward lateral motion. These are narrow findings, not complete vehicle handling evidence.

`src/feasibility/driving.ts`, `rapierDriver` and `runDriving`, uses a rotation-locked sphere against authored boxes. The proxy provides no wheels, steering, rollover or evidence about mass- and load-dependent handling. `src/feasibility/vehicleFeasibility.jsonnet`, `driving`, owns probe geometry, inputs, expected behaviours and working bounds so tuning does not require another solver mechanism.

The authored probes stay within their working penetration target. The separate higher-speed `test/vehicleDrivingFeasibility.test.ts`, `fixture`, exceeds that target while still stopping on the approach side: its assertion protects no tunnelling, not universal penetration acceptance. Edge departure leaves the supported envelope. Neither result proves an acceptable drop, recovery or speed policy.

`test/browser/vehicle-driving.mjs`, `runDrivingProbes`, records readable trajectories, every numeric field's binary64 representation, source/scenario/WASM digests and runtime versions. It checks Node repeat and browser agreement, preserving signed zero, alongside the authored behaviour checks. A passing run means agreement and those probe properties, not save/replay or production acceptance. The existing feasibility browser stage includes these probes.

### Collision work and development view

Rapier admits finite geometry with one moving body, and the adapter configures solver iterations and CCD substeps. These constrain the scene and iteration envelope, not internal narrowphase, allocation or CCD work. The trace labels internal work unmeasured rather than inventing operation counts. Instrumentation remains required for production admission under #322.

For a diagnostic look, run Deadvox's Vite development server and open `/src/feasibility/driving.html`. The page is outside the shipped game and build entry points. Select a scenario, reset, then run or single-step Rapier; neutral drive input reproduces the recorded probe. It is not a handling approval surface.

### Drive spike physics world

A real car needs wheels, mass and a terrain collider before any handling model can be compared, so `src/debug/driveSpike/` builds that world inside the running game as debug-only code. Debug code is excluded from simulation identity and loads lazily, so the spike reaches Rapier through the seam without putting physics into saves or identity. The debug runtime's per-frame hook steps it from the simulation clock at the physics rate, never render frame time, because a frame-time step would make the same drive differ between machines. It registers no scheduler entry, which would change saves.

The terrain collider reads the simulation's own terrain query, not render residency, so a car meets the ground the player stands on. Three colliders are switchable because the choice decides how the later controller feels:

- Voxels read the live cells, so they follow dug and placed blocks and stamped templates, but give wheels block-sized steps.
- A heightfield reads the same live cells: each column's top is its topmost solid block in the voxels' window, and a node at a block corner is the mean of the column tops within a kernel of it (see `src/debug/driveSpike/terrainSurfaces.ts`, `HEIGHTFIELD_KERNEL_BLOCKS`, a tunable to sweep). It is smooth and sees templates and edits, but one height per column cannot show an overhang or a tunnel.
- Ramp cells are the voxels plus a wedge on each exposed top face that meets a column exactly one block higher, rising from the face to that neighbour's top across the one cell (see `src/debug/driveSpike/terrainSurfaces.ts`, `rampPatch`). This is the design's rule that generated slopes become partial-block ramps, so that the drive and the walk surface agree, tried as collision only. The rule is geometric over the live cells, so a dug hole or a placed block grows or loses its wedges like any other terrain, including a one-block pit or pillar that nobody meant as a ramp. Each higher neighbour gets its own wedge instead of one hull over all the raised edges, because two raised sides then give the valley the ground has where a joint hull would fill it to a box. Diagonal neighbours give none, since a rise there is not across a face. A rise of two blocks or more gets none and stays a wall, so a car cannot climb a cliff. Each wedge is a convex hull: a rigid solid keeps ray casts and CCD well defined, and a trial with a trimesh in its place changed no verdict the raycast model gave.

The colliders are rebuilt when the car nears the window's edge and when an edit lands inside what they were built from, so a dug block shows in any of them on the next step. A wedge reads the two blocks above its cell, so those count as inside what a ramp patch was built from.

A wheel takes its role from its support chain (wheel, hub, axle), as `src/debug/driveSpike/carModel.ts`, `resting`, reads it. `steered` therefore belongs on the steered axle or knuckle and `driven` on the driven axle or differential, never inferred from position. The steering wheel carries `steering_control` and the gearboxes `transmission`, so the driver's seat is the one nearest the wheel and no gearbox makes a wheel driven. A road car, one with a steering wheel, has at least one driven wheel and steered wheels ahead of the middle of its wheels. In `packages/mods/skelly.ground-vehicles/vehicles.jsonnet` the front struts carry `steered` and `driven`, so the hatchback and the saloon, taxi and police car drive their front wheels, as their transaxle and lack of a prop shaft say. The muscle car has a prop shaft to the rear only, so it uses the undriven front strut, derived from the front strut in jsonnet with the same model and no `driven`, and drives its rear wheels. The light tactical vehicle's front wheels also rest on its steering box, so they steer. The tracked fighting vehicle has no steering wheel and no road-car roles, and the models do not drive it.

### Drive spike contact models

Where the wheels meet the ground decides how a car feels, and nobody knows yet which model suits the game. Three models therefore sit behind one interface, `src/debug/driveSpike/contactModel.ts`, `ContactModel`, so the spike world calls whichever is active once per step before the solver, with the driver's `DriveInput`, and reads wheel poses back. `src/debug/driveSpike/contactModels.ts`, `CONTACT_MODELS`, lists them and the debug action that cycles them (`debug.drive-spike-model`) walks that order. A model is built from the car's `CarModel`, never from a blueprint id, so any car can try any model.

- **Arcade** (`src/debug/driveSpike/arcadeModel.ts`, `createArcadeModel`) is one rigid body that is kept on the ground: a ray under each wheel finds the ground and springs hold the hull up, while grip, yaw rate and speed are tuned curves on the velocity. The weight placement shows only in how the load is shared among the wheels, so a mass change is a tuning question rather than a physics one. It refuses to drive off a ledge that falls more than `dropLimitMetres` below the wheels, by cutting the throttle and braking short of the edge; it does not stop a car pushed or slid over an edge sideways. A car with no throttle, brake or handbrake that is slow holds still against a slope in every direction, sideways included, and then sleeps. Its wheels are drawn on the ground at rest and droop to full extension in the air. It is not grounded until half its wheels find ground, and its overall speed is capped, because a car that loses most of its support or is pushed out of a wall otherwise flies off.
- **Raycast vehicle** (`src/debug/driveSpike/raycastModel.ts`, `createRaycastModel`) uses Rapier's ray-cast vehicle controller with one wheel per `wheel` fitting at the fitting's position and rolling radius. Spring rate and damping come from each wheel's share of the mass, the share the centre of mass gives it, so a heavy or a rear-heavy build differs with no tuning. `steered` and `driven` are read from the build. It brakes when parked, so it does not creep; a brake is the most impulse a wheel applies in a step, so it is scaled by the step's length. The speed cap reads the body's speed along its nose, because the controller's own speed flips sign while a car drives straight. There is no bump stop, since a travel limit launched the car. The controller does not wake a chassis that slept while parked, so the model does.
- **Jointed wheels** (`src/debug/driveSpike/jointedModel.ts`, `createJointedModel`) is a probe, not a candidate: cylinder wheels on motorised revolute joints, with no steering and no suspension. Its wheels do not collide with the hull, because a wheel overlapping the hull flipped or launched the car. It has no parking brake, so it creeps down a slope and is not held to a creep bound.

The pack carries a mass-placement pair, `hatchback_ballast_front` and `hatchback_ballast_aft` in its own `vehicles.jsonnet`: the shipped hatchback with one ballast weight fitted in the engine bay or in the boot. Mass is equal and only the weight's place differs, as content and without a code path. The weight is an existing released part, a tractor's front weight, because a part needs an exported model and this one is plain, heavy and small enough for the shell's empty spaces; the hatchback has no empty space wide enough for it in a footwell. Its mass is about an eighth of the car's, which is what it takes to move the centre of mass by a third of a metre between the two places. The weight is a pack part and not a base one so the shipped hatchback stays as it is.

#### Step probe

Whether a wheeled car gets over a one-block step is what the jointed model exists to show, and a snag or a tunnel is a finding, not a failure. `test/driveSpikeStepProbe.test.ts` drives every wheeled build at a step on each surface under each model and reports whether it climbed, snagged, tunnelled or was still moving. A car ends tunnelled only when its last pose is inside the ground; a low origin mid-climb is a car on a slope. The voxel step is a wall as tall as a block, and almost every car stops against it; only a wheel whose radius is about the step's height gets over, so voxel ground wants a ramp or a larger wheel rather than a better model. The heightfield turns the step into a ramp, which the arcade and the raycast models mostly climb, but a ray can slip through a seam in it, and the arcade can flip a car at the ramp's foot. The ramp cells help the builds with enough clearance and wheel radius, such as the armoured and the off-road ones, and leave the low road cars where the voxels left them: a wedge climbs a block over one block of run, a steeper approach than the smoothed heightfield's, so a low bumper meets the wedge's toe as it met the wall. The ramp surface therefore agrees with the walk surface but is not yet drivable by a hatchback; a gentler run, spread over more than one cell, is the open question. The jointed wheels climb only some builds and are never stable.

### Drive spike driver and views

Driving is a debug-only input context, so the drive keys need no debug gate. While the drive camera holds the view, every input that would act for the avatar is silenced, so the avatar stands where the player took the wheel. The controls advance once per physics step, not per frame, so how fast the wheel turns does not depend on the frame rate.

The taken build's own meshes are carried to the car's pose rather than drawn again, so one car shows and the authored look is what is tested. The pose is interpolated between the last two physics steps, so a frame drawn between steps does not stutter. Leaving hands the view back to the avatar wherever it now is, as the game may have moved it meanwhile, and holds the car with its handbrake where it stopped, so a car left on a slope stays there. Death ends driving, so the death screen gets the input.

The seat view stands in for the game's first-person driving and sits above the hips of the seat nearest the steering wheel, which makes a seat the driver's. The chase view is a debugging aid only.

### Still open

The obligations in `SLICE-6.md`, "Driving and unattended motion" remain open: unattended coasting after regional departure, including budget and deterministic coarse-transition proof; loaded hoist; and exit from a moving vehicle together with unattended motion. The probes implement no regional departure, bystander damage, occupant exit, suspended load, save/replay continuation or production residency seam. Engine selection does not waive these obligations.

## Missing production seams

The deterministic math module required by `docs/decisions/0008-deterministic-world.md`, "Decision", is a missing core seam, not supplied by the moving body. Authoritative project code needs its exact-rounding implementation and agreement proof before using transcendental math; the wider call-site migration needs a separate owner.

`tools/simulationFingerprint.ts`, `FEASIBILITY_ENTRIES`, classifies the experiment in a separate source graph, not production identity or debug-excluded code. The production Rapier supply is a core seam: product code reaches `vendor/rapier-f64` only through `src/core/rapier.ts`, `awaitRapier`. `tools/simulationFingerprint.ts`, `collectSimulationSourceGraph`, hashes the WASM bytes, bindings and `vendor/rapier-f64/provenance.json` into every identity graph it walks, and rejects a vendor import by any module other than the seam and the supply's own generated files, so a bypass cannot enter simulation identity unnoticed. The feasibility experiment keeps its direct loads (`src/feasibility/driving.html`, `test/vehicleDrivingFeasibility.test.ts`, the driving browser stage, `tools/rapier-f64/local.mjs`, `runLocal`); those files are outside both identity graphs. The browser artifact digest is diagnostic identity, not that integration.

The vehicle seam must not import debris sleep or expiry. `test/vehicleFeasibility.test.ts` protects caller partitioning and continued unforced momentum without changing debris's presentation contract.
