---
read_if:
  - you're implementing or reviewing the vehicle feasibility harness or Rapier driving probes
  - you're building or evaluating the project-owned double-precision Rapier bindings
  - you're promoting physics into simulation identity, saves or residency
  - you're comparing, tuning or adding a contact model
  - you're changing a driven car's terrain colliders or diagnosing hitches while driving
  - you're changing a handling stage (suspension, sway and roll, tyres and brakes, driveline) and need the probes it is judged by
  - you're checking whether a build's drive delivers what its parts predict (tractive force, launch, gradeability per gear and range)
  - you're checking whether a build tips where its parts predict (static stability factor, tilt table), or why it topples easily
  - you're choosing how terrain is meshed ahead of a driven car, or why a view arc or meshing by heading was dropped
  - you're asking what a drive replays the same across engines
---

# Vehicle feasibility admission

The selected physics build is project-owned deterministic Rapier f64 for driving, parked collision and ragdolls; see `docs/decisions/0009-rapier-f64-build.md`, "Decision". Engine selection is settled, while handling acceptance still needs evidence. Keep library initialization behind adapters so the harness does not define game saves: the collision-free continuation seam is `src/feasibility/contract.ts`, `Candidate`, and the driving seam is `src/feasibility/driving.ts`, `Driver`.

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

## Terrain colliders

A driven car's ground is kept as pieces of a fixed grid of tiles around it (`src/vehicleMotion/terrainColliders.ts`, `TerrainColliders`), because a whole window rebuilt in one step lands inside one drawn frame, and it comes as often as the car crosses the window, so its share of the frames grows with speed: on the reference hardware such rebuilds caused nearly every hitch while streaming and meshing kept up. A piece built alone must equal the same cells of a whole window, so the colliders equal a fresh build whatever order the car and the edits came in, and a restored drive goes on as the run it was saved from. The tile is as wide as the reach a slope reads past its piece (`src/vehicleMotion/terrainColliders.ts`, `TILE_BLOCKS`): a smaller tile spreads a crossing more finely, but each piece then reads more of its neighbours' ground again, and at that width an edit dirties a piece and at most its neighbours.

Pieces near the car are built in the step that needs them and the rest nearest first within a fixed amount of work per step (`src/vehicleMotion/terrainColliders.ts`, `NEAR_TILES` and `WORK_PER_STEP`). The budget counts work, not pieces, because a piece where the slopes meet the ground costs several of open air, and it is a count rather than a time, because a time would make the colliders depend on the machine and a replay would differ. A collider joins Rapier's queries only at the next step, so the contact model sits out a step that built a piece near the car (`src/vehicleMotion/terrainColliders.ts`, `settledNearCar`).

Whether the budget keeps up at speed is judged on the reference hardware, not on a development host, and timing figures are not kept here: they drift with the terrain, the blocks' ramp lengths and the machine. A parked street's cost follows its collider count, not its awake bodies, so a parked build needs a coarse collision proxy beside the shapes of `docs/decisions/0010-parked-vehicle-shape-tier.md`, "Decision".

## Contact models

Where the wheels meet the ground decides how a car feels, so two models sit behind one interface; `docs/decisions/0012-driving-contact-models.md`, "Decision", says which there are and why. A model is built from the car's `CarModel`, never from a blueprint id, so any car can try any model; see `src/vehicleMotion/contactModel.ts`, `ContactModel`. The game drives under the raycast model; the arcade model is reached only by the tests that compare the two (`src/vehicleMotion/contactModels.ts`, `CONTACT_MODELS`). The handling both read from the parts is in `docs/decisions/0015-handling-on-parts.md`, "Reasons and limits".

- **Arcade** (`src/vehicleMotion/arcadeModel.ts`, `createArcadeModel`) keeps one body on the ground by rays and springs while grip, yaw rate and speed are tuned curves, so a mass change is a tuning question rather than a physics one. Its yaw rate follows the build's wheelbase, so a long truck turns slower than a short car. It has no airborne handling, so it refuses a drop past its limit and stops at the edge. It has no tyre to slip, so it caps the car's whole pull at a flat limit (`ARCADE_TUNING`). It clears the body's torques as well as its forces every step, because Rapier keeps them separately and a spring force applied at a wheel otherwise piles up and pumps energy into the car. It confirms a ray's miss with a second ray just off the first, because a ray that lands on a seam between terrain shapes can slip through.
- **Raycast vehicle** (`src/vehicleMotion/raycastModel.ts`, `createRaycastModel`) holds one dynamic body on a spring and damper per wheel. Rapier's own ray-cast vehicle controller can only cast rays, so the model writes its own impulses and casts each wheel's cylinder down the suspension axis, because the tyre's rim meets the lip of a step before the hub or the hull does. The cast starts above the mount, since a cast that starts inside a step's wall finds the wall's face, not its top, and a ray down the wheel's mid-plane takes over where the sweep finds a wall beside the wheel or slips through a seam onto a buried face (`cast`).

A model written for a front and a rear pair can be wrong on a tandem rear, so what is set for the whole car must not grow with the number of tyres: the raycast model lets its tyres together take out no more than one share of the car's sideways slip per step (`SIDE_SLIP_SHARE`), and the arcade model weighs front heaviness against the mean of its axles (`packages/engine/src/core/vehicleFrame.ts`, `axlesOf`).

The test track carries a mass-placement pair, the shipped hatchback with one ballast weight in the engine bay or in the boot, as content and without a code path. The shift barely changes the raycast model's turn-in, so a mass-placement difference is checked by drive before it is trusted.

### Tracks

A track meets the ground as a row of wheels, so no model has a second contact path for it. A band holds the hull up along its run, where a road wheel alone would drop into a trench or hang clear of a lip, so the car model lays stations of the belt between the wheels, no further apart than their radius (`packages/engine/src/core/vehicleCarModel.ts`, `laidTrack`). Its rise to the sprocket and idler hangs clear of level ground, so those wheels get a standing wheel's spring to push when a step comes up under them. The band turns as one body at one speed (`packages/engine/src/core/vehicleWheel.ts`, `bandStep`), because a torque shared to wheels that spin on their own loses the share of a wheel in the air, so a tracked build would pull and stop by how much of its band touched. A track scrubs whenever its build turns, so its tyre states a low lateral friction (`packages/mods/skelly.ground-vehicles/vehicles.libsonnet`, `tyres`). The belt is rigid along its run: it does not sag or wrap an obstacle.

The fighting vehicle's nose reaches ahead of its tracks and below the top of a one-block step, so at a square step the raycast model stops against it. A collision shape is the model's to state, so the fix is the exported nose, not the physics.

### Steps

A square step is a wall as tall as a block, and a contact model alone does not make such ground drivable. The raycast model's wheels find the lip, so a build whose wheel radius is about the step's height climbs it when its drive reaches wheels that grip. Where every divider is open, a lightly loaded wheel races the engine to its redline, so only a coupled transfer case or through-drive axle holds it to the others. So a step stays physical with no climbing aid, and the ground eases it instead; see `docs/decisions/0013-ramps-over-voxel-steps.md`, "Decision".

## Cross-engine agreement

A recorded drive must not be trusted across machines until the contact models agree across engines; see `test/browser/vehicle-driving.mjs`, `runContactReplays`, and `test/fixtures/vehicleContactReplay.ts`, `runContactReplay`. Engines round transcendental math differently in the last bit, so the contact models, the car model and the body's start rotation use only exactly rounded arithmetic, with angles from `packages/engine/src/core/exactTrig.ts`, and the agreement stage has no model exemptions. Its scenarios drive each of the driver's inputs, a hand-shifted box through a stall and a restart among them, and each way of hanging a wheel, because each reaches different contact and driveline code. The camera and the look-ahead circles use engine math, since only the view and what streams to it read them.

## Handling probes

A handling change is judged by how the same builds move on the same ground before and after it, so the probes, in `test/vehicleHandlingBaseline.test.ts` and `test/vehicleDrivelineProbe.test.ts`, print figures with no threshold; only a probe whose threshold its build's parts set is held to one (see `docs/vehicle-feasibility.md`, "Traction probe"). A threshold from an earlier run would turn one stage's tuning into the next stage's regression. They are manual runs behind the sweep flag (`test/sweeps.ts`, `sweepGroup`), not browser stages, because the figures come from the contact model and not from a renderer or an engine. The printed tables belong in the PR that moves them: they drift with every tuning change.

- **Crossed ground** (`crossed ground probe`) drives matched pairs slowly over ground whose sides rise in alternate cells, because a diagonal pair up while the other is down is what makes a suspension that cannot articulate hang an axle. It reports loads as well as hung wheels, so a change in how wheels are supported shows before a wheel hangs.
- **The twins** (`mods/skelly.deadvox.scenario.vehicle-track/vehicles.jsonnet`, `independent`, and `packages/mods/skelly.ground-vehicles/military-truck.jsonnet`, `bogieTruck`) differ only in what the wheels rest on, because a pair that differs in more than its support would show those differences instead.
- **Overturns at speed** (`overturn at speed probe`) tries a full-lock swerve and rises at several offsets, because where a wheel meets the edge decides whether a build tips. It classes each overturn by how the build first tipped: one that was thrown off its wheels by the rise is under no roll threshold, and one that tipped on its wheels is compared with the side slope its stance gives (`packages/engine/src/core/vehicleStability.ts`, `stanceOf`), so a physical roll is kept rather than hidden by less grip. The loads are content (`mods/skelly.deadvox.scenario.vehicle-track/vehicles.jsonnet`, `loaded`), so the probe invents no mass. The roof loads are beyond any real rating, chosen to show where a car starts to tip, so they are reported apart.
- **Steady turn** (`steady turn probe`) reads the sideways g at full lock, because a road tyre's grip is about one g, so a build reading several has grip no tyre has.
- **Braking** (`braking probe`) stops each build empty and loaded, because a brake that is a torque on a part stops the heavier twin later, so the twins differ by their load alone.
- **Driveline** (`driveline probe`) runs each driven build from rest at full throttle: a wrong ratio or final drive shows as a speed it never reaches or a gear it never leaves.

## Traction probe

The traction probe and the rollover probe are held to a threshold, because their thresholds come from the build's parts and not from an earlier run. The traction probe's comes from `packages/engine/src/core/vehicleTraction.ts`, `tractionOf`, which lives in engine core beside the powertrain whose split it reads, so a later contact model is held to the same figures. A retune moves the prediction and the measurement together, so the probe fails only when a contact model loses or invents drive the parts do not explain. Rolling resistance, which no part states, is a constant until parts carry it (#2393).

A manual box's start grade is the steepest grade it pulls away up together with every gentler one, because pulling away up one grade says nothing of a gentler one: as the grade leans the weight from one axle to the other, tyres may spin up a steep grade and not up a gentler one, leaving a band of grades on which the clutch slips too long.

A grade is made by leaning the bench's gravity, because a voxel ramp makes only grades of one block in a whole number and adds seams; see `test/vehicleContactTraction.ts`, `pullingAway`. The bands (`LAUNCH_BAND`, `gradesAround`) are as wide as what the prediction leaves out needs: the suspension's pitch, the tyre's build-up of slip and the slack the tyres take up. Where the prediction cannot say which tyre spins first, the probe holds the gear to no grade it must climb rather than widen the band for every gear. A body that leans off a wheel on the steepest grades falls short of the prediction, which the rigid lever rule does not foresee.

Only the raycast model is held to the bands: the arcade model caps its drive and reads steepness from the world's up, which a leaned gravity does not move. One hand-shifted build is checked per change and every driven build in the sweep, to keep the default run cheap.

## Rollover probe

A build's stance (`packages/engine/src/core/vehicleStability.ts`, `stanceOf`) says from its wheels and its centre of mass the side slope at which its centre of mass leaves the ground its standing wheels cover: its static stability factor, read along the lean so a tapered stance tips where its centre of mass crosses the edge it leans towards.

A real build tips a little short of its stance, because its springs and tyres let the body lean out: a tilt table lifts a vehicle's uphill wheels 8 to 18 per cent short of its static stability factor (Heydinger et al., "Measured vehicle inertial parameters", SAE 1999-01-1336, table 4). So the probe leans the bench's gravity slowly, as a tilt table tilts (`test/vehicleContactRollover.ts`, `onTiltTable`); a slope set at once throws the body over its springs, and a tall build on soft springs then tips well short of the slope that holds it still. The band it allows (`STANDS_UP_TO`, `TIPS_BY`) leaves room for springs softer than a road car's. It reads the whole uphill side's lift, because one wheel leaves the ground early where one axle resists roll more than its share of the weight.

A tyre swept as a cylinder across voxel cells at a slant can slide through the seam between two cells and report lower ground, which threw a wheel up in a gentle turn; the probe's voxel turn keeps that seam closed. Only the raycast model is held to the probe, since the arcade model never leans.

## Meshing ahead

A car at speed outruns the meshing of a disc centred on the view, so the meshed circle is led ahead of a driven car (`packages/presentation/src/vehicle/lookAhead.ts`, `LookAheadCircles`). It keeps the disc's radius and moves only its centre, so it never meshes more than the disc, and only what the view meshes, reveals and generates takes it (`packages/engine/src/game/streamer.ts`, `Streamer.update`): the circle is a rendering budget and must not change what the world simulates. It leads by about the car's travel over the time the streamer takes to mesh the ground entering it, but still holds a near circle around the view, which keeps ground under a mirror, a nearby shadow and a turned head. The centre eases toward its lead and snaps to a grid with hysteresis, so a turn or a stop does not drop a ring at once.

A view arc, a short circle around the view and a sector ahead within the disc's budget, was rejected because its gain was reach past the view radius, which the circle also gives, and it paid for its shape by re-meshing on every turn and leaving voids beside the view. Meshing the disc in an order that favours the velocity was rejected because it starved the screen's sides.

The far screen edge is accepted: with the look turned to its limit, the edge past a right angle from the velocity can show void near the fog's end. A low sun needs a check by eye, since terrain left out behind the view casts no shadow.

`test/lookAhead.test.ts` protects the circle's rule and `test/streamerRadius.test.ts` that a shaped view meshes only its shape. `test/lookAheadStreaming.test.ts` compares the disc and the circle on a simulated clock under the sweep flag, because void and throughput cannot be judged by hand.

## Still open

The obligations in `SLICE-6.md`, "Driving and unattended motion" remain open: unattended coasting after regional departure, including budget and deterministic coarse-transition proof; loaded hoist; and exit from a moving vehicle together with unattended motion. The probes implement no regional departure, bystander damage, occupant exit, suspended load, save/replay continuation or production residency seam. Engine selection does not waive these obligations.

## Missing production seams

The deterministic math module required by `docs/decisions/0008-deterministic-world.md`, "Decision", is a missing core seam, not supplied by the moving body; #2148 owns it. The vehicle code's `packages/engine/src/core/exactTrig.ts` serves only vehicle motion and is not that module. Authoritative project code needs the module's exact-rounding implementation and agreement proof before using transcendental math; the wider call-site migration needs a separate owner.

`tools/simulationFingerprint.ts`, `FEASIBILITY_ENTRIES`, classifies the experiment in a separate source graph, not production identity or debug-excluded code. The production Rapier supply is a core seam: product code reaches `vendor/rapier-f64` only through `src/core/rapier.ts`, `awaitRapier`. `tools/simulationFingerprint.ts`, `collectSimulationSourceGraph`, hashes the WASM bytes, bindings and `vendor/rapier-f64/provenance.json` into every identity graph it walks, and rejects a vendor import by any module other than the seam and the supply's own generated files, so a bypass cannot enter simulation identity unnoticed. The feasibility experiment keeps its direct loads (`src/feasibility/driving.html`, `test/vehicleDrivingFeasibility.test.ts`, the driving browser stage, `tools/rapier-f64/local.mjs`, `runLocal`); those files are outside both identity graphs. The browser artifact digest is diagnostic identity, not that integration.

The vehicle seam must not import debris sleep or expiry. `test/vehicleFeasibility.test.ts` protects caller partitioning and continued unforced momentum without changing debris's presentation contract.
