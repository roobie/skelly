---
read_if:
  - you add a vehicle part, capability or vehicle blueprint to content
  - you change how a cargo space or its load is reached
  - you add a mount, or change which parts fit a vehicle's place or why one is refused
  - you change vehicle exports, the content vehicle loader or saved vehicle state
  - you start the vehicle slice proper, such as driving, wheel roll, moving parts, wear or vehicle rendering
  - you derive vehicle behavior from its parts, such as noise, mass or storage
  - you build or save a vehicle with no blueprint
  - you change the crane truck, its lifting rule or the troop carrier's crew space or stowage
  - you pick a real vehicle as the reference for a new one
  - you change what a fuel tank holds, or fill a parked vehicle's tank
  - you change what an engine burns, when it stops, or why a car refuses to start
  - you change what "Work on" says a vehicle lacks to drive
  - you change what a start takes from a battery, or how a running engine charges it
  - you fit a part that draws a fuel cap, or change which tank a cap fills
  - you stow a vessel in a vehicle's load-out, or change how full a stowed vessel comes
  - you park a vehicle in a layout, change the ground a parked vehicle stands on or park one with parts open
  - you change how a vehicle's stowed kit is drawn, where it sits in its slot, what it blocks or how it is picked
  - you change how the player gets in, rides in or gets out of a vehicle
  - you change a hull, a roof or what stands on them, where a player climbs and reaches a hatch from above
  - you change the physics of a moving vehicle, or the terrain colliders under it
  - you change what taking a car's wheels off or putting them on does to where it stands
  - you change what a wreck is missing or how worn it is, add a vehicle state or a part group
---

# Content vehicles

Vehicles are content: a part is an item with an exported model, and a blueprint places parts. The design goal and its
rules are in [DESIGN.md](../DESIGN.md#vehicles); the first playable scope is in [SLICE-6.md](../SLICE-6.md). This doc
holds the reasons behind the content rules, and the lessons the vehicle slice proper starts from.

## Decided

- The saloon is the everyday car, because a mid-size family car is what a survivor most often finds.
- Vehicle noise comes mainly from the engine; chassis and hull may contribute.
- A build owns its fittings, each part type has one item id, and a mirrored fitting stores its own position.

## One vehicle model

The content model is the only vehicle model, and no vehicle is authored in code. Two code paths that model one concept
drift apart, and a vehicle written in code is a second copy of a look the assets release already holds. Features
content lacks, such as part noise and a rider point, are added to content when a reader needs them.

Everything that looks like a vehicle is one, and no furniture draws or blocks as one. Scenery that only looked like a
car would be a second model of it with its own drawing, collision and removal, and a player who saw a wheel on it could
not take it off. Whatever this costs to draw is met by drawing vehicles more cheaply, not by exceptions.

A build owns its fitting state, so a build can omit or change fittings without a second model, and two vehicles of one
blueprint change independently. A part type is an item, so a removed part stays the same type across vehicles. See
`packages/engine/src/core/vehicleInstances.ts`, `VehicleBuild`.

A build's blueprint is optional: it is where a factory build starts and what names it, not part of what the build is,
so nothing about the build's shape, collision, service or site names reads it. That keeps scratch-built frames, the
#322 follow-up in `SLICE-6.md`, "Deferred work and its trigger", open. How builds and sites are named is in
`DESIGN.md`, "Names".

Support keeps editing from leaving parts floating. Those refusals are editing rules, not impact detachment, which must
cascade through unsupported dependents while keeping surviving items, as
`SLICE-6.md`, "Condition, appearance and attachment", specifies. See `packages/engine/src/core/vehicleBlueprint.ts`, `supportProblems`, and
`packages/engine/src/core/inventory.ts`, `Inventory.vehiclePlacementRefusal`.

## Export contract

A vehicle part's exported model carries its physics, so disassembly, inventory and fitting share one identity and the
game never evaluates authoring shapes. A blueprint names parts by item id in the shared model frame
(`packages/skelly-assets/docs/decisions/0002-model-frame.md`, "Decision"), so a mod adds a compatible part or host with
data alone. See `packages/engine/src/core/schema/items.ts`, `VehicleBlueprintSchema`.

Capabilities are a closed vocabulary because each one needs game code to mean anything, so content naming another is
refused rather than ignored. A capability carries only the numbers its reader needs, added when that reader lands. See
`packages/engine/src/core/schema/items.ts`, `VEHICLE_CAPABILITIES`.

Driven and steered belong to the part type, not the fitting, so converting a vehicle's drive means swapping a part,
which is also a gameplay hook: finding a driven axle.

A track is a capability of its own and not a wheel, because a band has no axle or radius and a reader that rolls on
wheels would roll on it wrongly. What the band rests on is what it runs round, so its supports alone say which sprocket
drives it and which wheels carry it, and a build that loses a track loses that side's drive with no second flag to keep
in step. The support rule then orders the work as a real track does: a band runs round what it rests on, so it comes
off before a sprocket, idler or road wheel under it does, and it goes on only once every one of them is fitted. See
`packages/engine/src/core/inventory.ts`, `Inventory.vehiclePlacementRefusal`.

Structure is marked explicitly so code can tell a supporting part from one whose capabilities were forgotten, and an
empty list can later be refused as an authoring mistake. Getting in and moving are separate: a bonnet moves without
being a way in, and an open cart is a way in without moving.

Spin belongs to the fitting rather than the part, because a spare wheel stowed on a rack does not roll, and it is no
exported motion, because it has no stop to open to. A track band does not spin, because its links scroll around the
wheels rather than turn about one axle. A spinning part's radius comes from its exported collision, so a reshaped wheel
needs no second number to stay in step. See `packages/engine/src/core/vehicleBlueprint.ts`, `rollingRadius`.

Left and right parts are one item, mirrored by the slot, so one inventory item fits either side; a handed part therefore
cannot refuse the wrong side. Part collision stays one axis-aligned box per solid until the physics solver needs a
convex hull, which is cheap to add because the schema slot is already per part. Attachment points get a direction and
fittings a rotation the first time a fitting must align; the change only adds fields.

Broken vehicle content is refused like any other broken content, dropping the file that authors it, so a half-valid
vehicle never loads; see `packages/engine/src/core/vehicleBlueprint.ts`, `vehicleContentIssues`. Mass and centre come
only from the export, so there is one physical authority, and a far-side twin needs no second export; see
`packages/engine/src/core/vehicleBlueprint.ts`, `placeFitting`.

Until VAT ships in #323, hand-written content blueprints stand in for its output, so the contract does not wait on an
editor. VAT must write the same shape.

## Proportions

Each vehicle follows a real reference at its published dimensions, so sizes are a dependable yardstick, while its
in-game name stays generic, because a manufacturer or model name in content would claim a specific vehicle. Where a
reference publishes no dimension, the vehicle takes the nearest published one and says it is an estimate. The
references:

- the 4×4: a 1970–79 Range Rover Classic two-door;
- the pickup: a Toyota Hilux N80 regular-cab long-bed 4WD;
- the saloon: the mid-size class of the Ford Mondeo Mk3;
- the hatchback: a Volkswagen Golf Mk4 five-door;
- the crane truck: a light cab-over truck of the Mitsubishi Fuso Canter class with a deck-mounted telescopic boom;
- the motorbike: an early Honda CG125;
- the box van: no single model, but the sizes common to European 3.5-tonne chassis cabs with a dry-freight box, because
  the commonest van a survivor finds is the class;
- the eight-wheeled troop carrier: the Stryker family, as visual reference only.

Sources: [Range Rover Classic](https://en.wikipedia.org/wiki/Range_Rover_Classic),
[1981 four-door elevation](https://getoutlines.com/blueprints/26562/1981-land-rover-range-rover-3.5-v8-4-door-suv-blueprints),
[Hilux model range](https://www.pakwheels.com/new-cars/toyota/hilux/1988-1997),
[1989 Hilux](https://www.carsales.com.au/research/toyota/hilux/1989/no-badge),
[Hilux 4×4 specifications](https://itstillruns.com/1989-toyota-4x4-truck-specs-7657039.html),
[N80 elevations](https://getoutlines.com/requests/3395/1992-toyota-hilux-v-4wd-drawings),
[Mondeo Mk3](https://en.wikipedia.org/wiki/Ford_Mondeo_(second_generation)),
[Mitsubishi Fuso Canter](https://en.wikipedia.org/wiki/Mitsubishi_Fuso_Canter),
[Honda CG125](https://en.wikipedia.org/wiki/Honda_CG125),
[CG125 specifications](https://motodealers.co.uk/bikes/atlas-honda/cg125/2012/specs),
[scaled side view](https://the-blueprints.com/vectordrawings/show/25351/honda_cg_125_ml_today),
[Stryker family](https://en.wikipedia.org/wiki/Stryker), [Golf Mk4](https://en.wikipedia.org/wiki/Volkswagen_Golf_Mk4)
and [Golf Mk4 dimensions](https://www.carexpert.com.au/volkswagen/golf/2001/dimensions).

A transport vehicle's crew space must fit a crouched player from the rear opening to the driver's station, so walking
inside can come later without a resize. The sizes come from the player's own definitions, not from the blueprint. See
`test/troopCarrier.test.ts`, "the troop carrier’s compartment".

A troop carrier stows its crew's kit and ammunition, because without storage it reads as an empty shell, and its stowage
stands clear of the crouched walk. A storage part with a fixed inside, such as a rack or a locker, carries an authored
item container, because its design sets that inside; cargo space is sized by the load floor it is marked out on, which
would bend a rack into a floor-area shape it is not. A rack of slots takes up to one item a slot whatever the item's
size, as a board stack does. Items inside are cargo, never fittings, and what a wreck's stowage holds is a loot
decision, not a vehicle one. The troop carrier has its own content file because its racks depend on the firearms pack
and no other vehicle does, so loading the other vehicles needs nothing from that pack; the fire engine has its own file
for the same reason, since its lockers stow another pack's kit. See
`packages/mods/skelly.ground-vehicles/troop-carrier.jsonnet`, `rifleRack`, and
`test/troopCarrier.test.ts`, "the troop carrier’s stowage".

A locker whose model has stowage slots gets one pocket a slot, built from the release, because a slot is a save
contract and a pocket that drifted from its slot would load into the wrong place
(`packages/mods/skelly.ground-vehicles/vehicles.libsonnet`, `stowageContainer`). A slot seats one item by a word the
slot accepts, read from both models, so the hook made for a tool takes any tool that hangs and nothing else
(`packages/engine/src/core/stowage.ts`, `slotRefusal`); whether the item stays inside the slot's envelope is not checked,
because items keep no bounds yet. The factory load-out is the game's own, since the release's kit is not all in the game
(`packages/mods/skelly.ground-vehicles/fire-engine.jsonnet`, `fireEngineStowed`), and a slot that will not seat it
stops the spawn, as required furniture stock does.

A vessel the load-out stows comes as full as a draw from its fitting's spread, so a found vehicle's jerry can holds
whatever it was left with rather than a factory-full can. Every stowed vessel that leaves its factory holding liquid
needs a spread, and validation refuses a load-out without one, so no new vehicle gets a full can by forgetting the rule
(`packages/engine/src/core/vehicleBlueprint.ts`, `stowedFillIssues`). The draw is keyed by the world seed and by the
vehicle's placement, the fitting and the slot, never by build order, so one world always builds the same load-out and
adding a fitting shifts no other can (`packages/engine/src/core/fill.ts`, `loadOutFillStreamId`). The drawn level is
the can's own state from then on, kept by the save like a fill the player pours. A parked vehicle's placement sets what
its own fittings hold, such as the Holdout 4×4's low tank, and never how full its load-out's vessels are: a wreck's
state thins the kit, and how full a vessel that stayed is comes from the blueprint's own spread. A start that needs a
known can level puts the can in its own kit, whose fill it sets.

Kit in a slot is drawn with its own look, its seat mated to the slot as ports mate
(`packages/skelly-assets/docs/decisions/0017-stowage-slots.md`), inside its part's posing group, so a part that swings
or is carried takes its kit with it. A far twin's kit stands at the reflected slot turned half a turn, never reflected,
because an item is a real thing rather than a mirrored part. Where kit sits is the engine's, so whatever later places or
reaches kit by its slot reads the same pose (`packages/engine/src/core/stowage.ts`, `seatedPose` and `stowedKit`). Kit
behind a shut closure is drawn too, as a swing keeps the drawing: leaving it out would mean changing the drawing as
each swing starts and ends. The cost is the draws the closure hides. See `test/stowedKit.test.ts`.

What a build carries counts in its mass, centre of mass and inertia, because a loaded locker, a full tank or a full
bed is real weight out on the body. Each load needs a place: kit in a slot weighs where it is seated, so a stowable
item must have model parts; a part's own liquid and a fitted container's other pockets weigh at that part's own mass
centre, the liquid without slosh or fill height; and a cargo space's contents weigh over its floor, low down, since
loose things do not rise with the roof (`packages/engine/src/core/stowage.ts`, `stowedBodies` and `looseBodies`). A
driver weighs, with all they hold and wear, at their seat's hips: that is the one point a seat states about its
occupant, and a seated body's mass centre lies close enough above it that a point of its own would only be one more
number to tune. A parked build is read with nobody aboard. The loads besides slot kit are mass alone, with nothing to
meet, draw or aim at. A blueprint claims no mass, because its load-out is filled when it spawns
(`packages/engine/src/core/vehicleProjection.ts`, `assembledBuild`). See `test/stowedMass.test.ts`,
`test/cargoSpace.test.ts` and `test/vehicleMotion.test.ts`.

Kit in a slot blocks with what its model bakes, at that same seat, on every channel its holding part blocks and with
that part's share, because a spare in an open carrier is as solid as the carrier and obstruction is authored per part
while kit is cargo. Its boxes travel with its holding part's projection, apart from the part's own, so a swing sweeps
them and occupancy, a build's bounds, reach, the sky field and removing the part read both
(`packages/engine/src/core/vehicleProjection.ts`, `blockingBoxes`). A layout keeps clear the ground a parked
vehicle's factory kit takes up as well as its parts' (`packages/engine/src/core/vehicleProjection.ts`, `parkedBoxes`).
Kit is picked as itself, by its slot (`packages/engine/src/core/interactionPick.ts`, `nearestVehiclePart`). A model
that bakes no box, as a hand tool's does, is aimed at by the bounds it is drawn in, or its kit would be seen and never
taken (`packages/engine/src/core/stowage.ts`, `StowedBody.aim`). A tap of the use key takes the aimed kit into the
hands, by the act that takes a loose item, because what a vehicle carries is fetched to be used and the look already
says which thing is meant. A part with one slot answers as its kit, since its strap or bracket lies in front of what it
holds; a part with several does not, since its own wall cannot say which thing is meant. A hold keeps every choice the
part has, taking first (`packages/presentation/src/ui/vehicleActions.ts`, `targetKit` and `vehiclePress`). Getting in
and opening are the holder's, so its kit offers them too, and a part held in work offers none of the three, since each
would be refused (`packages/presentation/src/ui/vehicleActions.ts`, `vehicleOffers`). The player can walk under an open ring, so
it lasts only while the look finds what it was opened at, and Wield never takes a thing not asked for
(`packages/presentation/src/ui/vehicleActions.ts`, `vehicleRingAim`). A release that beats the frame closing it acts
on nothing, whatever the look has moved to (`packages/presentation/src/presentation/play.ts`,
`closesLeftVehicleRing`). See `test/vehicleKit.test.ts`. Stowing or taking out kit is a change of its
build, recorded in the store's journal, so only that build re-projects (`packages/engine/src/core/vehicleInstances.ts`,
`restowed`). A pile resting on kit does not settle when the kit alone is taken out until #2551. Kit is not stowed
where its cells would close on a body standing there, for the reason a part is not shut on one
(`packages/engine/src/game/session.ts`, `stowingInTheWay`). See `test/stowedKitBlocks.test.ts` and
`test/vehicleOccupancy.test.ts`.

A fitted container is opened from the inventory's surroundings like a bag in a pile, because what is in reach is one
list however it got there (`packages/engine/src/core/reach.ts`, `vehicleContainers`). A site `behind` a closure keeps
its contents out of reach while that closure stands shut, and a missing closure hides nothing, since taking the shutter
off is how a locker is forced (`packages/engine/src/core/vehicleInstances.ts`, `shutAway`). See
`test/vehicleLockers.test.ts`.

The troop carrier's hull is several fittings standing in for one factory-welded assembly, because fittings have no
assembly grouping yet. Its armour plates are fittings, so protection comes off and goes on like any other part instead
of becoming a hull property.

## The hatchback from content

The hatchback follows a real car because it is the common comparison reference other profiles are judged against.

A new vehicle starts on the content path, so none is authored twice. Parts alike across hosts are authored once, so a
part disassembled from one host fits another; a host's own panels are pressed for its body, so they are authored where
they sit on it. Glazing is see-through through its finish rather than a separate mechanism; see
`packages/skelly-assets/tools/packages/thing-core/src/materials.ts`, `MaterialSchema`.

The car's parts, places and supports come from its skelly-assets blueprint, so the game and the assets cannot drift
apart; the game adds only what is gameplay. The exception is what carries a door mirror, which the game must know to
move it with its door. See `packages/mods/skelly.ground-vehicles/vehicles.jsonnet`, `hatchback`.
The parts carry the blueprint's dry weight and its share on each axle, with the mass no part models as ballast inside
the suspension parts; see `packages/skelly-assets/models/vehicles/kit.libsonnet`, `ballasted`. The weight aimed at is
that of the car's class and not the followed car's own; see
`packages/skelly-assets/models/vehicles/hatchback.spec.libsonnet`, `kerb`.

A body panel is larger than a floor pile, so panels stay capped at the pile's size; see
`packages/mods/skelly.ground-vehicles/vehicles.libsonnet`, `pileSize`. The cap costs nothing until a carrying design
gives oversized parts their own carry class.

The only seated check is entry. Whether the player fits a seat is not checked, because the figure's one seated pose
(`packages/mods/skelly.body/figures-player.jsonnet`, `seatedPose`) is authored for a driver's seat, and a fit test of
every seat against it would fail benches and crew seats for the pose, not for their room. See
`test/vehicleExport.test.ts`.

## The crane truck from content

The crane truck is on the content path because heavy recovery depends on it, so its parts are disassembled and fitted
like any other vehicle's. It shares parts that fit across hosts, and keeps its own road wheel, because a light truck's
wheel does not fit a car.

Every part is its own item, because each breaks, wears and is disassembled on its own. The cost, accepted, is a long
fitting list.

The boom is telescopic, with its extension a separate part, even though that carries the most debt: a sliding stage sets
the vocabulary for vehicle motion early, before other moving parts need it.

The crane has one fixed rated load, because a fixed rating carries the least debt; a chart over reach can replace it
when lifting needs one. See `packages/engine/src/core/schema/items.ts`, `ratedLoadKg`. The rating is a load at the
boom's working reach, not a lifting moment, because a moment read as a load would let a light truck lift more than it
weighs.

A vehicle that lifts must have a stabiliser fitted, because stabilisers are a precondition for lifting, not a factor on
the rating. A reduced rating with stabilisers stowed stays open.

The rear wheels are single, which adds no debt; a twinned wheel part can come when a heavier truck needs one. The load
bed is a flat deck, so the crane sets a part down from either side or the rear.

## Lessons for the vehicle slice

### Noise comes from the build

Vehicle noise is a hearing radius, so it joins sound admission without a second unit system; see
`packages/mods/skelly.senses/senses.jsonnet`, `hearingRangeScale`. Intensity falls with the square of distance, so
source radii add in quadrature, and each fitted damper scales the total, so taking one off never makes the vehicle
quieter.

### Wear follows the part

A part's marks are laid out from its item's identity, so two parts in one condition differ, and one part keeps its
marks fitted, loose and on another vehicle, with nothing stored for them. Marks change surfaces, never shape, so they
imply no particular damage. What differs between parts lies on their meshes, so parts share material instances and
save the upkeep and uniform binding of a material each. The price is geometry: a marked copy carries its own field, so
memory grows with its vertices, and shading the marks costs by the pixels they cover. See
`packages/presentation/src/render/partWear.ts`, `withWearField`.

### An engine burns its car's fuel

Fuel is what a drive costs, so it follows what the engine did: turning itself over, which grows with the revs, plus the
work it gave at the crank. A heavy build, a hard foot or a low gear then cost more without a consumption figure per
vehicle that could disagree with how the car drives. With the pedal up and the wheels turning the engine, it is fed
nothing, as real injection does. The rates are content, on the engine, and on the simulation clock the car drives by: a
car's range must not change with the pace of days. See `packages/engine/src/core/vehicleFuel.ts`, `fuelOwed`, and
`packages/engine/src/core/schema/items.ts`, `VehicleEngineSchema`.

Every running engine is charged once a step, from the work that step really gave, whether or not anyone sits in the car
or its body is awake. An engine left idling in an empty yard runs dry. The tanks are one pool, and the part of a
microlitre a step leaves over is kept with the engine's state and saved, as rounding each step would let the error grow
with every one. See `packages/engine/src/game/vehicleMotion.ts`, `VehicleMotion`.

An engine that runs dry stays stopped until the starter is held again, as a generator stays off, so pouring fuel in
never sets a car moving by itself. The starter, the prompt at the wheel and Work on answer from one check, so none
offers what another refuses and a driver learns at the car what a press would say; see
`packages/engine/src/core/vehicleIgnition.ts`, `starterRefusal`. A running engine is never refused, as the starter
only switches it off. An engine fitted in another's place has not been started.

The starter asks only for what the engine itself needs, so an engine can be tried in a car that is still missing its
wheels or gearbox. The drive goes as far as parts are fitted, and an engine that turns no wheel runs as it does in
neutral, whatever gear is in: one rule, with no stand-in part and no second kind of engine. See
`packages/engine/src/core/vehicleDriveline.ts`, `Powertrain`. Such a car's body wakes only for what can move it, its
brakes letting it roll, and with no wheels for nothing, as it would drop on its belly. See
`packages/engine/src/core/vehicleRest.ts`, `asksToStart`.

So a running engine can still move nothing, and "Work on" judges that apart from the starter: under the starter's
refusal it names what a factory build lacks to drive. A car with any driven wheel or track gets no such line, however
badly it goes, as the line answers only why nothing moves. It names one way back, the shortest verified factory route,
since a list of every part gone would not say which to fetch first. A route goes through the first carrier the factory's
drive reaches each wheel or track by, so it is not promised to be the fewest places there could be: finding that would
take a planner for conversions no factory build makes. Where equally short routes differ only in the wheel or track they
end at, each is offered. A route counts only if the build as it stands with just those parts added drives by the
simulation's own judgement, so the line never promises what fitting would not give. Every empty place it names is
marked in "Work on", one with no work too, saying why nothing is offered there, so a player never hunts for a place the
screen does not show. A place any one of several would do is marked apart from one that is needed, so no option reads as a
requirement once the line is out of view. A build from no blueprint has no factory build to go back to. See
`packages/engine/src/core/vehicleDriveGaps.ts`, `missingForDrive`, and `packages/presentation/src/ui/vehicleSites.ts`,
`unworkedSites`.

### A car starts on its battery

A car that has fuel and a flat or missing battery does not start, so a battery is part of what a player salvages and
looks after. It is a rechargeable item like a smaller cell, so it keeps its charge when it leaves a car. The batteries
of one vehicle are one pool, and a start is taken from them as the engine catches, so a starter let go early costs
nothing. See `packages/engine/src/core/vehicleBattery.ts`, `payStart`.

A running engine gives the charge back on the simulation clock, as it burns, whether or not anyone sits in the car; it
needs no battery to go on running, so a battery taken out stops nothing until the engine is next off. See
`packages/engine/src/core/vehicleBattery.ts`, `chargeBatteries`. What a start takes and what a running engine gives are
content, on the engine (`packages/engine/src/core/schema/items.ts`, `VehicleEngineSchema`).

An engine also asks for parts of its own, to start, to run and to charge. Content names the places, as for brakes, so
the rule holds only where a build has the place; one built without it works as before. A missing starter refuses a start
and leaves a running engine alone, as a starter only turns it over. A missing fuel pump refuses the start and stops a
running engine. A missing alternator or belt stops the charging and nothing else: the batteries are no more drained by
driving than before. The air box and the radiator hoses do nothing, as engines neither wear from dust nor overheat. A
start refusal names the missing part ahead of the battery and the fuel, which would not help without it, and "Work on"
names what is missing even while the engine runs on. See `packages/engine/src/core/vehicleNeeds.ts`, `missingForEngine`.
Found vehicles don't get single engine accessories stripped off.

A parked vehicle's battery is full unless its placement gives it a share
(`packages/engine/src/core/schema/parkedVehicle.ts`, `ParkedVehicleFields`) or its wreck's state draws one
([Wrecks](#wrecks)).

### A battery from another car

A flat or missing battery is made good from another car, so a battery comes off every vehicle and fits every one. A
bonnet is a kind of part too, and one with no hinge comes off, so no battery is ever out of reach. A shut bonnet keeps
the place under it out of reach, the battery in it or out, at the start of a job, on going on and at its end. Which
bonnet lies over a battery's tray is written on the battery's place and checked against the models' own boxes, so it
cannot drift from what the player sees. Reach stays the vehicle's, as for every part job but a cargo space's
([Reaching a cargo space](#reaching-a-cargo-space)). See
`packages/engine/src/core/vehicleBlueprint.ts`, `coverIssues`, and `packages/engine/src/core/vehiclePartJob.ts`,
`coverRefusal`.

### Fuel tanks hold liquid

A part with the fuel capability is a liquid vessel, and only such a part is one, so a placement that fills a vehicle can
fill only its tanks; see `packages/engine/src/core/content.ts`, `checkFuelTank`. A tank holds what real vehicles of its
class hold, so a scenario's few litres or full tank reads as it would in a real vehicle. The voxel tank models are
smaller than real tanks, so their volume is not the measure; see
`packages/mods/skelly.ground-vehicles/vehicles.libsonnet`, `fuelTank`. A tank leaves the factory empty, and a parked
vehicle's placement says what it holds (`packages/engine/src/core/schema/parkedVehicle.ts`, `ParkedVehicleFields`), as it
says which parts stand worn.

Each engine names the liquid it burns, petrol or diesel as the real engine does, and each tank takes only its engine's
fuel, so a diesel truck cannot be filled from a petrol can. Validation refuses a blueprint whose tank does not take what
its engine burns, and an engine whose fuel no pack registers, so a misspelt fuel is caught at the engine; see
`packages/engine/src/core/vehicleBlueprint.ts`, `fuelIssues` and `engineFuelIssues`.

A player fills and drains a fitted tank with a held can, by the same pour as between two cans, so fuel has one transfer
rule and the tank's contents stay on the fitted part: a removed tank takes its fuel with it, and no vehicle-wide fuel
figure can disagree. A fitted tank cannot be held, so one end of the pour must be the can. Crafting and recovery do not
draw from a fitted tank, so work at a bench never quietly empties a parked vehicle.

The player fills or drains a fitted tank only at its filler cap, and the cap is what must be in reach: many tanks sit
inside a body where no aim finds them, and a way in from the Work on screen or the inventory would let a can be emptied
into a vehicle from any side of it. Filling is the held press that fills a generator
(`packages/deadvox/docs/electricity.md`, "Refuelling"). Drawing out is chosen from a ring that always shows, so one press
never drains a tank unasked. See `packages/engine/src/core/vehicleFillers.ts`, `pickVehicleFiller`,
`packages/engine/src/game/pourJobs.ts`, `createPourJobs`, and `packages/engine/src/game/actionMenu.ts`,
`LONE_ENTRY_ACTS`.

A tank's cap is often on another part than the tank, such as a body panel, because a tank under a floor or a body has no
face a standing player reaches. The model that draws a cap declares its place, and the fitting of that part binds it to
the tank it fills, or to null where it leads to none. The binding belongs to the site, as an opening's does, and
validation refuses a drawn cap left unbound. So that a tank is not lost by omission, it also refuses a build that draws
a cap and leaves any of its fuel tanks with none filling it; a build that draws no cap at all passes
(`packages/skelly-assets/docs/decisions/0030-vehicle-fillers.md`, "Decision";
`packages/engine/src/core/vehicleBlueprint.ts`, `fillerIssues`).

### A mount says what fits

A part goes on a place that asks for its mount. A mount is named for the interface a part meets: a hub is a shared
standard, so its mount names no vehicle and one wheel serves every build that has it. A structural part shaped to one
body fits no other, so its mount carries that body's name.

Geometry is not measured in play, so a mount promises what its parts do and the room they take. Content validation
holds every part of a mount to the capability, and a wheel or a track to having a tyre. Room is checked for wheels
only: a wheel is built about its axle, so one wheel's reach can be held against another's. No rule says what room
another kind of part takes, so whoever gives two such parts one mount must see that each fits wherever the other goes. Grip and wear
may differ, since that is what makes one wheel better than another. A blueprint's work site asks for the mount of the
part it parks there, or that part could not go back. See `packages/engine/src/core/schema/items.ts`,
`VehicleMountSchema`, and `packages/engine/src/core/vehicleBlueprint.ts`, `mountRoomIssues` and `fittingIssues`.

A refusal names both mounts, so a driver learns why a part that looks right does not go on; a taken place is refused
in general, since no other part would go there either. See `packages/engine/src/core/inventory.ts`,
`Inventory.vehicleMountRefusal`.

An empty place also shows the near misses: loose parts in reach that do the same job on another mount, each with the
refusal. One row for each type says enough. A mount that only holds things up shows none, since its parts share nothing
a driver would take one for another by. The engine says which parts fit and why not, and the screen shows that answer,
so a row never disagrees with the command. See `packages/engine/src/core/craftCommands.ts`,
`CraftCommands.vehicleFitOptions`.

### Every part of a kind comes off

Everything that looks like a vehicle is a vehicle in the same way, with no exceptions: a player who has taken a wheel off
one car expects it of every other, so which vehicle carries a part never decides what can be done with it. Where that
costs performance, the cost is what gets solved.

- **Work belongs to the kind of part.** One table holds what every part of a kind asks; a blueprint adds only the mount
  and the place's name. A kind lands on every blueprint of every pack in one change, and content validation keeps it so:
  a part of a listed kind needs its work, and so does whatever rests on it and a cover over it that does not open, none
  of them waiting on the part itself, or it could never come off. A part of the drive that no listed kind names is
  refused too. See `packages/mods/skelly.ground-vehicles/vehicles.libsonnet`, `partKinds`, and
  `packages/engine/src/core/vehicleBlueprint.ts`, `partWorkIssues`.
- **A mount is a real fit.** Two vehicles share one only where either's part would bolt to the other and do the same job
  there, so look-alikes with another output or fuel do not share one.
- **A lid is the way in only where it works.** What lies under a bonnet that opens is behind it; on a build without one,
  and for an exhaust, the work is done from below or the side and needs no bonnet open. What rests on a part still comes
  off before it.
- **Every place in a build has its own name,** so a player and a refusal can say which of eight wheels is meant.
- **A part too heavy by hand keeps its work and is refused,** saying it takes lifting gear. The work is true of it
  whoever lifts, so what changes with the gear is the refusal alone. The same limit holds for fitting one. See
  `packages/engine/src/core/vehiclePartJob.ts`, `partServiceRefusal`.
- **Every part that carries the drive interrupts it.** A factory build wires each shaft it shows into the leg it drives,
  so no part comes off and leaves its wheel turning. Where a part feeds several, what is left of the drive goes to the
  outputs still connected: a box short of one shaft sends all of it down the other. That is no open differential, which
  would leave such a car next to no drive. See `packages/engine/src/core/vehicleDriveline.ts`, `admitDrive` and
  `sharesOf`.
- **A part on the same mount stands in for the one a place is named by,** so exchanging a box keeps the places that rest
  on it. See `packages/engine/src/core/vehicleBlueprint.ts`, `vehicleSitesIssues`.
- **The part that provides a wheel's place is its strut or axle,** so validation asks work of it where the wheel rests
  on it, even where its item names no kind. The exception is a build's only part that rests on nothing: that is its
  body, which may carry its own wheels. That is all this check promises: of the other parts a wheel rests on it asks
  nothing, so a carrier that neither provides the place nor names its kind goes unseen. A strut or axle comes off by
  what rests on it, never by what drives it.
- **A part taken off stops doing its job.** A part that brakes or steers through parts of its own names, in content, the
  places it needs filled, as an engine does ([A car starts on its battery](#a-car-starts-on-its-battery)). A wheel short of a brake part is braked by neither pedal nor handbrake, and the torque of the
  other wheels stays as it was, so nothing missing on one side strengthens the other. A car short of its steering gear
  holds its wheels straight. A part that draws no such parts names none. "Work on" names the empty places, as it does for
  a car that cannot drive. See `packages/engine/src/core/vehicleNeeds.ts`, `unfilledPlaces`.
- **No effect is invented for a part.** An engine accessory or exhaust section that nothing in the simulation depends on
  comes off and goes back with no effect, until the simulation gains something that depends on it.
- **A bulky part takes both hands,** as nobody carries a gearbox or an axle with one. See
  `packages/mods/skelly.ground-vehicles/vehicles.libsonnet`, `bulky`.
- **Drive work waits for a stopped engine.** A player does not undo a drive that is turning, nor work on a running
  engine, what bolts onto it or its exhaust, and the job never stops the engine for them. A running engine whose drive
  is lost some other way goes on idling. A changed engine starts stopped. A box taken out takes the chosen gear with it,
  so another box starts in neutral. See `packages/engine/src/core/vehiclePartJob.ts`, `partServiceRefusal`, and
  `packages/engine/src/core/vehicleInstances.ts`, `forgetEngineState` and `forgetGearState`.

### Factory spaces and moving a load

Some vehicles whose beds exist to carry a load come with an empty space over most of the bed floor, leaving clear what
the roof or canopy sinks too low over and what other parts' work needs. See
`packages/mods/skelly.ground-vehicles/vehicles.libsonnet`, `cargoSpace`, and `test/factoryCargo.test.ts`.

A loaded space goes onto another floor at its own size: its footprint, orientation and contents are what the load is
packed in, so they stay, and only its height is worked out again for the new roof. Where a floor has several places for
it, the work list offers the one that keeps the most height, the first in lattice order among equals, so a load is not
squeezed under a low edge while the rest of the bed has room. A floor with no place says so before any time is spent.
An empty space has no size until one is marked out, so the list offers it a plan and no place; see
`packages/deadvox/docs/vehicles.md`, "Marking out a space".

A screen lays out a space's grid from the space itself, not from its item's definition, which has none
(`packages/engine/src/core/cargoSpace.ts`, `itemContainer`).

### Marking out a space

One set of tie-downs marks out one space of any size on one floor. Nothing is charged or paid back by area, so trying
another size costs only the work of fitting it; no space stretches across two floors, so each floor's own reach rule
holds for all of it. While fitted it is named for the room it makes, and off the vehicle for what is carried.

- **The rectangle follows the two cells alone,** not the path of the pointer, so dragging back frees an edge a part
  stopped. A part stops only the direction it is in. See `packages/engine/src/core/cargoSpace.ts`, `sizeCargo`.
- **It takes all the height the whole rectangle clears,** and a loaded one keeps its footprint. There is one size for
  each outline, so a preview, the held job and a save can be checked against the floor.
- **The item keeps no proposed size.** Place and size travel in the job's target, and the item takes them as the fit
  commits, so a pause, a cancel, a refusal and a load leave it as it was.
- **Nobody may be in the room it marks out, or sit aboard,** at Start, resume and completion: it has no collision to
  keep it off a body, and a seated body is left out of those it would meet. See
  `packages/engine/src/core/vehicleSettling.ts`, `somebodyInRoom`.
- **It is marked out on a plan of the floor in "Work on",** not in the world: the floor of a truck is mostly out of
  sight from where a player stands to reach it. The plan is nose up, shows what takes each cell, and works by drag or
  by setting two corners with the keys. A loaded space shows the same plan and only moves its outline. A rectangle is
  judged by the command once it is drawn, and nothing drawn is saved. See `packages/presentation/src/ui/floorPlan.ts`
  and `packages/presentation/src/ui/vehicleSites.ts`, `projectPlan`.
- **A drag marks and does nothing else.** It belongs to the pointer that began it, and the click its release makes is
  spent, so letting go over Start cannot begin the job. A drag cut off before its release leaves
  only the outline the plan opened with, so Start never holds a place no outline shows.
- **Backing out drops the drawn rectangle before it leaves the review:** the inventory's key, and Escape where the game
  receives it, keep the floor and the place in it, so a wrong corner does not cost finding the floor again. An offered
  outline nobody has moved is not a drawn one.
- **An empty set has one row on each floor,** listed only while a set is within reach, so a floor offers marking
  whatever rectangle will be drawn.

### Places the factory leaves empty

A blueprint can name places no factory part fills, so a player can fit one there: a steel load plate on a deck, to
mark cargo space out on. Content authors each place, its supports and its work, because a plate goes only where the
vehicle has something solid to fasten it to, never across a doorway, over a wheel or over the engine, and no rule infers
that from a shape. See `packages/engine/src/core/schema/items.ts`, `VehicleEmptySiteSchema`.

- **An empty one is nothing missing.** It adds no mass, wreck loss or fault, and "Work on" lists it only while a spare
  that fits can be used for it or a job is held there, so a whole vehicle never reads as short of parts.
- **One part to a place, one place to a space.** A plate is no add-on, so none stands on another, and no cargo space
  stretches across two.
- **Fitting one refuses what stands there:** a body, another build, the ground, stowed kit or a loose pile.
- **A place bears wholly on its supports and overlaps no factory part.** Content validation checks it. See
  `packages/engine/src/core/vehicleBlueprint.ts`, `emptySiteIssues`.
- **No shut lid may show one.** A boot gets places once its shell's models close the gaps a lid leaves, since a load is
  never taken through the vehicle's own walls.

A plate is made from sheet steel at the workbench by anyone with a little mechanical practice; no loot table gives
one.

### A cargo space off the vehicle

Off its vehicle a cargo space is for moving a load, not for storing one, or it would be a bigger bag than any bag.

- **Nothing goes in**, empty or loaded, by any route, and nor into what it holds. The inventory that owns items decides
  this, so no command or screen can differ (`packages/engine/src/core/inventory.ts`, `takesNothing`).
- **Empty, it has no size of its own** and is a small item with no pocket, the same as a fresh one.
- **Loaded, it is one bundle** that keeps its grid and contents as they were. It takes both hands and a large room on
  the ground, and goes into nothing and nobody's clothing. Its load can be unpacked on the ground, not out of the
  hands, and the last thing out leaves the small empty item. Size and grip follow from the instance, so every reader
  asks the same place (`packages/engine/src/core/items.ts`, `loadBundle`).
- **The hands have a weight limit**, contents and fastenings together, set by content. Over it the space can't come off
  a vehicle, be picked up or go onto one until it is lightened. Putting it down is never refused.
- **It comes off clear of the finished vehicle**, never on or under it, and the work is refused before any time is spent
  when no ground will take it, as is cancelling a fitting. A space that lands under a car could not be got at again.

A save holding a space in a state these rules can't produce is refused.

### Reaching a cargo space

A load lies in the open on its floor, so it is reached only through an opening: judged like a locker, by any part of the
vehicle, it would be taken through the closed side of a truck. So a cargo space is in reach when the floor it rests on
is: some point just over that floor, anywhere on the face the fitting rules stand the space on, is within the reach
limit of the chest, and the line to it from the eyes is clear of this vehicle's own pieces as they stand, of other
vehicles, of terrain and of furniture.

- **The line starts at the eyes,** as the stance holds them, because a person looks over a lowered tailgate or a low side
  and reaches across. So a shut side or tailgate too low to hide the floor from them is reached over, while a shut door
  or a higher one blocks, and an open or missing one or a window hole is an opening. Every other reach keeps its own line.
- **The floor, not the space,** because a player at the open end of a bed leans and rummages for every space on it,
  and because a space not yet fitted then asks the same question as a fitted one.
- **One answer for everything.** Its contents and whatever they hold, moving or drawing them, crafting from them and the
  work that fits, removes or lightens the space all ask `packages/engine/src/core/reach.ts`, `cargoAccess`.
- **Every other hold keeps the build's rule.** A locker, rack or seat has its own door or is built to be worked from
  where it shows.
- **A few points are aimed at, not every cell,** because reach is rebuilt as the player walks. An opening that shows only
  floor between those points is missed; see `packages/engine/src/core/reach.ts`, `floorSpots`.

A refusal says the space is shut away when only the vehicle's own pieces stand across a line within reach, and too far
otherwise.

### Parked vehicles hold level ground

A parked vehicle holds a lot of its own, as a building does: its outline at the floor its wheels stand on, blended into
the landscape around it, so it rests where its placement parks it rather than above or in the ground. A vehicle wholly on
a building, as in a garage, stands on the building's floor and holds no lot; one nosed in at a door holds its lot as on
open ground, so its tail rests on level ground too. Terrain noise keeps off its outline, and trees keep off its whole
level apron, so it can drive away. See `packages/engine/src/core/authoredPlacement.ts`, `parkedLots`, and
`packages/engine/src/core/authoredSite.ts`, `AuthoredSite`.

Validation refuses a parked vehicle outside the site's bounds, cutting a building's solid cells, standing on a spawn or
another vehicle, off a supported floor, or on a lot levelled further than a building's foundation may be, so a vehicle
sunk in a wall or parked on a spawn is caught before anyone plays it. A parked vehicle stands rigid where it is placed,
so one nosed into a building must stand level with that building's lot, or one end would float or sink. See
`packages/engine/src/core/authoredLayout.ts`, `vehicleClearanceIssues`.

A generated city is judged by the same clearance rule, on its own placements, structures and spawns. It is a phase of the
scenario certificate, because a city exists only once a seed has drawn it, so content validation cannot see it; see
`packages/engine/src/core/layoutVehicles.ts`, `cityVehicleIssues`. It asks twice: of the whole blueprint shut, which is
the room the vehicle reserves, and of the vehicle as it was built, since a door swung open reaches past that room. A part
a state would open into someone who starts there stays shut; one a placement opens by hand stands, and is reported if it
reaches them or a wall. The certificate's route space counts each parked vehicle as solid, or a route could be proven
through a car; see `packages/engine/src/core/scenarioRoute.ts`.

A parked vehicle may stand with parts open, such as a locker's shutters up, so a site or a look fixture can show what a
closure hides without a play step. Validation refuses a fitting its blueprint lacks or a part that does not open; see
`packages/engine/src/core/parkedVehicles.ts`, `parkedVehicleIssues`. It may also stock a fitted part that holds items,
such as a cargo space, so a look can start with a load packed. The stock is packed once, when the vehicle is first built,
so unpacking it is not undone by a load; see `packages/engine/src/core/layoutVehicles.ts`, `registerLayoutVehicles`.
Stock is ordinary stock, so craft escrow is refused. A `state` whose draw could take a stocked part, or what it rests
on, is refused too, or a start would fail for some seeds only; naming the part in `wear` keeps it.

### Moving parts carry what rests on them

A fitting resting on a part that moves, such as a mirror on a door, must follow that part's pose, or it hangs in the air
when the door opens. Carriers come from supports, and that walk needs a guard against cycles. A fitting carried this
way rests on that one part alone, because a fitting held by a door and the body both would be torn between them;
content and saved builds refuse it by one rule, so a save cannot hold a build content could not
(`packages/engine/src/core/vehiclePose.ts`, `carriedIssues`).

A pose is read off thing-core's `posePoint` as one rigid move rather than re-deriving hinges and slides, so the game
cannot pose a part differently from the content tools that validated it (`motionPose`). Rendering applies the pose
around the placed model (`packages/presentation/src/render/vehicles.ts`, `VehicleMeshes`).

What a swinging part must clear on its way is in "Opening parts".

The sim keeps a part shut or open and nothing between, and a fitting is saved as one or the other; the swing
between is a clock the engine owns and saves apart from it, started when the part's handling finishes (`packages/engine/src/core/vehicleInstances.ts`,
`swingOpen`), so what draws a door and what asks whether it has settled read one clock and cannot disagree. It runs on
sim time over the part's own handling time, so a paused game holds it and a part that feels slow to work also swings
slowly, and it starts from where the part is, so one turned back midway returns from there
(`packages/engine/src/core/vehicleInstances.ts`, `swingClock`). A save keeps the swings still running, and a load
replaces whatever swings the owner held, so a seat is admitted on the same simulation frame whether or not the game was
saved and loaded while the door moved (`saveState` and `restoreState`). A save keeps only the swings
still running at the sim second it is taken, and a swing goes with a part that is no longer fitted, so no save names
a swing that has settled or one that cannot load. The engine poses each drawn
moment as it poses the saved one, riders and mirrored twins included, so the picture cannot part from the rig
(`packages/engine/src/core/vehicleProjection.ts`, `vehiclePartPoses`). A swinging part samples the sky from where it
comes to rest, as a build is lit for its saved poses and not for each frame; that light follows a change of pose late
(`DESIGN.md`, "Light").

A part blocks where it stands, not where it was built: its collision is the bounds of its boxes as posed, and riders
come along through their carrier (`packages/engine/src/core/vehicleProjection.ts`, `projectBuild`). Occupancy, sight
and sound all read those bounds, so an open door is walked around and heard from where it hangs, and hides and muffles
there, with no second notion of where the part is to keep in step. A look meets a part's own shape where it is posed
instead, so it passes beside a turned part whose bounds reach the eye (`packages/engine/src/core/vehiclePartRay.ts`,
`vehiclePartAlong`).

A build likewise blocks where it is, not where it was placed. Whatever moves a build away from its placement is the
one owner of where it is and tells the instance store, and the simulation's readers, which are its cells, picks,
reach and part work, project the build from there, so none of them can keep it at the place it left
(`packages/engine/src/core/vehicleInstances.ts`, `CarriedVehicle`). While a mover holds a build the mover carries its
drawing too, because a frame falls between two steps and shows a pose the simulation never held; a build no mover
draws is drawn where the store has it (`packages/presentation/src/render/vehicles.ts`, `VehicleMeshes`). The build's
sky anchors and the shade box it gives the sky stay at its placement until #322, so a carried build is lit as where it
was placed and shades that spot.

While it moves, the build blocks no cell and only picking and reach follow it: cell readers rebuild when the cells
change, and a build that blocked cells while moving would change them, and rebuild every reader, on every step. A moving build's
collision is therefore its mover's own until the simulation has swept collision (#322). Once it stops it comes to
stand and blocks the cells of its boxes' bounds, as a turned part does, but only when no body is in those cells: a
cell that turned solid around a body would trap it, so a build that stopped around one, or was put back where one now
stands, stays passable until the body has left, as a door shuts only on a clear doorway
(`packages/engine/src/game/vehicleStanding.ts`, `vehicleStanding`).

The player rides a build in one of its seats, and the seat holds the body: it sits at the seat's hips wherever the
build is, so it is hit, heard and reaches from there, and nothing of the player stays where they got in
(`packages/engine/src/game/playerSeat.ts`, `PlayerSeat`). A seated body is among no other bodies, because its build
is the obstacle where it sits: actors pass through it, and a build, a door or a part shuts without waiting for it, or
a build that stopped with its driver aboard would never stand. Nor are its feet on the ground, so a trap under
the build does not catch it. Getting into a seat as a player does is refused while a trap holds them,
since the car would carry them off from it. A seated body sits upright whatever stance it got in from, so its hit box and reach are the
seated figure's. A seat that slides carries whoever sits on it
(`packages/engine/src/core/vehicleSeat.ts`, `seatPlaceOf`). A driver takes the seat nearest a steering control
(`packages/engine/src/core/vehicleSeat.ts`, `driverSeatOf`).

A save keeps where a build stands as one rigid move from its placement, beside its origin and facing. Those stay as
placed, because the placement is how the world knows it has already put that build there and must not put a second
(`packages/engine/src/core/inventory.ts`, `registerVehicle`). A moving build is saved only as the one the save's
motion record names, since that record holds what a load needs to go on with it
(`packages/engine/src/core/vehicleInstances.ts`, `assertSavedVehicleState`). A save also names the builds still waiting
for a body to leave, so a load has a solid build solid at once and a passable one passable
(`packages/engine/src/core/vehicleInstances.ts`, `VehicleInstancesState`). Making every build wait on a load would be
simpler, but a build that stood around a body when saved would then come back passable, and a resumed game must go on
exactly as the saved one would have; see `docs/decisions/0002-saves.md`, "Decision". The seat is saved, so a load seats
the player in their build where it stands.

### Climbing onto a build

A build is climbed by the pieces it stands solid with, the same ones walking meets, so no vehicle is named and a
refit changes where one can climb. A route on or off is checked again every tick, so a build that drives off or loses
the part gripped drops the climber. A moving build is not solid and is climbed by nobody. Why the rules are these:
`DESIGN.md`, "Climbing".

A hatch in a roof is reached from the roof: the way in is judged from a standing eye, but reach starts at the chest,
so a survivor beside a low seat may have to crouch. A gun or turret over a deck can close the way along it, and the
climb is then from the other side.

### Openings and the way to a seat

The way between a seat and the outside is authored, not inferred: inferring it from door panels and frame depth had to
be tuned to each vehicle's geometry. A part's model declares its clear openings, the fitting that owns one binds what
shuts it, and the seat names its ways in, each the openings a body passes, outermost first. A seat reached from two
sides names two ways rather than the game guessing a second from shape, and an opening is in at most one of them, so
aiming at an opening says which way is meant. A side open by design is an opening bound to
nothing, and a door that is gone leaves its opening as passable as one, since nothing stands in it. A sealed cab names
no way in, and a part that cannot open, fitted where a door was, leaves no way through
(`packages/skelly-assets/docs/decisions/0028-vehicle-openings.md`; `packages/engine/src/core/vehicleRoute.ts`,
`seatRoute`). The links belong to the site, so a refit keeps them.

Each seat is used only through its own ways. From a seat, the player looks at the doorway to work its door or to get
out by it, so nothing is chosen for them: a driver held by their own door gets out by moving to another seat and using
that seat's doorway. One rule says whether any way can be passed, so the way in and the way out cannot disagree about
it. Every part that shuts an opening must be settled open, not
opening or closing, because a door's state flips when its handling finishes while the panel still swings. The whole
authored volume must be clear of every fitted part and stowed kit, posed by its real swing, and of the world outside.
A build stands at any angle, so the volume meets the world along its own axes: the box along the world's axes that holds
a turned volume takes in ground beside the opening, and a block there would shut a door it never reaches.
Nothing is exempt, because the asset build proves that only the shut closure stands in the volume. No body size is
judged against it: the volume says only what is clear.

Getting in is one question with three answers (no target, admitted, or refused for a reason), so the hint, the held
choices and the command itself cannot disagree, and the command asks again as it acts
(`packages/engine/src/game/session.ts`, `seatAdmission`). A passenger seat no way is authored for is no target; the
driver's seat is one even then, so that it says why. Getting in needs the seat itself in reach, not some nearer part of
the build, or a long build would seat a player standing at its far end. It needs the player on the side the outermost
opening faces, or a body at the far window would be seated through the car; with two ways in, the one faced is the one
passed. That is judged in three dimensions from where a standing player's eyes are, whatever their stance: judged level,
no hatch that faces up would admit anyone, and judged from the feet, someone on the roof would stand level with it.

A seated player moves to another seat of the build that is empty and in reach, way in or not, since no opening is passed
(`packages/engine/src/game/playerSeat.ts`, `PlayerSeat.move`). They pick it by looking at it from the seated eyes
(`packages/engine/src/core/seatAim.ts`, `pickFromSeat`). The player's own seat and backrest are skipped and another
seat's backrest counts as that seat, so the whole of what reads as a seat answers. Any other part in front hides it,
except a part whose box holds the eyes: boxes are coarse, and a hatch or roof around the head would otherwise hide every
seat. A doorway of the player's own seat answers on its clear volume and on its door, shut or open, and only another
seat hides it, since the coarse box of a hatch over a whole bay would hide a door from every seat in it. On foot an
opening is no target, or it would hide the seat behind it.
The dead or unconscious do not move, and the engine refuses it itself so that a replay does too. A passenger's look
keeps its full turn at speed, unlike a driver's, because they have no road to watch and must be able to turn to the
driver's seat to reach the brake (`packages/presentation/src/presentation/driver.ts`, `createDriver`).

While the build is moving, nobody gets out and the driver does not leave the wheel; a passenger still changes seats,
so one in reach of the driver's seat can get back to the brake (`packages/engine/src/game/playerSeat.ts`,
`PlayerSeat.leave`). The door of the seat's own doorway still works, being something a seated body does without getting
out; no other handling reaches a moving build's parts. Moving is the build's own mark, which holds until the car comes
to rest, with no speed below which anyone gets out: stepping out of a slowly rolling car would leave it moving with
nobody in it. A car trembling in place comes to rest, so nobody is held in a stopped one for good
(`packages/engine/src/core/vehicleRest.ts`, `restStep`).

A player whose every way is blocked stays in: squeezing past a shut door and kicking out glass are not offered.

A body gets out only onto free floor seen from the seat past nothing but the build, so it never gets out through a
wall. Which way it goes follows where the opening faces where the build stands, not where it was authored to face,
since a build can come to rest on any side. An opening facing up is climbed out of and one facing down dropped out of,
so the search crosses the build to its edge first; one facing down on the ground has no clear volume, so it keeps the
body in by itself. From an opening facing sideways the search is counted from the opening, not from where the build
ends, and walks one run of free ground: a body never steps over a part that projects beyond the opening to the ground
behind it. The body clears the build's plan and only ground other than the build counts as floor, or a driver would be
put down on the build's own roof or sill.

### A moving build

A build at rest is a saved pose whose cells block; a moving one is a body in the physics that moves it and blocks none.
One engine owner holds which it is and reaches the physics through a port, so the engine depends on no solver and a
test can script what the car does (`packages/engine/src/core/vehicleMotionPort.ts`, `VehicleMotionPort`;
`packages/engine/src/game/vehicleMotion.ts`, `VehicleMotion`).

- **It never reads ground that is not there.** The simulation waits before a vehicle step until the columns it may read
  are published, and takes one step at a time so a car seated and throttled within one frame waits too. A slow stream
  then slows the game rather than changing where the car goes (`packages/engine/src/game/session.ts`,
  `advanceOnPublishedGround`).
- **It changes only by a door worked from its seat.** Its parts, slotted kit and cargo are its shape and its weight,
  so changing them waits for rest. Lockers, racks and other fitted containers stay open to the hands: the body keeps
  the weight it set off with, its driver and fuel included, until its next start, whatever is burned or taken and
  whether or not the driver dies. A save that holds it moving carries that weight, so the drive goes on from it as it
  would have (`packages/engine/src/core/vehicleMotionPort.ts`, `VehicleMotionState`). A door swung from
  the seat changes its shape alone, and only where the solver has room for it
  (`packages/engine/src/game/vehicleMotion.ts`, `VehicleMotion.swingOpening`). Only the seat's own doorway, because
  that is what a seated body reaches without getting up. The solver takes the door's end shape as its handling ends,
  while the picture swings to it: a part is shut or open and nothing between, so no swing is held in the solver to be
  restored, and an open door catches a post from that moment, as a parked one does. The weight stays that of the parts
  as they are built, not as posed (`packages/engine/src/core/vehicleProjection.ts`, `assembledBuild`), so a door worked
  on the move changes what the car meets and not how it drives. Pouring, taking and using up anything in that kit or
  cargo wait for rest too. A light burning liquid fuel in a slot is the exception and goes on using it, which is
  accepted because a start reads the shape and weight once, and the fuel one drive burns weighs too little to change
  how the car goes. The world around it may change, and what it held up as it stood falls when it leaves.
- **It always parks.** A dead driver's car gets a bounded time to come to rest, then parks, falling back to the last pose
  something held it up, so no save carries an endless fall and a new character's arrival is not put off for good. A
  living driver has no limit (`packages/engine/src/game/vehicleMotion.ts`, `DEAD_DRIVER_SIM_SECONDS`).
- **Time is not compressed**, and no car starts while it is: a long step would drive the car with nobody at the wheel.

### The game's vehicle physics

The game's port solves a moving car as one body over the ground around it, among what stands there
(`packages/deadvox/src/vehicleMotion/rapierPort.ts`, `createRapierPort`). The driver's side only reads the car: it
draws it between the last two physics steps, so the frame rate shows in the picture and never in what is simulated
(`packages/presentation/src/presentation/driver.ts`, `createDriver`).

- **What stands is solid and immovable.** Furniture, doors, windows and builds at rest, passable ones too, stop the car;
  actors, loose items, traps and bodies have no effect on it. A passable build is solid because only a body on foot can
  be caught inside one. Obstacles are derived from the world and take in every change before the next step, so the moving
  car itself never changes while the world around it may (`packages/engine/src/core/vehicleObstacles.ts`,
  `VehicleObstacles`).
- **A car meets the open leaf of a doorway that a body on foot walks past.** A shut door fills its cells rather than the
  thin panel drawn, to a car as on foot. Open, a doorway is a passage on foot, its swung leaf no obstacle, so that
  opening it only ever clears the way for a body. A car gets the leaf: it is a slab that stands out of the doorway, and a
  car driven through it would show it as not there. A build at rest has the shapes the moving car has, one envelope a
  part, at its resting pose.
- **A door does not shut on a vehicle.** A car that started with the leaf through it would be eased out or held fast,
  so shutting is refused while any build, moving or passable too, has a piece in the cells the shut door fills
  (`packages/engine/src/core/blockEntities.ts`, `closeDoor`). Pieces decide, so a door may shut in a hollow of a part
  that no piece fills, and a car that starts there is eased out, as from anything that appears through it.
- **A plain wall stands for what appears through the car.** The solver pushes a shape out of a solid by the shortest
  way, which out of a thin or narrow one is often through its far side or past an end, and throws the car. So while the
  car cuts a thing, what of it stands in the car's way out stops meeting anything, not only what the car cuts, since a
  part met on the way out would push its own way, and one deep, wide cuboid stands for it, which a car can leave only by
  its face. The rest of the thing stays solid: a car moving along the wall can reach it, and would drive into it if it
  were hidden. The face is chosen among the sides of the thing and of the car, since those are what can part two boxes: a
  corner poking into the car's side is pushed out through that side. It lies at the reach of what the wall stands for, so
  that a door frame ahead of the car does not set how far a leaf in its side pushes it. A wall, not the thing's own hulls
  drawn out, because a box costs the solver almost nothing to meet. It stands only while the car cuts what it stands for,
  and then that is solid again at its own shape, so no unseen wall is left to drive into. The wheels do not stand on it
  (`packages/deadvox/src/vehicleMotion/obstacleColliders.ts`, `ObstacleColliders`).
- **A moving car takes a new shape only where it fits.** Posing a part gives its colliders new hulls, so the body, its
  mass and its motion carry on. A hull fills the hollows of its pieces, which the swing of the pieces does not look at,
  so the new hulls are also held against the ground, the things standing about and any wall that stays, and one that
  would push them further in is refused before anything changes: the solver would answer the overlap with a kick
  (`packages/deadvox/src/vehicleMotion/rapierPort.ts`, `createRapierPort`). See
  `test/vehicleRapierRestore.test.ts`.
- **Wheels stand on ground and builds, not on fixtures.** The suspension casts see builds at rest but pass through
  furniture, doors and windows, so a car is stopped by a barricade rather than lifted onto it
  (`packages/deadvox/src/vehicleMotion/collisionGroups.ts`).
- **Only a window round the car holds colliders**, so their number does not grow with the distance driven. A save keeps
  each obstacle's colliders in the solver's state and names them in the order of their keys, so a drive restored while it
  touches something goes on as the one never saved. A save that names an obstacle or a collider twice, a collider for
  work other than its own, or a wall where nothing is hidden or none where something is, or that gives the car's body
  other colliders than it has, is refused, since it would go wrong only later.
- **Parked builds are held closer than the ground and furniture.** The solver's state holds every hull whole, and a build
  at rest has one a part, so parked builds dominate the save of a car among them. They are wanted only round the terrain
  tile holding the car, as far past it as the car reaches from its body's origin and then one step at the solver's speed
  limit: the window is asked before each step, so none the car could meet is missing. Furniture is a few boxes a piece
  and keeps the ground's window (`packages/deadvox/src/vehicleMotion/rapierPort.ts`, `obstacleWindow`).

- **Two solver units.** The solver scales by one length unit both how hard it pushes a car out of what it overlaps and
  how fast any body may move. A unit small enough to ease a car gently out of a wall caps speed below the fastest
  builds, and one large enough for them shoves an overlapped car. The two never matter at once, so the port picks the
  unit before every step from the body's speed (`packages/deadvox/src/vehicleMotion/rapierPort.ts`, `SOLVER_UNITS`).
- **Each piece of ground has one mesh for its slopes.** A save holds the solver's state, every collider in it whole. A
  solid hull for each slope triangle made up nearly all of a moving car's save and stalled the game at each autosave
  (`packages/deadvox/src/vehicleMotion/terrainSurfaces.ts`, `pieceColliders`). The mesh is the slope's surface with
  nothing solid behind it, so a body thrown at a slope can dip into it before it is pushed out, and a heavy one can
  come to rest slightly sunk; the ground's voxel cells under it stop anything going further. Without the solver's
  internal-edge fix a body would catch on the edges between triangles.
- **Nothing further is predicted at speed.** The solver can act on a contact a car has not reached yet (soft CCD),
  which holds the car to a plane through the nearest features and so pushes it by things its path misses: the side of a
  kerb that a slope covers, a fence post it passes. Walls stop a car without it
  (`packages/deadvox/src/vehicleMotion/rapierPort.ts`, `createRapierPort`). The solver's own contact margin, a couple
  of centimetres, still reaches ahead of the hull, and walls and resting cars rely on it.

### Driving from the seat

Driving and sitting in a car are input contexts of their own, so their keys need no debug gate; see
`packages/deadvox/CONTROLS.md`, "Driving and seated contexts". The controls advance once per physics step, not per
frame, so how fast the wheel turns does not depend on the frame rate
(`packages/engine/src/game/driverControls.ts`, `DriveControls`). While the player sits in the car the avatar is drawn in
their seat, placed from the same interpolated pose as the build's drawing, so the player reads as in the car through its
glass and never lags it between steps (`packages/presentation/src/vehicle/driverSeat.ts`, `seatedFigureAt`). The seat
part's model says where hips rest on it, so a build seats its driver by fitting a seat, and the seated pose is the figure
row's (`packages/mods/skelly.body/figures-player.jsonnet`, `seatedPose`), so a mod changes either as content. The seat
view looks out of the avatar's own eyes, so it leaves out the head the camera stands in
(`packages/presentation/src/render/playView.ts`, `looksFromOwnEyes`).

The mouse turns a free look relative to the car's heading (`packages/presentation/src/vehicle/driveLook.ts`,
`DriveLook`). The look stays where the player leaves it, because a view that springs back fights a driver checking a
side road; steered back near the centre it eases into the exact centre, so recentring needs no precise aim. Above a
creeping speed (`FREE_LOOK_SPEED`) the yaw range narrows with speed and the look is eased back inside it, as a driver's
attention narrows to the road; a passenger's look keeps its full turn, as "Openings and the way to a seat" says.

A part works a pedal because it carries that control's capability, and shows a value because its model says what it
indicates, so a build gets moving pedals and needles from content alone and code names no part
(`packages/presentation/src/vehicle/cab.ts`, `pedalClock` and `gaugeClock`). The clutch works itself, so its pedal
shows what the drive does with it; a driver's own clutch input would be a scope change, since the drive would then
answer to it. The speedometer reads what the driven wheels turn the gearbox at, as a mechanical one does, so a spinning
wheel races it and a locked one stops it (`packages/engine/src/core/vehicleDriveline.ts`, `Powertrain`, `roadSpeed`).
The fuel needle reads the share of all the tanks that is full, because one needle stands for however many a build fits
(`packages/engine/src/core/vehicleFuel.ts`, `fuelLevel`). A standing car's fuel needle reads its tanks too, so a player
can judge a parked car without getting in, and its other needles rest at zero. Its tanks are read again, and
the needle posed, only once something may have changed them, so rows of parked cars don't scan their tanks every frame
(`packages/presentation/src/render/vehicles.ts`, `standNeedles`).

The base game drives in first person only (`packages/deadvox/DESIGN.md`, "First person only"). Debugging aids stand
the camera behind the car, and aim it at the wheel, pedals and gauges
(`packages/deadvox/src/debug/driveView/driveView.ts`, `createDriveDebugView`). One key cycles the whole-car views from
the seat view, so a further one is one more entry; an aim at a part of the cab is picked on its own.

### A car without wheels

A car with no wheels left lies flat on its belly, since a car left hanging on nothing reads as broken. The pose is
computed from the build and the ground, and only the saved pose changes; see
`packages/engine/src/core/vehicleLie.ts`, `restingFrame`. Waking the car and letting the physics settle it is ruled out:
a save refuses a moving car with nobody in it, its ground would have to load without the player, a free car rolls away on
a slope, and what falls off the roof may land under it.

- **It takes the plane of the ground under its hubs, not its old tilt.** A car driven on two wheels can stand nose-down
  on level ground.
- **While one wheel is left it stands as it did,** as if on the jack; driving it lets the bare corners down by the
  physics.
- **A wheel going on raises it, and never lowers it.** A car already on a wheel takes another as it is where a hub hangs
  over a hole, loaded ground with none in reach: something else is holding it. Ground not loaded, too steep or too
  uneven under the hubs is not a hole, and refuses as for any car.
- **No pose strands it.** A pose is taken only if the ground under the hubs as they would then lie holds it, so a wheel
  can always be put back.
- **The job refuses where the car cannot move:** see `packages/engine/src/core/vehicleSettling.ts`, `planSettling`. It
  is asked at Start, at each resume and as the job ends. The car the player sits in does not move under them.
- **A wheel never closes around anything,** whether or not the car moves: a body, furniture or another build.
- **What the car is in as it starts, it may pass through only if it is ground,** which it leaves; where it ends it
  overlaps nothing solid, a ramp at any height included. The way there is tried in steps, not swept: the end is exact,
  and a corner clipped on the way costs nothing.
- **The wheel taken off is laid clear of the car as it will lie,** so the game never puts a thing where the next job
  moves it again.
- **A loose thing does not stop a job.** What lies on or under a car that moves, or where a new wheel goes, is laid
  beside it, since there is nowhere else it could go and picking it up first is a chore with no choice in it.
- **Nothing is laid where the player cannot pick it up.**
- **Start asks what the end will ask.** Where everything the job moves would lie is planned on the car as the job
  leaves it, so no work is spent on a job that has nowhere to put things; see
  `packages/engine/src/core/vehicleLaying.ts`, `planLaying`.
- **The Work on screen judges the shown site alone, and judges it again on every update,** because judging where a
  car would go is costly, and a body walks up or off with nothing else to tell of it. So shapes are kept between
  judgements and answers are not; see `packages/engine/src/core/vehicleKept.ts`, `KeptGeometry`.

### Wrecks

A vehicle parked with a state is a wreck: a vehicle with parts missing and damaged, so whatever a player can do to a
car they can do to it. The state is a content row that holds the chances, and the game draws what is gone from the
world's seed and the placement's key; see `packages/engine/src/core/vehicleState.ts`, `drawVehicleState`. The sites'
states are rows of `packages/mods/skelly.ground-vehicles/vehicles.jsonnet`, `vehicleStates`.

- **The save holds the state's name, not the parts,** so a site full of wrecks costs a save next to nothing until the
  player changes one.
- **Each number has a stream of its own,** so a part added to a blueprint does not redraw the rest of every wreck.
- **One severity moves all a wreck's chances,** which gives near-whole cars and bare shells rather than many alike. It
  and what falls with its support shift the shares a player meets, so a row is set by counting drawn wrecks and not by
  reading its numbers.
- **A part is taken only if its group is in the row,** so frames, cabs and axles stay. The capability names the group,
  and an item whose capabilities tell it apart from nothing names its own.
- **A wreck always lacks something a player must find before driving it.** Driving is open wherever a car is, so a row
  names the groups of which at least one goes: whatever a car needs to start and move. A vehicle's batteries go together,
  as its wheels do, since one left behind would start it.
- **A battery left on a wreck may be flat,** so finding one in place is not yet finding a start. The row says how many
  are, and how much the others hold at most, as it does for fuel.
- **What the placement says by hand holds,** and the draw leaves those parts and what they rest on alone. A part
  removed by hand takes what rests on it, as the draw does, so an author names the engine and not its starter. Removing
  one wheel by hand does not count as removing the set, so the state still takes the rest, or another group it must
  take.
- **Only a whole vehicle is parked,** so that a wreck can be made whole again: it rolls, has an engine, carries a battery
  to start it and seats a driver who can get in, before anything is taken off. A state that could take so much that no
  build is left is refused too, from the worst any draw can do rather than from drawing. See
  `packages/engine/src/core/parkedVehicles.ts`, `parkedVehicleIssues`.
- **A cover stands open where what lay behind it is gone,** since whoever took it left the cover so, and one whose part
  never lay under it stays as it was left. A state also opens a cover for the loss of a group it names, as a bonnet's
  row does for the engine, which no content writes behind it.
- **A wreck without wheels is built lying,** lower than it was placed, so it needs nothing saved and no part of the
  world loaded. It is taken to stand on a flat floor.
- **World setup decides once which parts stand open,** and the sky, the session and the benchmarks read that answer, so
  none can disagree about where a vehicle stands. A part the state opens stays open only where its whole swing is clear
  of every building, fixture and structure the site stands, rising ground and the vehicles as they stand by then, and where it does not reach under the floor
  it was parked on or the ground. A part carried by one the state opens stays shut, since two motions are not composed
  for it. A part the placement opens by hand is the author's word: it stays open and the vehicle rests on it. See
  `packages/engine/src/core/layoutVehicles.ts`, `resolveLayoutVehicles`.
- **A building plan parks a vehicle as it places a piece,** drawn as the room for the whole vehicle, so a yard of wrecks
  is authored with the walls around it and turns with them. The plan writes no placement key: it comes from the world
  cell, so like vehicles side by side differ and the same world gives the same ones. See
  `packages/engine/src/core/templates.ts`, `placedVehicles`.
- **A search for where an item comes from counts a fitted part only where work takes it off,** and a wreck's state may
  leave it on. A part no work takes off, or only lifting gear would, is not a source, on a whole car either. See
  `packages/engine/src/core/reachability/vehicleSources.ts`, `extractVehicleSources`.

### Opening parts

A part whose exported motion has a stop to open to says in content how it opens: its handling time, its sounds and the
verbs its label uses (`packages/engine/src/core/schema/items.ts`, `opening`). A family of parts shares one
(`packages/mods/skelly.ground-vehicles/vehicles.libsonnet`, `opens`), because a car door, a bonnet and an armoured
hatch differ in feel while every car door feels alike; validation pairs it with that stop both ways, so a part that
opens can always be worked and any other never offers to. A part that only turns both ways from rest, as a steering
wheel or a mudflap does, is moved by what drives it, not opened by hand
(`packages/engine/src/core/vehicleBlueprint.ts`, `openingIssue`).

Whether a part stands open is kept on its fitting, through the same rebuild as any fitted change, so the vehicle's
revision moves and every derived projection follows (`VehicleInstances.setOpen`). A tap of the use key opens or shuts
it and a hold opens the Work on screen at it, as a building's door taps open while its other options wait in the menu
(`packages/presentation/src/presentation/play.ts`, `vehiclePartPayload`). Handling is replanned when it completes, and
its outcome is heard and refused through the door's own `heardSwing`, so the two families of opening cannot drift apart
(`packages/engine/src/game/vehiclePartAction.ts`). A parked vehicle has no locks, so reach, the part still being
fitted, and what stands in its way are all that refuse. On a car under way only the door of the seat's own doorway is
worked, as "A moving build" says.

A part is refused, opening or shutting, when its swing meets terrain, furniture or another vehicle. The whole way is
judged because the state flips at once: a part that only had to fit where it ends would pass through a post standing
between. A body anywhere on the swing refuses an
opening, and a shutting on a car under way. On a parked vehicle only a body where the part shuts refuses its shutting,
since a player who gets out lands against the open door or in its path and must be able to shut it behind them. Bodies are judged by the
rule a building's door shuts by (`packages/engine/src/core/blockEntities.ts`, `bodyInTheWay`). What the part already
rests against it may only draw off and never press further into, or a door the car came to rest against could never
shut again (`packages/engine/src/core/convexQuery.ts`, `neverPressesDeeper`). The vehicle's own body never stops its parts, since
a door is built to clear its own frame. A part is in the way only where its drawn pieces are, or another vehicle parked
beside it could keep a door shut across a gap a player can see. Looks alone would pass a thin shape between them, so
each stretch of the swing is judged with a margin covering all its travel and halved while anything comes within it
(`packages/engine/src/core/vehicleProjection.ts`, `vehiclePartSweep`). See `test/vehiclePlacementWork.test.ts`.

### Wheels turn at their own rate

Each spinning part needs its own rolling radius, because wheels of different sizes on one vehicle cover the same ground
at different turn rates; the radius validation reads is the one rendering should turn by.

### Mirroring

A far-side twin stores its own reflected position, so mirroring reflects only the shape and needs no vehicle width.
Mirroring also reverses a hinge's swing and moves its pivot, and a loose mirrored part is placed by its own bounds,
because its near twin's would put the two in one place.

### Rendering and caches

Sparse work should scale with occupied cells, not with a part's bounding volume, because most of a vehicle's volume is
empty. A face's material stays data and is coloured afterwards, so one mesh serves every paint and look. Every input
that changes a cached result belongs in its key. Registry loading does no per-voxel work, because load time is paid by
every test and every start.

### Judging a vehicle by eye

A vehicle is judged against a person, so an inspection view shows a player-sized figure beside every build, scaled with
it. Camera presets and a view chosen from the URL let a reviewer repeat a check, and an interior view must not frame a
fixture in front of what it shows. A new motion field ships with the code that reads it, because otherwise parts
silently stay shut.
