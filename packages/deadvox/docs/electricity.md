---
read_if:
  - you're implementing or reviewing electricity balance, blackout history or power saves
  - you're integrating appliances with power catch-up or changing electrical content
  - you're checking the reasons for electricity priorities, storage losses or restart behaviour
  - you're changing a powered workshop machine, when it draws or how its job pauses
  - you're changing a powered cold store, when it cools or what it yields power to
  - you're designing better solar panels and panel damage
  - you're wiring authored building devices into session power or changing player power controls
  - you're changing how a moved or built powered piece joins a grid, power cable or remote switching
  - you're changing consumer switches, what a consumer shows of its supply, or the plant load gauge
  - you're authoring or changing a power piece's instruments, such as a charger's dial, lamp, START button or flex
  - you're authoring a world found part-way through its work, such as a charger already charging or an unwired building
  - you're deciding which placements have wiring or share a grid, including unfurnished buildings
  - you're gating a source on its housing parts or service job
  - you're changing charger status, endpoint binding or powered furniture arrival
  - you're changing whether a found generator starts running, or what a dry one does
  - you're changing whether a running generator makes noise, or how far it is heard
  - you're changing the electric fence, what joins its runs, who it shocks and when, or what its pieces cost
  - you're changing the laser turret, how it looks and sounds, what it may fire on, what it costs to come by or what gives it away
---

# Electricity

## Dispatch and storage

Content priorities keep whole-consumer admission independent of controls and
process rate semantics. Stable identity breaks ties so insertion order cannot
change service. Player-managed priorities and proportional operation remain open;
neither is needed to make a blackout consequential. See `packages/engine/src/core/power.ts`,
`PowerNetwork`, and `packages/engine/src/core/powerContent.ts`, `PowerDeviceSchema`.

Ordered battery transfer keeps dispatch small without committing to balanced
utilisation or player-directed sharing. Unlimited transfer rates avoid a second
set of competing flow constraints; rate caps remain a later balancing option.
Content efficiencies preserve conversion losses without introducing chemistry.
Charging and discharging account for losses at their respective storage boundary,
rather than charging the same loss twice. See `packages/engine/src/core/power.ts`, `storageTransfer`.

A running generator burns at its full authored rate even without useful demand.
This avoids an automatic dispatch controller; demand-following control, startup
costs and minimum running loads remain open. See `packages/engine/src/core/power.ts`, `production`.

A consumer shed for insufficient energy must wait for full participating batteries
before restarting from storage. Waiting for full stores avoids instantaneous
charge/restart/drain oscillation without a separately tuned reserve threshold.
Direct generation can serve a whole consumer without drawing from storage.
A different reserve rule remains an explicit gameplay change, isolated at
`packages/engine/src/core/power.ts`, `PowerNetwork.storageAllowed`.

## Workshop machines

A workshop machine is a crafting station that is also a consumer, so it turns power into things the player cannot make,
or cannot make fast, by hand. It serves only the recipes that name it and lends no tool quality, so no other work can
use it without drawing power. Recipes made by hand or at an unpowered station keep that route: power adds ways to make
things and takes none away. See `packages/deadvox/mods/skelly.deadvox.work-sites/machines.jsonnet`.

A machine asks for power only while a job runs on it and has whatever heat it needs (`packages/deadvox/docs/heat.md`,
"Heat for recipes"). An idle one draws nothing and makes no sound, so owning machines
costs no fuel, adds no switches to tend and calls no horde. A job takes a set time at the machine's wattage: watts are
what the player runs short of, and a separate energy budget would be a second thing to manage for the same choice.

A machine is the first consumer shed, and a start the grid cannot carry is refused before it takes any material.
Starting work must never turn off a light, a siren or a fence that is protecting the home. See
`packages/engine/src/core/power.ts`, `PowerNetwork.wouldServe`.

A job advances only by the time its machine was served, so losing power pauses it with its materials and progress
kept, at any speed of time and across a save. It does not resume by itself: working runs the clock fast, which must be
the player's choice. See `packages/engine/src/core/longAction.ts`, `LongActions`, and
`packages/engine/src/core/sitePower.ts`, `SitePower`.

The grinding wheel stays unpowered: it sharpens without power, and making it a machine would take that away.

## Cold stores

A fridge keeps food only while its device is served: food there ages at a fraction of the usual rate, and at the usual
rate from the instant service stops, with no warm-up. The grid gives all or nothing, and a delay would be state to save
for a difference nobody sees. It draws whether full or empty and yields to every defence, but not to a workshop
machine: a stopped job keeps its progress, while food never gets its freshness back.

The network tells `packages/engine/src/core/coldStorage.ts`, `ColdStorage`, when service changes and how long each
stretch of it lasts, and the contents are settled at both, so no history of rates is kept or saved. A piece whose column
has not arrived cools nothing. What furniture may be a cold store is content: its `coldFoodRate` needs storage and a
consumer. The opened piece's status carries the rate in a detail, read from that content; see
`packages/presentation/src/ui/powerControlPanel.ts`, `powerControlPanel`. See `food.md`, "Environments".

The fridge is built at home from parts, as the furnace is, and its take-apart gives back no more than went into it; see
`packages/deadvox/mods/skelly.deadvox.work-sites/machines.jsonnet`, `build_fridge`.

## Refuelling

A generator can be refilled only when its content gives it a tank, which holds one liquid up to a capacity, so a
scenario that means a supply to end leaves the tank out. A fill takes no more than the whole microlitres the tank has
room for and leaves the rest in the vessel: a generator burns in finer units than a vessel holds, and rounding up
would overfill it. See `packages/engine/src/core/power.ts`, `PowerNetwork.refuel`.

The player pours by holding the use of the hand that holds the can, aimed at a filler, a generator's or a vehicle's, so
fuel costs time spent beside the machine and the player decides how much of it to spend. A tap of the use key on the
generator stays its switch. A piece authors its filler's box exactly when its generator has a tank; see
`packages/engine/src/core/schema/furniture.ts`, `FurnitureSchema`, and `packages/engine/src/core/content.ts`,
`checkFurniturePower`.

The press at the filler picks the tank, as a cable's picks its socket, so looking elsewhere while still holding goes
on. Fuel moves in steps, each only when it is finished, so letting go or walking out of reach loses nothing and leaves
nothing to undo. The handling gauge shows the whole pour, up to the empty can or the full tank, since one step is too
short to read. The pour checks the liquid itself, because the network counts fuel without a kind. A press
needs room for a whole step, because a running generator makes a sliver of room at once; a pour already going fills to
the brim and ends there, since its next step is planned at the instant the tank is full. A held vessel with a use of its
own, such as a lamp, keeps that use at a filler. A pour is never saved, only what it has moved. The rate is authored on
the can, as it is for every pour from it. See `packages/engine/src/game/pourJobs.ts`, `createPourJobs`.

## Solar and elapsed time

Piecewise-constant phase output makes solar integration an event problem, not
numerical sampling. The world's day cycle remains the authority so solar cannot
drift onto a separate electrical clock. Smooth curves, weather and panel
orientation remain open. See `packages/engine/src/core/dayPhase.ts`, `dayPhaseAt`, and
`packages/engine/src/core/power.ts`, `PowerNetwork.solar`.

The approved per-phase output is authored in `packages/mods/skelly.electric-power/power.jsonnet`,
`solar_panel`. There is no manufacturing grade: a better panel is another item
type with more authored output, and damage lowers output. Better and less damaged
panels are therefore worth seeking out and repairing. Player-directed panel placement
and damage integration remain outside authored building wiring.

Elapsed time settles old service before changing rates so a load or wiring
change cannot rewrite earlier work. Completion must feed demand back into the
same electrical advance: releasing demand only at the request target would deny
another consumer service and miscount stored energy. The appliance owner retains
work and completion effects; the network retains electrical dispatch. See
`packages/engine/src/core/power.ts`, `PowerWork` and `PowerNetwork.run`.

Tied completions settle together before rebalancing to prevent iteration order
from exposing transient service. A command at completion settles the old interval
first. An interruption pauses work instead of erasing already served time. Saved
work and power must share a settled boundary; neither a final powered flag nor
an undelivered transition history is a progress snapshot. See
`test/powerWork.test.ts`, and `packages/engine/src/core/power.ts`, `PowerNetwork.setEnabled`,
`PowerNetwork.refuel` and `PowerNetwork.rewire`. The same event model is canonical
beyond the player's simulation block; it needs no renderer or streaming input.

## Integer units

Tick play and catch-up agree exactly, because fuel, stored energy and on/off time
count whole units in state, saves and both paths. Exact agreement gives
determinism with nothing to tune, and a harmless refactor cannot break it the way
it can erode a tolerance. A failing agreement run is a defect, never a bound to
widen. See `test/power.test.ts`, "agrees exactly with ticking across fuel, storage, solar and a mid-run rate change".

Content keeps authoring litres, watt-hours, watts and seconds, converted once at
load. A value with no whole unit count is invalid content rather than silently
rounded, so authored decimals keep their meaning. Rates count units per game
millisecond, so the clock ratio cannot change how they round. The scales leave
safe-integer headroom for long absences. See `packages/engine/src/core/powerContent.ts`,
`POWER_UNITS`.

Each storage rate rounds once per balance, always in the same direction, so
splitting a span at a tick cannot change the result. See `packages/engine/src/core/power.ts`,
`storageTransfer`.

## Wiring

Wiring belongs to each placement, not to its starting appliances. Even an empty building must let a player
feed several later builds through one cable, without waiting for furniture to arrive in another column.
A facility's floors are one power puzzle. An assembly such as the home is one placement, but a compound's
separately placed children do not share wiring just because they share a yard. An explicit grid key lets
layout buildings and showroom slots share a supply. See `packages/engine/src/core/schema/layouts.ts`,
`LayoutBuilding` and `ShowroomSchema`, and `docs/holdout.md`, "Home compound".

A building authored `wired: false` has no wiring reaching its powered pieces while they stand as placed, as in a yard no
one connected; a piece moved out of it joins whatever it is then set down in. See
`packages/engine/src/core/schema/layouts.ts`, `LayoutBuilding`, and `packages/engine/src/core/sitePower.ts`,
`placementPower`.

An authored piece keeps its original connection while standing as placed or not yet streamed in, so a remote
floor draws power before the player visits it. For moved and built pieces the smallest enclosing placement wins:
a lamp inside a building belongs to it rather than the larger site. See `packages/engine/src/game/worldSetup.ts`,
`createWorldSetup`, and `packages/engine/src/core/sitePower.ts`, `placementPower`, `SitePower.gridOf` and `buildingWires`.

Site power exists on every site whose content has powered furniture, not only on sites with authored devices,
because the player can build a powered piece anywhere. A powered piece the player builds joins the network the moment
its work finishes, by the same rule: it is wired into the building it is set down in, or takes a cable. It is known
by its piece, so it keeps its switch through a save, and ruin or take-apart drops it from the network. Every piece,
found or built, starts with its type's content fuel, so a piece a column furnishes outside the authored placements is
fuelled as content describes it. A type a recipe builds carries no fuel, so building never makes fuel. See
`packages/engine/src/core/sitePower.ts`, `SitePower.idOf`, `SitePower.rejoin` and `SitePower.initialState`,
`packages/engine/src/core/blockEntities.ts`, `BlockEntities.add`, `packages/engine/src/core/content.ts`,
`checkRecipeResult`, and `packages/engine/src/game/session.ts`, `createSessionPower`.

A piece of the same type built at an authored placement's origin takes over that placement's device, so a destroyed
authored piece rebuilt where it stood resumes its role with the device's switch, fuel and stored energy: the device is
the placement's, and the piece is only what stands for it. A piece of another type built there never does, so a
shelf on a ruined breaker's cell leaves the breaker open. A rebuild facing another way does not stand as placed,
so it joins whichever building it stands in, like any moved piece. See `packages/engine/src/core/sitePower.ts`,
`SitePower.entityOf` and `SitePower.standsAsPlaced`.

A placement's own switch that is not standing in that placement's building, or is ruined there, reads open for its
building, so lifting or ruining a breaker cuts what it fed rather than bypassing it, and its switch keeps the player's
setting. See `packages/engine/src/core/sitePower.ts`, `buildingWires` and `SitePower.relink`.

The links follow from where the pieces stand and which cables join them, so they are rebuilt after every change to
a powered piece and never saved: a moved generator or breaker supplies only the grid it stands in and cannot be
switched back on to feed its old wiring, and every load derives the links and balances at once, so service is right
before the first tick. Every change settles the earlier interval under the old links first, so a move cannot carry
supply across its timestamp. A lamp shines, and a module hums, from where its piece stands. See
`packages/engine/src/core/sitePower.ts`, `SitePower.relink` and `SitePower.aroundChange`.

Generator control and a main breaker serve different purposes: stopping a generator
saves fuel without disabling independent solar and storage; opening the breaker
isolates its grid's consumers even while those sources remain available. Keep storage on the
supply side so disconnecting the house does not prevent charging. Switches interrupt
connectivity rather than disabling consumers, preserving each appliance's own state.
See `packages/engine/src/core/power.ts`, `PowerNetwork.setEnabled`, and
`packages/engine/src/core/sitePower.ts`, `SitePower`.

Generators, modules, switches and consumers have an on/off control at their piece, so what runs against the grid's
capacity is the player's choice. Solar panels and batteries have none. A found generator starts off, whether placed
or furnished by a column, so the noise and fuel a running one spends are always the player's choice too; see
`docs/holdout.md`, "Waves and attention". A start that needs one running switches it on through that same control;
see `docs/url-mods.md`, "Start state in mods", and `packages/mods/skelly.electric-power/electric-power-furniture.jsonnet`,
`fuel_generator`. A switch is the player's intent: a breaker opening, a shed load, a save or moving the piece leaves
it as set, so restoring supply does not undo a deliberate choice. The one exception is a fuel generator running dry:
it switches itself off at that instant, so fuel added later cannot restart it, and its noise and burn stay the
player's choice; an empty one refuses to be switched on. See `packages/engine/src/core/power.ts`,
`PowerNetwork.switchOffDry`. Containers keep their ordinary open/search use;
their switch belongs on the opened inventory surface so power control cannot make their contents inaccessible.

The switch shows intent, not supply. A consumer needs one status from the grid's own admission decision so a shed
load cannot look like a blackout. An idle appliance reads idle only where asking would get it served, so a dead or
full grid shows before the player commits work to it. A charger uses that status even without a job: moving it stops
the job, but the player still needs to know when the new spot lacks wiring. Switching it off instead pauses the job, so remaining
work and Stop belong to the job rather than to the supply. See `packages/engine/src/core/sitePower.ts`,
`SitePower.control`, `packages/presentation/src/ui/powerControlPanel.ts`, `powerControlPanel`, and
`packages/presentation/src/ui/chargerPanel.ts`, `chargerPanel`.

A running fuel generator hums and hordes hear it, so restoring power costs noise as well as fuel: a silent generator
would give power without the attention the plant's modules draw for theirs. See
`docs/holdout.md`, "Waves and attention", `packages/mods/skelly.electric-power/power.jsonnet`, `fuel_generator`,
and `packages/engine/src/core/sitePower.ts`, `SitePower.sounds`.

The plant panel's load gauge shows what the grid's switched-on consumers ask against what its sources produce now.
It counts shed consumers too, so a load beyond production reads as overload, and shedding does not look like a fault.
Storage is left out of the scale because it runs down: a load it carries still reads as overload. A grid with no
production and no stored energy reads no load, because nothing is drawn; its consumers read no power, and gauge and
consumers state one answer. See
`packages/engine/src/core/power.ts`, `PowerNetwork.load`, and `packages/engine/src/core/sitePower.ts`,
`SitePower.gridLoad`.

Player controls use ordinary reach and use-admission checks, not debug privileges,
because cutting supply is an ordinary appliance interaction. Explicit enabled-state
commands preserve replay intent instead of toggling whatever state a replay finds.
See `packages/engine/src/game/session.ts`, `powerControl`, and `packages/engine/src/game/replayCommands.ts`,
`applyReplayActionPayload`.

A carried, gone or ruined piece neither produces, stores, draws nor conducts, even while it still stands because its
drops have no room: one rule decides it, read by the wiring and by every source, battery and consumer, so no part of
the network can disagree. A moved charger stays a consumer and draws wherever it stands; its job stops when it moves.
See `packages/engine/src/core/sitePower.ts`, `SitePower.intact`, `SitePower.available` and `SitePower.beforeRemove`.

Electrical wiring must not pre-empt furnishing: a bare piece would suppress its
authored wear and loot when its column arrives. Chargers share the furnishing owner
with module housings; a charger's endpoint is whichever piece claims its origin, so pocket-battery ownership needs
no second arrival path or replacement entity. See `packages/engine/src/core/sitePower.ts`,
`SitePower.bindCharger`, `packages/engine/src/core/batteryChargers.ts`, `ChargerEndpoint`,
and `packages/engine/src/core/inventory.ts`, `Inventory.furnishSpawn`.

A charger's cradle admits one rechargeable cell and nothing else, and its container's `accepts` is the only list of
what it takes: a second list would let the pocket admit what the charger refuses, or the charger take what the pocket
turns away. A stack or a non-cell would sit there without ever charging, so content validation requires every accepted
type to be rechargeable and the container to hold one. It has one pocket as well, because stock furnishes into the
first pocket that fits and a cradle elsewhere would be passed over. See `packages/engine/src/core/consumable.ts`, `chargerCells`,
and `packages/engine/src/core/content.ts`, `checkFurnitureCharger`.

A source with required housing parts produces only while its switch is on, its housing stands where and as it was
placed, and its parts allow it. Availability is derived from the parts and the piece's job on every
balance, never saved, so a save cannot disagree with the parts it holds and an
enabled broken module keeps the player's intent. A part or job change settles power
at its timestamp before it applies, so a fit cannot supply an earlier interval and a
service window cannot produce. See `packages/engine/src/core/sitePower.ts`,
`SitePower.aroundChange`, and `packages/engine/src/core/housing.ts`, `partFailure`.

Session time drives fuel and blackouts, and the world snapshot keeps the devices' state so Continue cannot
replenish it. See `packages/engine/src/core/sitePower.ts`, `SitePower.snapshot` and `SavedSitePower`, and
`packages/engine/src/core/saveState.ts`, `snapshotSession`.

## Instruments

Instruments reflect real simulated state, and the simulation is never constrained to fit an invented display. A
world-mounted instrument makes a piece's state discoverable without opening a screen, and the Work on picture shows
the world's own instruments with the piece because a second dial drawn only for the UI would be debt. One schema by
kind, plant or charger, authors both, and the look's `face` says which side of the piece the instruments stand on, so
a charger that lies flat shows its controls to the player looking down. Geometry, calibration and finish are content;
the renderer holds no look constants. See `packages/engine/src/core/schema/powerInstruments.ts`,
`PowerInstrumentsSchema`, and `packages/presentation/src/render/powerInstruments.ts`, `PowerInstruments.depicted`.

Every lamp says one thing: its device does its work now, the answer the simulation advances by. A renderer or a
reading that rebuilt the answer from switch, wiring and job would disagree with the simulation exactly where a
player most needs the lamp, a shed job or a blackout. See `packages/engine/src/core/sitePower.ts`, `SitePower.working`.
The CHARGE lamp is a small lens with a small cast glow, at true scale, so it is seen by its own emission at night and
does not light the room.

A flex that is slack with its plug beside the charger shows that no wiring reaches it; it reads wiring, not the
switch, so a charger switched off still shows its flex plugged in. The dial shows the held cell's fill, and START is a
latching button that sits in while a job is set and pops out when the cell is full, so the button shows the job the
way the lamp shows the work. The world's prompt and the press share one admission, so START is offered exactly when
pressing it would start or stop a job, and a full cell or an empty cradle is refused in words that say which; see
`packages/engine/src/core/batteryChargers.ts`, `BatteryChargers.pressAdmission`.

A piece whose look carries a switch is switched only at that switch, never by a use anywhere on its body, and a
charger's START is worked in the world the same way. The control is diegetic: aiming at it is the act of switching,
and its pose shows the intent the player set, which a lamp alone cannot show when the device stops for another
reason. Pieces without a switch keep their use-anywhere control, and a charger's body keeps the ordinary use that opens
its cradle; the opened panel still has its switch and Start. Switch and START are picked by their own boxes, as windows
and doors pick their panels, and only where the drawn casing does not hide them: a control can stand inside the
piece's own cells, so its cells cannot tell a use at its face from one through the piece, and a loaded cell that covers
the rocker hides it. See `packages/engine/src/core/furniturePick.ts`, `controlDistance`, and
`packages/engine/src/core/sitePower.ts`, `SitePower.controlAt` and `SitePower.startAt`.

## Cable

A cable carries power between pieces no building wires together, plugged in by hand. A piece takes a plug only where
its content authors a socket, a socket holds one plug, and validation keeps each socket where it can be aimed at; see
`packages/engine/src/core/powerContent.ts`, `PowerDeviceSchema`, and `packages/engine/src/core/powerInstruments.ts`,
`socketExposureIssues`. Aiming at a socket or a plug is the choice of it, picked by its own box as a switch is.

Plugging in is a held use of the coil, so letting go early changes nothing and costs no undo. The first end makes a
lead: the coil stays in the hand with the cable paid out behind it, and the lead ends when the coil leaves the hands.
One cable is paid out at a time. The second end lays the cable and takes the coil out of the hand. Unplugging a lead
gives the coil nothing back to carry, since it never left; unplugging one end of a laid cable puts the coil in a hand
with the other end as the lead, so the cable is moved rather than taken up whole. See
`packages/engine/src/game/cableJobs.ts`, `createCableJobs`, and `packages/engine/src/core/sitePower.ts`,
`SitePower.plugPlan` and `SitePower.unplugPlan`.

Length is the straight line between the two ends, socket to socket or socket to hand: detours don't count and no route
is stored, because a stored route would ask for routing gameplay the game does not have. A lead that is walked too far
pulls out. A laid cable whose pieces are moved too far apart comes out of both sockets and its coil drops beside its
first piece; with no floor to take it, it waits there as a pending coil rather than vanishing or passing through a
wall. A carried or gone end is dead and keeps its cable. See `packages/engine/src/game/cableSpans.ts`,
`createCableSpans`, and `packages/engine/src/core/furnitureMove.ts`, `coilDrop`.

A plug names its piece by identity rather than by where it stands, so a moved piece keeps its cable and a later piece
at a gone piece's origin does not inherit it. A piece with a plug in it cannot be taken apart, and a ruined one drops
the cable whole, once, however many of its ends go. See `packages/engine/src/core/blockEntities.ts`, `LaidCable`,
`BlockEntities.planRelease`, and `packages/engine/src/core/cableState.ts`, `assertCableReferences`.

The drawn cable follows the two ends and nothing else reads it: it stops no one, nothing sees it, and its hang is
worked out from the length each time an end or the ground under it changes. That keeps saves and replays free of a shape
the game never decides anything by. It rests on terrain only, so it can pass through a piece standing in its way. While
one end's piece is carried the span is not drawn, since that end is dead and its place is wherever the hands are; the
plug stays on the carried piece to show that the cable is still in it. An end that pulls out falls and lies there for a
moment, because the loss gets no message, while one unplugged by hand just leaves with the coil. See
`packages/presentation/src/render/cables.ts`, `CableMeshes`, and `packages/presentation/src/render/cableCurve.ts`,
`cableCurve`.

The siren is a decoy, so the player must be able to start and stop it without standing where the noise draws attention.
A switch box that only its cable joins to a grid is that switch, and it is worked from afar with a remote paired to it.
The cable carries the power and the remote carries the choice, so neither alone turns a distant machine on, and pairing
keeps a remote from working every appliance that shares a grid. A remote pairs one box and a box one remote. Out of
range a press does nothing but click, so the held remote's lamp glows only while its box is in range and flares when a
press works; see `packages/presentation/src/render/remoteLamp.ts`, `createRemoteLamps`. A press goes from the remote to
its box, never along the cable, and needs no supply, so the switch can be set with the box unplugged or in a blackout.
Only a supplied consumer sounds, so audio and horde hearing stop together on shedding or a power cut and resume if the
switch was left on. See `packages/engine/src/core/sitePower.ts`, `SitePower.remoteTarget` and `SitePower.sounds`.

## Links and state

Logical links keep placement and routing gameplay separate from balance. A link is wiring only: what made it, a
building or a cable, is the pieces' state. Unlimited, lossless links avoid a
network-flow solver; spatial damage, routing economics, capacity, resistance and
circuit protection remain open. See `packages/engine/src/core/power.ts`, `PowerLink`.

Saved fuel, stored energy, switches and restart eligibility preserve continuation
through a blackout. Topology membership is derived rather than saved, preventing
stale networks after restoration. Snapshots are detached from their owner so a
caller cannot edit live energy through saved data. See `packages/engine/src/core/power.ts`,
`PowerNetwork.snapshot`, and `packages/engine/src/core/powerGraph.ts`, `PowerGraph`.

A piece without an authored device is saved only once its state differs from what loading derives for it, as
untouched housing parts are (`docs/decisions/0011-lazy-part-state.md`, "Scope"). Every powered piece a column
furnishes joins the network, so saving each would grow the save with every explored building rather than with what
the player changed, against the explored-area save budget (`DESIGN.md`, "Edits persist"). Loading derives a piece's
starting state and the block the balance puts on a consumer it cannot serve, but only where no store on its grid holds
energy: there, a consumer waiting for full stores keeps its record, or loading would restart it from a part-charged
store and lose the wait `docs/electricity.md`, "Dispatch and storage", sets. An authored device is always saved: the site's placements fix how many there are, so
they do not grow with exploration. See `packages/engine/src/core/sitePower.ts`, `SitePower.snapshot`.

A world can be found part-way through its work: a charger already charging its cell, a storage battery already
holding energy, a yard no one wired. These are content's to say, on the piece's own stock and the building's own
placement, so a column that furnishes later still holds them; a start only switches pieces. A found job belongs to
the piece and is started by the power owner as the piece is furnished, and a live supply that holds one with no owner
refuses before it changes anything, since a column furnished without it could not be furnished again. A supply that
only fills an inventory, as a stock report does, starts no job. A battery of a generated placement is told its share
before its piece is furnished, since the piece joins the network as it is furnished and a share told afterwards would
find it already empty; an authored battery carries its share from the start. See
`packages/engine/src/core/columnSupply.ts`, `createColumnSupply` and `FoundState`,
`packages/engine/src/core/batteryChargers.ts`, `BatteryChargers.preload`, and
`packages/engine/src/core/sitePower.ts`, `SitePower.startFoundJob`, `SitePower.expectStored` and
`SitePower.initialState`.

## Electric fence

The energiser is an ordinary powered piece and takes its supply as any other does; panels and gates are furniture
marked as fence, because a run needs pieces with their own damage, place and power. Pieces join where their footprints
share a side at one floor level; meeting at a corner is not joining. A gate passes the run on open or shut, since an
open gate is already a way in, while a smashed one is a gap. A run is worked out from the standing pieces and, like
link membership, is never saved; its power is asked at each contact, because a blackout changes no piece. It is live
while any energiser on it is powered, and more than one adds no shock: a spare guards against losing the first. See
`packages/engine/src/core/fenceRun.ts`, `fenceRun`.

A melee blow on a live piece shocks the attacker, player or zombie, and still wears the piece. Liveness is asked before
the blow lands, so the blow that breaks a run is punished too. A zombie's shock is applied once every zombie has moved,
so a killing shock cannot let a dead one finish its move. Shots, thrown items and blasts never shock, as nobody is
touching the fence. A shock does not stagger (`docs/stagger.md`, "Only melee staggers"). Zombies do not recognise a
live fence: they find a way round or bash. The pieces stay weak enough against blows and heavy enough against shoves
that a group gets through at a price rather than never.

The player starting to repair, move or take apart a live piece is shocked once, as by a blow. The work is not refused: a
refusal would switch the fence off in all but name, whereas a shock makes switching it off first a choice with a price,
the time the fence is down. Each start counts: going on with a running job gives no more, a paused job taken up again
shocks again, and a start refused for any reason gives none. The handling shock does not interrupt the job it started,
or continuing would shock without end. A shock that kills the player or knocks them out leaves nothing begun and nothing
in their hands. A gate has a door, and a door is never carried, dragged or pushed: a gate is used where it stands or
taken apart. See `packages/engine/src/core/longAction.ts`, `takeUp`, and `packages/engine/src/game/session.ts`,
`handlePiece`.

A live and a dead run look alike from afar, and only a look within use reach tells them apart, so a fence gives no
distant sign of whether the home has power. The zap is loud enough to draw others: fighting at the fence has a cost.

A player can build and repair every piece from common parts, the energiser with a circuit board besides, so the fence
is earned by salvage rather than by reaching a rare site. Taking a piece apart returns less than it cost. See
`packages/mods/skelly.electric-power/fence.content.ts`. To check it by eye and by play, use
`mods/skelly.deadvox.scenario.fence-look/README.md`.

## Laser turret

The turret is the defence that fights unattended, so what bounds it is where it is stood and what it costs to run, not
the player's attention. It covers a wedge in front of it, which makes aiming it at a way in a choice, and it draws
enough that running turrets competes with the rest of the home. It fires only where its beam can reach, so a fence or a
window that stops zombies and not the beam is a place to stand it behind. A window's frame stops the beam in the whole
block it stands in, as it stops sight, so a turret sees out only past a pane level with its trunnion: a large window
serves better than a house casement, and a high sill leaves it nothing. It holds fire while its owner is near the line: a defence that can shoot the player would be one to switch off
before going home. See `packages/engine/src/core/turret.ts`, `Turrets`.

It is an armoured gunhouse with the laser slung on one flank: the middle is taken by the systems a weapon of that power
needs. It is big and heavy enough that the player drags it to where it stands instead of carrying it. Since it covers
only what is in front of it, its front and its back differ: the sloped armour and the lens ahead, the framed hatch and
the inlet behind. The gun looks and fires from where it is drawn, so the yaw allows for its place beside the turn centre
and the player sees the beam leave the lens. Its armour, as it stands at rest, is cover for anybody else and hides
nothing from the turret itself: sight stops at whole blocks, so a crawler at its foot would otherwise be safe from it.
See `packages/engine/src/core/turret.ts`, `Mount`, and `packages/engine/src/core/blockEntities.ts`, `drawnBlocks`.

Each shot sounds like stored energy let go at once, which makes the turret a weapon and not a gadget. It is heard far
off and draws more, as fighting at a fence does, so the guard is not free. The hum and the whine before a shot are for
the player alone: one tells a live turret from a dead one and the other warns that it is about to fire, and neither
gives the home away.

The emitter is the rare part, and the rest is common salvage that any mechanic can mend. Taking a turret apart always
gives the emitter back, so moving or rebuilding a defence never destroys the find. The turret has no build or production
repair recipe until the emitter has a loot row (#2320): with no way to find the part, neither recipe could ever run in
play; the look start keeps `repair_laser_turret` so repair can still be exercised on its loose turret. A turret takes
as much breaking as a siren, so zombies can put it out only by working at it.

See `packages/mods/skelly.electric-power/turret.content.ts`. To check it by eye and by play, use
`mods/skelly.deadvox.scenario.turret-look/README.md`.
