---
read_if:
  - you're implementing or reviewing electricity balance, blackout history or power saves
  - you're integrating appliances with power catch-up or changing electrical content
  - you're checking the reasons for electricity priorities, storage losses or restart behaviour
  - you're designing better solar panels and panel damage
  - you're wiring authored building devices into session power or changing player power controls
  - you're changing how a moved or built powered piece joins a grid, power cable or remote switching
  - you're changing consumer switches, what a consumer shows of its supply, or the plant load gauge
  - you're deciding which buildings share a power grid, or giving layout buildings a grid key
  - you're gating a source on its housing parts or service job
  - you're changing charger endpoint binding or powered furniture arrival
  - you're changing whether a found generator starts running
  - you're changing whether a running generator makes noise, or how far it is heard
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

Each placement is its own electrical grid, so a source powers only the facility it
stands in: a plant cannot feed fridges in shops far across the map, and a breaker
cuts only its own building. A facility's floors belong to one place, not separate
power puzzles, so a placement is one grid however many storeys it has. A facility
built from several placements, such as a house whose sources stand in a shed, joins
them by giving each layout building, and the showroom's slots, the same grid key. A
composed site's ask places one building, so a facility it composes is one assembly
rather than asks sharing a key: an assembly is already the unit that places several
buildings as one, and a second way to join them would be a second owner of the same
rule. See `packages/engine/src/core/schema/layouts.ts`, `LayoutBuilding` and `ShowroomSchema`; the home compound is
one such assembly (`docs/holdout.md`, "Home compound").

A powered piece joins the network by the piece that stands, not by its authored placement. A piece standing where
and as it was placed, or not streamed in yet, keeps its placement's grid, so a remote floor draws power before the
player visits it. A piece set down elsewhere joins the grid of the placement box it stands in; where boxes nest, the
smallest holds it, so a lamp set down in a building on a larger site joins the building. A piece outside every box,
carried or gone is wired into no grid. A building with no source is still wired, so a cable into any of its pieces
feeds the rest. See `packages/engine/src/core/sitePower.ts`, `placedPowerDevices`, `SitePower.gridOf` and
`buildingWires`.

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
it as set, so restoring supply does not undo a deliberate choice. Containers keep their ordinary open/search use;
their switch belongs on the opened inventory surface so power control cannot make their contents inaccessible. A
switched-on consumer that draws nothing says why, as its hint or on that surface, because a shed or disconnected
appliance must not look switched off; one that stands where no wiring or live cable reaches it reads not wired in.
The reason comes from the same request the balance admits by, so an appliance on but asking for nothing, such as a
charger without a job, reads idle rather than shed. A charger's own panel already owns its status, so its surface
shows the switch alone and reads one status. See `packages/engine/src/core/sitePower.ts`, `SitePower.control` and
`ConsumerSupply`, and `packages/presentation/src/ui/powerControlPanel.ts`, `powerControlPanel`.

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

## Cable

A cable carries power between pieces no building wires together. The player pays it out from one standing powered
piece, walks the route, and connects it at another; each step needs the player to reach the piece it works at, so
connecting needs both. The straight-line gap between the two pieces' boxes, at their closest points, uses up the
cable's length: detours don't count and no route is stored, because a stored route would ask for routing gameplay
the game does not have. One cable is paid out at a time. See `packages/engine/src/core/sitePower.ts`,
`SitePower.connectRefusal`, and `packages/engine/src/core/schema/items.ts`, `cable`.

A laid cable is held by the piece it was paid out from, which names the far piece by its identity rather than where
it stands, so a moved far piece keeps the link, a later piece at a gone piece's origin does not inherit it, and a
save keeps the link with the pieces and nothing else needs saving. The link carries power only while both pieces
stand within the cable's length, so lifting either end breaks it without losing the cable, and setting it down within
the length restores it. Taking a cable up gives back the same item, at the piece holding it or at the far piece while
the cable still reaches between them, so a cable never jumps back across a gap longer than itself. It goes onto the
player, and with no room there the take-up is refused; see `packages/engine/src/core/options.ts`, `takeBackTarget`.
The take-up's refusals, a gone cable, one that no longer reaches and no room, show before the player tries, as every
cable action's does. A piece holding a cable cannot be taken apart, and a ruined one drops it whole. See `packages/engine/src/core/blockEntities.ts`,
`LaidCable`, `packages/engine/src/core/sitePower.ts`, `SitePower.laidCables` and `SitePower.takeUpCable`, and
`packages/engine/src/core/furnitureMove.ts`, `planRuin`.

The siren is a decoy, so the player must be able to start and stop it without standing where the noise draws
attention. A consumer that offers cable control can be switched at the opposite end of its direct cable, whichever
way it was laid. This makes the cable the control line, not a licence to operate every appliance on a shared grid.
An intact line carries switch intent even in a blackout. Only a supplied consumer sounds, so audio and horde
hearing stop together on shedding or a power cut and resume if the switch was left on. See
`packages/engine/src/core/sitePower.ts`, `SitePower.remoteControl` and `SitePower.sounds`.

Cable is worked on the piece's entry on the inventory screen, because the furniture action ring is full, so a
powered piece in reach is listed there whenever it has cable to show or the player has cable to work on it. See
`packages/presentation/src/ui/cablePanel.ts`, `cablePanels`.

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
