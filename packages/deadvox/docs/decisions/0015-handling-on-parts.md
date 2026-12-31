---
read_if:
  - you build or change vehicle handling (suspension geometry, sway and roll, tyres and brakes, or the driveline)
  - you add handling data to a vehicle part, or decide which part carries it
  - you decide where handling code lives, or what of it a contact model owns
  - you retag a car's steered wheels, rewire its drive links, or change who shifts, starts or brakes it
  - you ask why a swapped engine or a stripped axle changes how a car drives
tags: [deadvox, adr, vehicles, driving, handling, content]
---

# 15. Handling from the parts, in runtime modules

**Status:** accepted; the handling modules are built ahead of Slice 6's integration.

## Context

A car runs and handles by the parts fitted; see `DESIGN.md`, "Vehicles". What no part
states is a stand-in: one drag coefficient and air density stand in for every
body (see `packages/engine/src/core/vehicleResistance.ts`, `resistanceOf`), and shared suspension and tyre
constants serve every wheel whose parts state none (see `src/vehicleMotion/raycastModel.ts`,
`RAYCAST_TUNING`). The parts already say which wheels steer, and a wheel takes that role from its support
chain; see `packages/engine/src/core/vehicleCarModel.ts`, `resting`.

## Decision

Handling (suspension geometry, sway and roll, tyres and brakes, and the driveline) is
production code from its first line, and its data is content on the parts.

- **Data on the part that has the property.** The engine carries its torque curve and its
  engine braking, the gearbox its ratios, an axle its final drive, suspension kind,
  anti-roll and damping, a sprung part its spring rate, the part a wheel rests on or a track runs round its brakes and
  handbrake, and a part that divides the drive between axles its split, whether its
  outputs turn together and its low range. The
  fields belong to the part's `vehicle` block in the shared item schema
  (`packages/engine/src/core/schema/items.ts`, `ItemSchema`), each paired with the
  capability that gives the part its role and checked as a lifting part's rated load is
  (`packages/engine/src/core/vehicleBlueprint.ts`, `ratingIssue`). No handling data sits on a
  build, a blueprint or a class of vehicle, and none is inferred from where a part sits.
- **Read through the supports.** A wheel reads what its axle says along its support chain,
  as it reads its steered role; what the whole car has, its engine and gearbox, comes from
  the parts fitted. A part that the chains of several wheels pass through couples them, as
  a beam axle or a bogie does, so the suspension kind is the axle's data, not the wheel's:
  only axle parts carry it, the axle on a wheel's chain decides it, and a wheel with no
  such axle on its chain is independent. A strut says nothing of the kind, because one
  strut part serves both a beam axle and an independent corner.
- **Drive follows drive links.** A wheel is driven when a chain of drive links reaches it
  from the engine through the gearbox, the shafts and its axle, not by a flag on the axle,
  so a car stripped of an engine or a shaft loses the drive past it. The supports cannot
  carry this: a part rests on whatever holds it up, which is not where its drive comes
  from.
- **One admission of the drive.** The links belong to the build's sites, and one rule
  admits them with the parts fitted at them
  (`packages/engine/src/core/vehicleDriveline.ts`, `admitDrive`) wherever a build comes
  into being or changes: a blueprint as it loads, a live build as it is registered, as a
  part is fitted or taken off, and as a save is restored. The plan reads only a drive
  that rule admitted (`packages/engine/src/core/vehicleDriveline.ts`, `DriveTopology`).
  A vacant site interrupts the drive past it; a part that cannot carry the links its
  site is wired with does not fit there, and a save that holds such a drive is refused.
- **Runtime modules, free of Rapier.** The modules sit in the runtime package's core beside
  the vehicle model (`packages/engine/src/core/vehicleBlueprint.ts`, `assembledVehicle`)
  and are reached through `packages/engine/src/vehicles.ts`. They turn what a contact model
  measured at each wheel into forces; the contact model casts the wheels and applies those
  forces. No handling logic lives under `src/debug/`.

The boundary with Slice 6 is in `SLICE-6.md`, "Driving and unattended motion".

## Reasons and limits

Data on a build would make an engine swap or a stripped part leave handling as it was,
which `DESIGN.md`, "Vehicles", rules out; on the part, a swap changes the car with no code
path, and a mod tunes a car by authoring parts. The split sits on the part that divides the
drive, not on a shaft, because a shaft only carries drive and one shaft part serves builds
that divide nothing.

A build changes by its parts long after its blueprint loaded, so the drive is admitted
again each time, by the rule content meets: otherwise a refit or a save could hold a drive
that authored content is refused for, and the plan would have to guess at it. Taking a
part off is ordinary work, so the drive past its vacant site simply stops. Fitting a part
that lacks an output its site's dependants name, or that gears down only some axles, is
refused as any part that does not fit is: the player is told and nothing changes, rather
than the build standing with a drive no rule describes.

A part that divides the drive says whether it couples its outputs
(`packages/engine/src/core/schema/items.ts`, `coupled`), because a division by fixed
torque shares alone leaves every shaft free to turn at its own speed: a wheel that lifts
or slips races, the engine's revs follow it to the redline, and the limiter there passes
only the torque that holds the racing wheel, which leaves the wheels that grip as little.
A transfer case with no differential has no such freedom, so it is the case that says so.

A differential the driver can lock is a different datum on the part that holds it
(`packages/engine/src/core/schema/items.ts`, `lockable`): between the outputs of a split, or
between the ends of an axle, which belong to one leg and so cannot be coupled by any split.
The part states which of the three it is, because a build's geometry does not: an axle
stripped of its steering is still the front one. It is a choice and not a fixed coupling
because a locked differential gets a build off ground that leaves a wheel hanging and makes it
fight a tight turn, which is the driver's trade to make. The fleet's centre differentials come
locked, as four-wheel drive for the rough, and a part says what it comes with. The locks are
one selector that takes them in a fixed order and releases them all at any speed. A stage
engages only while every shaft it joins, taken by itself, turns too slowly to turn the engine
at its idle, the bound a range change has below and for the same dogs
(`packages/engine/src/core/vehicleDriveline.ts`, `Powertrain`, `changeLocks`). A locked differential and a
fixed coupling are settled alike. The coupling passes torque
between the outputs and adds none (`packages/engine/src/core/vehicleDriveline.ts`,
`couplingsOf`), so the engine's torque at the wheels and a lifted wheel's bound stay what
the open driveline gives. It asks the contact model how each wheel answers to torque
instead of assuming a free wheel, because only the model knows which wheels the ground
holds; a model that turns no wheel of its own has nothing to couple. What it would pass is
tried on the wheels and scaled back until no shaft it speeds up ends the step faster than
one it slows (`packages/engine/src/core/vehicleDriveline.ts`, `shareKept`), because a tyre
or a brake that holds a shaft lets go under enough torque, and a shaft that ran past the
ones that gave to it would end with energy the coupling added. Torque that goes from a
faster shaft to a slower one only takes energy out, so holding that order is the bound
whatever the wheels do, where measuring the answer more closely is not: parts of unlike
ratio or wheel may share one coupling. The shafts then end such a step short of one speed.
Taking the engine's speed from the grounded wheels alone is not the remedy, because it
leaves a lifted wheel's spin without a bound.

A coupled part fed alone from an output of another coupled part, directly or through
shafts that only carry the drive on, makes one coupling with it
(`packages/engine/src/core/vehicleDriveline.ts`, `DriveCoupling`). Two couplings, one
inside an output of the other, would not lock the shafts: the outer one shares its
output's torque by fixed gains, and so hands a lifted axle back what the inner one took
from it.

A low range is one ratio on the part that has it
(`packages/engine/src/core/schema/items.ts`, `lowRange`) and gears down the whole drive
behind the box, so a build is refused when the drive to any of its axles goes round that
part (`packages/engine/src/core/vehicleDriveline.ts`, `admitDrive`). A range that
geared only some axles would turn coupled shafts at unlike speeds, which no real case
does, and one ratio for the whole drive leaves the split and the couplings as they are in
either range. The high range is direct: a real case's high gear is folded into the final
drives, so the ratio is the real low gear over the real high one and a build without the
part drives exactly as one in its high range. The range changes only while the wheels
turn the engine slower than its idle in first gear of the low range
(`packages/engine/src/core/vehicleDriveline.ts`, `Powertrain`, `changeRange`), because
the dogs of a real case have no synchromesh and a change at speed would grind or wreck
them; a refusal is kinder than damage no part can yet take. The bound comes from the
build's own engine and gears, so it needs no tuning value of its own and a lower range
or a shorter first gear tightens it.

A brake is the torque its part can hold, not a deceleration, because a deceleration stops
every build in the same length whatever it weighs: the load a build carries then costs it
nothing on the pedal. A torque is a force at the rim, so the same brakes stop a loaded
build later, and a build whose brakes hold more than its tyres grip locks its wheels
instead of stopping sooner. The torque is a cap and does not fade with heat. Fade alone
does not tell a heavy build from a light one: brakes strong enough to need it lock the
wheels, a locked wheel puts no heat into its brake, and both builds then stop by their
grip. Fade shows weight only on a brake that is already near the cap, where the cap has
done the telling, and it adds a heat per wheel that a save, a replay and a fingerprint
must carry, and a first stop unlike the fifth. Heat can be laid on the cap if repeated
stops are ever to matter. The braking probe measures the choice; see
`docs/vehicle-feasibility.md`, "Handling probes".

The part a wheel rests on carries the brake, and only that part
(`packages/engine/src/core/vehicleBrakes.ts`, `brakesOf`): a brake further down the chain
would hold a bogie's beam, not a wheel. The handbrake is a second torque on the same part,
so it holds the axle whose part states it and no other; a rule that reads the driven
wheels instead would put a front-driven car's handbrake on its front. A sprocket's brake
holds its track's band, which turns as one body at one speed and passes the brake to the
ground through every wheel it rests on, each as far as its own load grips, as it passes the
drive (`packages/engine/src/core/vehicleWheel.ts`, `bandStep`). Shared out to the wheels,
each braking on its own, the share of a wheel in the air would be lost, and so would the
share of a wheel that braking unloads and locks while the loaded wheels still grip: a
tracked build would stop by how much of its band touched and by how far braking moved its
weight, not by what its parts state. Which parts a build carries is the build's to say,
so a build that drives is checked whole for a pedal brake and a handbrake on parts its
tracks or its wheels outside a track rest on (`packages/engine/src/core/vehicleBlueprint.ts`,
`brakeIssues`), the same reach the brakes are given: one without could not stop, or could
not be left on a slope, and a brake behind the wheels a band turns would hold nothing. No brake comes on by
itself when the pedals are released. A car that is let go rolls against its engine, its
tyres and the air, and one left on a slope is held by its handbrake: a brake nobody
applied would stop a coasting car in a few lengths and read to every tyre as a wheel near
locking.

A locked wheel's push on the ground is worked out from its rim after its brake has held it
(`packages/engine/src/core/vehicleWheel.ts`, `heldRate`), because a coupled driveline
turns a held axle backward within what its brake holds, and a push taken from that turn
would shove a parked car downhill. A tyre standing on a slope yields a little each step
under a slip law that needs a slide to make force, so it keeps what it has yielded and
pushes back by it (`packages/engine/src/core/vehicleTyres.ts`, `tyreCreep`), read from how
far the body moved and not from its velocity: the solver adds gravity in parts through a
step, and a body at rest ends each step with a share of it that it never moves by. What it
keeps is its tread's strain, a spring whose length is the tyre's relaxation length, which
the tyre part states (`packages/engine/src/core/schema/items.ts`, `VehicleTyreSchema`),
because a real tyre's strain does not depend on the rate a solver steps it at. The
spring's push acts on top of the impulse that stops the tyre's motion
(`packages/engine/src/core/vehicleTyres.ts`, `creepPush`), so a held car comes to rest
where the spring meets the pull on it at any step rate, and gives back no more than it
stored. The rest point does not depend on the rate, but the settling does: the spring is
stepped explicitly, so it settles only while one step's fall under the tyre's grip, μ·g·dt² over
its peak slip, is small beside its relaxation length. At the physics rate that fall is a
few centimetres, and measured relaxation lengths, a tenth of a metre and more, clear it.
The speed below which a tyre counts as standing is not tyre data but a switch
between the two readings of one tyre, so it stays in the engine
(`packages/engine/src/core/vehicleTyres.ts`, `STANDING_SPEED`).

Steered wheels turn about one centre on the line of the unsteered axles
(`packages/engine/src/core/vehicleSteering.ts`, `steeringOf`), found from where the wheels
sit, so a build's wheelbase and track set its inner and outer angles with no datum of
their own. Axles in tandem cannot all point at that centre, so the centre lies between
them and each scrubs sideways through a turn, as a real bogie does.

A wheel takes its role from its support chain (wheel, hub, axle), so `steered` belongs on
the steered axle or knuckle, never inferred from position. A support chain cannot say
which axle a shaft feeds, which is why drive follows links. The steering wheel carries
`steering_control` and the gearboxes `transmission`, so the driver's seat is the one
nearest the wheel. A road car, one with a steering wheel, has at least one driven wheel
and steered wheels ahead of the middle of its wheels. A build is tracked because a
fitting of it carries `track`, not because of what it is called or where its wheels sit,
and a track is driven when it rests on something a drive link feeds. A build with a
driven track on each side steers by them, so it needs no steering wheel, and its driver's
seat is its foremost one. The steer is added to one side's drive and taken from the
other's (`packages/engine/src/core/vehicleWheelDrive.ts`, `driveEffort`), since a new
control would only split what one axis already says, and with no throttle the build turns
where it stands. A track run backwards to turn is not in reverse gear.

Spring rate and damping come from the share of the mass the centre of mass puts on each
wheel, so a heavy or rear-heavy build differs with no tuning, and there is no bump stop,
since a travel limit launched the car. A wheel takes the spring rate of the nearest part
under it that states one (`packages/engine/src/core/vehicleSuspension.ts`, `springsOf`). A
softer spring lets a wheel hang further below its parked height, so it stays on twisted
ground: a wheel that leaves the ground takes an open differential's drive with it and
strands the car. Ordinary road cars' parts state a soft rate for that reason, at the price
of more roll and pitch. It widens what a car can cross and does not remove the limit. Parked
ride height does not depend on the rate. Every damper reads the body's motion before any
spring has pushed, and every tyre before any tyre has, so the order the wheels are listed
in cannot decide whether a build turns off a step or climbs it. Wheels a solid axle or a
bogie couples hang from one beam (`packages/engine/src/core/vehicleSuspension.ts`,
`hangWheels`). The beam is massless, because a beam with mass would need a body or joint
per axle, and its articulation is a height, because engines round trigonometry
differently. An anti-roll bar only moves force from one wheel to the other
(`packages/engine/src/core/vehicleSuspension.ts`, `barDamping`): a tyre cannot pull, and
a push clamped on one wheel alone would leave the bar adding energy.

No model states a top speed: a build's engine, ratios and final drives drive it against
rolling resistance and drag, so what is fitted decides how fast it goes. Reverse is a gear
of the box, so content tunes it by one ratio. A differential is open, so a wheel off the
ground keeps its share of the torque and spins up, and the redline holds the engine as a
rev limiter does: a step passes the most drive that leaves the engine no faster than its
redline. A drive cut for whole steps would let wheelspin race far past the redline and
drop back on the next step. An automatic box weighs each gear by the net torque the step
would pass the wheels at the speed of those on the ground, as a transmission that detects
wheelspin does, and one rule reading one speed keeps the box from shifting up and back
down every step or two. Who shifts is the gearbox part's data, because it is a property of
the box. A hand-shifted box holds the gear asked for, shifts with an automatic clutch and
refuses a gear that would turn the engine past its redline or backwards, since no engine
damage yet makes a wrecked engine a choice. The clutch may slip only for the box's slip
allowance while the throttle is open and the engine would turn below idle; past it the
engine stalls. That allowance lets first gear pull away up a hill while top gear from rest
stalls. Pulling away, the slipping clutch holds the revs the pedal asks for, because
closed at idle the engine would lug the build short of its grip. See
`packages/engine/src/core/vehicleDriveline.ts`, `Powertrain`.

A car stands with its engine stopped, and the starter is its one key: held on a stopped
engine it starts it, held afresh on a running one it stops it. Only the driver, a stall or an
empty tank stops an engine, so getting out can leave one running. The handbrake is a lever that stays
as the driver left it. A build's gear, range and engine belong to the car rather than the
contact model that carries it, so nothing but the driver restarts an engine.

Handling written inside a debug harness would have to be lifted out and proven again
before the game could use it, so it starts where it stays. Vehicle simulation is a mechanism
the runtime owns, not the product; see `docs/decisions/0009-content-defined-products.md`,
"Package boundaries". The simulation core is where
[ADR 0008](0008-deterministic-world.md)'s rule on numbers holds, so the modules use only
exactly rounded arithmetic, and transcendental math waits on the deterministic math seam;
see `docs/vehicle-feasibility.md`, "Missing production seams". Kept free of Rapier, the
modules need no physics binary to load or test, both contact models can call them, and
Rapier stays behind its one supply seam, `src/core/rapier.ts`, `awaitRapier`.

The arcade model stays the feel reference of
[ADR 0012](0012-driving-contact-models.md), so handling is measured against it rather
than built into it.
