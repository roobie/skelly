---
read_if:
  - you build or change vehicle handling (suspension geometry, sway and roll, tyres and brakes, or the driveline)
  - you add handling data to a vehicle part, or decide which part carries it
  - you decide where handling code lives, or what of it the drive spike or a contact model owns
  - you ask why a swapped engine or a stripped axle changes how a car drives
tags: [deadvox, adr, vehicles, driving, handling, content]
---

# 15. Handling from the parts, in runtime modules

**Status:** accepted; the handling modules are built ahead of Slice 6's integration.

## Context

A car runs and handles by the parts fitted; see `DESIGN.md`, "Vehicles". The drive
spike's car models are stand-ins: one drag coefficient and air density stand in for every
body (see `src/debug/driveSpike/driveline.ts`, `drivelineOf`), and one set of suspension and tyre
constants holds every car up (see `src/debug/driveSpike/raycastModel.ts`,
`RAYCAST_TUNING`). The parts already say which wheels steer, and a wheel takes that role from its support
chain; see `src/debug/driveSpike/carModel.ts`, `resting`.

## Decision

Handling (suspension geometry, sway and roll, tyres and brakes, and the driveline) is
production code from its first line, and its data is content on the parts.

- **Data on the part that has the property.** The engine carries its torque curve and its
  engine braking, the gearbox its ratios, an axle its final drive, suspension kind,
  anti-roll and damping, and a part that divides the drive between axles its split,
  whether its outputs turn together and its low range. The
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
  forces.
- **The spike is a bench.** It drives and measures the modules; no handling logic lives
  under `src/debug/`.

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
A transfer case with no differential has no such freedom, so it is the case that says so,
and a lockable differential is the same datum on another part. The coupling passes torque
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

Handling written inside the spike would have to be lifted out and proven again before
Slice 6 could use it, so it starts where it will stay. Vehicle simulation is a mechanism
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
