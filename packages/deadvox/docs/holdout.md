---
read_if:
  - you're designing or implementing Holdout's world, encounters or progression
  - you're changing Holdout's power plant, wave attention or high-ground threats
  - you're changing Holdout's wave pacing, its wave roster or where waves arrive
  - you're changing group-level light sensing or source habituation
  - you're changing the floodlight, how far it draws waves or where the home compound mounts it
  - you're authoring Holdout PoIs or deciding what varies between runs
  - you're changing the shelter plot, its breach or its condition-look fixture
  - you're changing the start's parked 4x4, its fuel or its wear
  - you're changing where building materials come from, or what the scenario guarantees
  - you're changing Holdout's home compound, or what shares the plant's grid
  - you're changing the destination classes, their counts, occupants or the destinations-look fixture
  - you're designing or changing a large site, such as the military complex, or its look fixture
  - you're changing Holdout's relief, its water or the overlook-look fixture
  - you're selecting Holdout phase questions or designing modular plant repair
  - you're changing a P1 mechanism (housing slots, part-gated modules, ruin, part service) or its fixture start
  - you're authoring part condition gates, seeded failures or plant service jobs
  - you're building or authoring plant instruments, such as the RUN lamp, module dial, load gauge, slot fault flags or fault labels
---

# Holdout

## Design contract

Holdout is an endurance scenario about building a home worth returning to and defending.
These rules own its intended experience. The P1 plant restoration is built, under "P1 build
specification"; later phases remain intent until their own build.
The construction playtest belongs to `SLICE-5.md`, "Settled base-building playtest rules";
the composition architecture belongs to `docs/decisions/0010-composed-sites.md`, "Decision".

## A landscape of destinations

The map is a 1 × 1 km square with one self-contained point of interest wholly inside
most 100 m × 100 m cells. Cell containment gives every part of the map a distinct
destination without letting a large compound consume its neighbours; an empty map leaves
exploring nothing to find and waves nothing to interrupt. A fill ask places them after
the home and the plant's stores; see
`packages/deadvox/docs/decisions/0010-composed-sites.md`, "Fill asks", and
`mods/skelly.deadvox.scenario.holdout/holdout-destinations.libsonnet`.
[Site placement and the start](#site-placement-and-the-start) owns what containment means. To review the
filled land by eye, use
`mods/skelly.deadvox.scenario.holdout.destinations-look/README.md`, "Holdout destinations look".

Destinations come in classes of rising worth, and most are small: a few great prizes,
more good finds, many ordinary sites, and the rest small finds or open ground; see
`mods/skelly.deadvox.scenario.holdout/holdout-destinations.libsonnet`, `fill`. A few great
prizes among many small ones gives a trip a reason and a choice; an even spread would
make every direction the same. The valuable classes lean away from home so the
first days' trips are short and the best finds are far. Size, danger and loot usually
rise together but are separate content values, so a quiet rich site or a crowded poor
one stays possible.

The valuable classes are chiefly the trades' work sites: military, medical, laboratory,
construction and industry buildings from the shared work-sites pack, each stocked with what
its trade used, so where to go depends on what the player lacks; see
`docs/building-pathway.md`, "Worked example: work sites". A site keeps its tier and the tiers
beneath it wherever it stands, so a prize far out holds the trade's best stock and not the
land's ordinary one. The land has one armoury and one closed laboratory in every run: they are
its two great prizes, and a run without either would have no far goal. The armoury stands in the
military complex, under "Large sites", and the laboratory is drawn by a fill row's quota. Every other site,
small posts included, is drawn by weight under a cap, so no run is all of one trade.

The trades' small posts are a class of their own beside the homes, with the homes' crowd less
its farmers, who belong to the farms. No class brings workers: the busy and intense classes
ring military, medical and industrial prizes alike, and a site's trade shows in its own spawn
markers, so a class-wide worker crowd would put labourers around an armoury. See
`mods/skelly.deadvox.scenario.holdout/holdout-destinations.libsonnet`, `occupants`.

A PoI can be a lone shack in the woods with a rusty knife or a large construction
site with abundant materials and enemies. Small discoveries matter alongside ambitious
raids; not every destination needs to be a building complex.

Danger follows the same shape: each class stands its own occupants around its buildings,
so most sites are quiet and the few great prizes are intense. The contrast gives
exploration both relief and danger rather than making every supply run the same
encounter. A few small groups roam the open ground between
destinations, so a trip is never only a walk. Local encounters do not replace
waves: the player can choose which PoIs to approach, but waves arrive regardless.

Keep the same landmark kinds across runs while varying their placement, contents and
approaches. Familiar functions reward learning; changed routes and circumstances keep
that knowledge from becoming a memorised itinerary. The unique power plant remains a
landmark rather than a random substitute for another kind of home resource.

## Large sites

A large site is one compound that takes a whole fill cell: a perimeter round a couple of big
buildings and some small ones, on one authored plan. It keeps cell containment: it takes a cell
nothing else reaches into and stays inside it, so it never consumes a neighbour, and the fill builds
nothing else there. Its cell is the fill's, one cell size authored once for both; see
`mods/skelly.deadvox.scenario.holdout/holdout-destinations.libsonnet`, `cellMetres`. Its buildings are
the trades' own work sites, so their loot and spawn markers are those sites' own, and its yard stands
occupants of its own. Each building is its own layout building on its own levelled lot, by the rule
under "Relief", so the plan needs no cell-wide pad; where the land will not take every building, the
site tries another turn and then another cell. See
`docs/decisions/0010-composed-sites.md`, "Compound asks".

Every large site's plan starts from references, real places and games alike, taken as patterns and
never as a copy of one base or one level: references make a site plausible, and its play comes from
choosing which patterns to keep. The other large sites follow #2350.

The military complex is the first: the army's camp behind a chain-link fence. Its plan follows how
garrison compounds are laid out: a living half by the main gate, with a guardhouse beside the road in
and barracks round an open square; a working half at the back, with the motor pool's shed, its
vehicle park and fuel point, and the depot; the arms behind a fence of their own in the corner
farthest from the barracks; and a vehicle gate of its own into the motor pool. Those patterns are
chosen for play. The sight line from the main gate crosses open ground to the armoury's inner fence,
so the prize is seen before it is reached. The parked vehicles give cover on the way in from the
motor-pool gate, so there is more than one way in. The one armoury stands in the complex rather than
alone in a cell, so the great prize sits behind the complex's garrison. See
`mods/skelly.deadvox.scenario.holdout/holdout-military-complex.libsonnet`, and
`test/militaryComplex.test.ts` for the properties that it takes one whole cell, that its perimeter is
shut but for its gates, and that every building's entrance is reachable through each gate alone. To review it by eye, use
`mods/skelly.deadvox.scenario.holdout.military-complex-look/README.md`, "Holdout military complex look".

## Site placement and the start

The home is the hub of the site and takes a fixed spot in the middle of the map, for two reasons: the
plant's stores and the valuable destination classes are placed by distance from it, so its spot decides whether they
fit; and the start must sit mid-sheet so its kit map covers the land around it. The home's corner stands at the
centre of the bounds. A cell grid aligned to the bounds puts that centre on four cell corners, and a placement's
position is its building's corner, so the home lies within one of the four middle cells rather than across them. Map
size and cell size are content. See `packages/engine/src/core/schema/scenarios.ts`,
`PlaceAskSchema`, for a fixed spot, and `packages/deadvox/test/holdoutStart.test.ts` for the property that the start
lies on its kit sheet.

The start offers a worn 4x4 parked beside the shelter on a few litres of fuel. It is a resource made to fail: it
carries the player out and back a few times rather than becoming the run's transport. Its fuel runs out once engines
burn fuel (#2299), and its worn parts give out once condition and collisions act on driving (#2301); until both land
it drives as a new vehicle would. See
`packages/deadvox/mods/skelly.deadvox.scenario.holdout/holdout-site.libsonnet`, `worn4x4`, and
`packages/deadvox/test/composedHoldout.test.ts` for the property that it starts short of fuel and worn.

A destination's envelope has one owner. A road transition docked at a gate belongs to that gate's destination, so it
lies inside the destination's envelope and not in the road between destinations. See
`packages/engine/src/core/composeLayout.ts`, `containmentFailure`.

A literal joins the destination catalogue only once the support proof holds it, because
an unheld cell falls in a later cascade. Rural eligibility is a second gate, not permission
to bypass that proof. `test/buildingSupport.test.ts`, "reports support and rural eligibility for every Holdout admission candidate", keeps the evidence current.

## Relief

The land is rolling hills cut by a valley or two, with a ridge line or two, about ten to twenty metres from valley
floor to crest, with ponds and a small lake in its hollows. Relief shapes the routes and views between destinations, and
what is placed later, large sites, roads and land cover, is fitted to it rather than fighting it. All open ground stays
a walk, the slopes where a building's level lot meets the land included, because the player and the waves both cross
the land on foot; climbing belongs to what is built on it, see "Contested height".

The relief is drawn per seed into the layout's terrain, so each run's land differs and the site's one terrain consumer
reads it. The home and the bounds' edge band keep calm ground, so the start's spot always levels and edge arrivals and
the land's meeting with the world around it stay level. Every building and its parked vehicles stand on a floor levelled
from the land within the foundation tolerance, with ground round the lot a walker can climb: the same test layout
validation applies, so a composed site never fails its own validation, and a building that would need deeper cut or
fill or a steeper blend finds another spot or leaves its cell empty. The plant stores, a place ask with no calm ground
of their own, keep a distance band from the shelter that reaches into the shelter's calm ground, so some of their tries
always fall on level land.

The shape, its counts, its steepness and its water are content; see
`packages/deadvox/mods/skelly.deadvox.scenario.holdout/holdout-site.libsonnet`, `relief`; why a composed site draws it
this way is `packages/deadvox/docs/decisions/0010-composed-sites.md`, "Relief". A form or body that finds no place is
left out, and the map's seed sweep flags the seed. The landforms are sized to Holdout's land, so a look that shrinks
its bounds leaves the relief out. The `skelly.deadvox.scenario.holdout.overlook-look` fixture starts on
a crest over water, and `test/holdoutRelief.test.ts` sweeps the properties across seeds.

## Shelter plot

The shelter is a whole damaged rural home plot, not an isolated house. Its yard and
outbuildings make returning home and improving a defensible place part of the same
experience. Preserving the old small shelter's architecture or starting affordances
would constrain an unfinished scenario without protecting an established play contract.
The shared rural house and plot briefs remain the requirements, rather than a special
Holdout brief that excuses missing household services.

Use a fixed breached answer that shares its unaffected slots with its intact twin.
Literal missing geometry makes the repair invitation deliberate; condition describes
what remains and must not secretly cut new holes. Condition belongs to its owning
scope, so weathering the house does not silently weather its yard. Its values remain
content tunables, not Holdout branches in the engine. See
`mods/skelly.deadvox.buildings/rural-damaged.jsonnet`, `breachedHouse` and `condition`,
and `packages/engine/src/core/templates.ts`, `compileAssembly`.

The architecture belongs in the buildings pack because the same damaged rural home
must be useful to other scenarios and products. Structural corrections belong in the
common intact house before its breached twin, not in a private shelter fork. Bearing
partitions and their lintel protect the existing central walk while supporting the
front-room slab. Concrete corbels tied to the wall tops carry the projecting corners
without requiring a special support rule for this building. See
`mods/skelly.deadvox.buildings/rural-house.jsonnet`, `shell` and `cornerCorbels`.
The buildings' fit proves room and fitting reach, not structural support or operational
power. See `packages/engine/src/core/structureSupport.ts`, `createSupport`.

Placement, supply guarantees and wave pacing remain scenario concerns in
`mods/skelly.deadvox.scenario.holdout/holdout-site.libsonnet`, `scenario`. The spawn uses
the plot's entrance rather than preserving the old house's entrance. Visual review
uses `mods/skelly.deadvox.scenario.holdout.condition-look/README.md`, "Shelter condition look",
so judging the breach and condition does not require a supply trip or surviving a wave.

## Home compound

The plant is the home: the shelter plot and the plant's hall stand together as one home compound, which the start ask
places as one building. A home apart from its most valuable installation would split what the player defends between
two places a trip apart, and the waves the plant draws would come to a spot the player does not live in. One building
is also one grid, so the plant powers the home's equipment with no cable, and nothing beyond the compound draws on it;
see `docs/electricity.md`, "Authored building wiring", for the grid rule and what carries power between grids.

The compound is its own assembly of the shared breached plot and the plant's hall, not a Holdout fork of the plot, so
the plot stays the shared building the condition look compares with its intact twin. The hall stands beside the
plot with its door by the yard path. The hall is its own assembly too, so a look can place the plant without the
home. See `mods/skelly.deadvox.scenario.holdout/holdout-home.libsonnet` and
`mods/skelly.deadvox.scenario.holdout/holdout-plant.libsonnet`, `plant`.

A floodlight stands in the open by the hall's door, on the plant's grid, so the restored plant lights the ground the
player defends. It also draws waves, so lighting the yard trades seeing for being seen; see
`holdout.md`, "Waves and attention". It is mounted fixed, and the player cannot build one until #2337: only an
authored placement is wired, so a moved or built floodlight would stand dark. See
`mods/skelly.deadvox.scenario.holdout/holdout-home.libsonnet`, `floodlight`, for where it stands, and
`mods/skelly.deadvox.scenario.holdout/holdout-plant.libsonnet`, `floodlightPad`, for the piece.

## Supplies and progression

A rich site supplies most essentials in its speciality, not everything the player could
want. Construction sites offer building materials such as brick and planks; advanced
defences require military or laboratory access. Separating bulk essentials from advanced
specialities keeps excursions worthwhile as the home improves. Automated defences are
part of that ambition, not a reason to turn every supply site into a universal stockroom.

No supply but the plant's spares is guaranteed. Construction sites are drawn like any other
destination, so a run may have no building materials near home or no construction site at
all, and the rest comes from salvage and loot. A run short of planks is variation to play
around, and a guaranteed pile would make every run's first days the same. The plant's
stores are guaranteed because restoring the plant needs a reachable spare; see
`mods/skelly.deadvox.scenario.holdout/holdout-site.libsonnet`, `scenario`.

The unique thermal electric power plant is the home anchor. It starts broken but is
repairable, making restoration part of progression. Its fixed resource gives the player
an unusually valuable reason to build around it rather than relocate. Repaired, it
provides inexhaustible energy for increasingly ambitious electrical equipment, with
automated laser turrets an end-game example. Inexhaustible energy does not settle output
capacity or equipment requirements; content must define those without equating energy
with unlimited instantaneous output. The value of the installation, not an arbitrary home designation,
makes defending it worthwhile.

Restoration means finding or crafting a spare part and fitting it, rather than repairing
an independent plant health value. The plant reports only its housings and slotted parts.
A housing is itself a block-scale part with its own condition; see
`packages/engine/src/core/blockEntities.ts`, `BlockEntities.conditionOf`. It is not a
second condition for the assembly. Use placed housings with item slots, not vehicle-style
fittings: those would promise a movable plant despite its fixed thermal resource.
The cross-kind rule and phased adoption belong to
`docs/decisions/0011-lazy-part-state.md`, "Scope". Its lazy-state constraint keeps
inspection from making every component permanent save data.

Each output module is a separate source with content-authored required slots and
capacity, and every module of the plant supplies the home compound's one grid. A
single-module plant uses the same mechanism; later progression adds modules through
content rather than a second repair system. Reuse
`packages/engine/src/core/sitePower.ts`, `SitePower`, which wires each placement's
grid; see `holdout.md`, "Home compound". Do not average
part conditions into output: a pristine casing must not compensate for a ruined
controller. Modules convert energy from the shared heat source. Whether that source
caps their combined output remains open; any such ceiling belongs in content. Temperature will become part of the plant's simulation, so no mechanism may assume it never will: the heat source stays a quantity a later phase can model, not a constant built into code.

Each requirement has a content-authored minimum condition; omitting it means the part
stops working only at ruin. Ruin is the lowest threshold of the same predicate, not a
second gate mode, so content can choose simple survival behaviour without a hard-coded
substitute for authored gates. The gate reads stored or computed condition through
`packages/engine/src/math.ts` and writes nothing, preserving lazy part state. A part's
condition does not drop while its module runs: there is no wear by use. The plant's
instruments show a part below working condition by reading this gate, not by owning it;
see `holdout.md`, "Plant instruments".

Plant service takes the parts path in `DESIGN.md`, "World repair selection": one job
removes or fits one part, lives in the piece's work slot, requires a review and explicit
Start, and supports pause and continue from the ring. Time and tool/skill requirements
are authored per part. Instant service is that same job with zero time and no tool or
skill, still with review and Start; there is no item-exchange path or separate instant
mode, and it is done at Start, so it never shows a running job its review called
instant. Reusing the piece's work owner avoids two paths for fitting a part. Service time
is Holdout's core tension: work exposes the player during a lull before the next wave,
while per-part times keep trivial swaps from inheriting heavy maintenance costs. While
a service job is under way, its module does not run: service is a maintenance window.

A fit's review lists each fitting spare the player can reach as its own row, with its
condition and where it is, and the picked spare is the one the job escrows and fits.
An automatically chosen spare hid which part went in, so a part just removed to the feet
stayed there while another went in, and looked duplicated. See
`packages/engine/src/core/craftCommands.ts`, `CraftCommands.partServiceOptions`.

The spare a fit takes may be held in hand at Start, which takes it from the hand; any
other held item still refuses the job for full hands. A player naturally picks up the
spare and then works on the piece, so refusing because the hand holds the very part to
be fitted is a false refusal. See `packages/engine/src/core/inventory.ts`,
`Inventory.handsFreeBut`.

Each blueprint slot carries its own name, while position and socket art belong to
optional slot anchors on the housing, so a modded housing without anchors still
lists named slots. Anchors are all or nothing: a set that misses, repeats or
invents a slot is a content error, not a quiet list-only fallback. Socket art
reuses furniture shape boxes, so art keyed to the part kind and uniform art are
both content choices with no code. Socket art is optional: an anchored slot
without it gets a default marking of its pick region, because an empty vehicle
site has no part and no authored art, so the default must work with no content
and keyed art is optional content on top. See
`packages/presentation/src/render/slotSockets.ts`, `siteMarks`. On an anchored housing each slot's fault flag
stands on its anchor's mount. The Work on picture shows the world's own
instruments with the piece, because a second dial drawn only for the UI would
be debt. See `packages/engine/src/core/housing.ts`, `housingContentIssues`, and
`packages/presentation/src/render/plantInstruments.ts`, `PlantInstruments.depicted`.

Author the required initial failure, with the seed choosing among authored critical
failures, and a reachable spare or crafting route. Each non-critical part's seeded
condition range must stay above its requirement's minimum, so random condition cannot
introduce failures outside the authored set. Parts should be abundant across supply
destinations, with recipes broad enough that ordinary loot-table items probably always
permit repair. This is not a guarantee about every
random loot roll, nor permission to hide a guaranteed spare in engine code.

Destroyed housings release surviving internals into ordinary world item piles through
`packages/engine/src/core/furnitureMove.ts`, `ruinFurniture`. If drops have no room,
the piece remains standing at full damage; no contents disappear. This follows
`DESIGN.md`, "Vehicles", where surviving detached parts remain world items. Do not
introduce a wreck owner beside piles or ruin pristine internals merely because the
housing failed: both would replace a shared, understandable consequence with a second
rule.

## Waves and attention

Holdout's waves come from a seeded wave director: a small probe most nights and a big wave
every few days, each spending a share of a threat that grows with the run; see
`docs/decisions/0010-composed-sites.md`, "Wave director", and
`mods/skelly.deadvox.scenario.holdout/holdout-waves.libsonnet`, `normal`.

- **Night first, then any time.** For the first five days every wave waits for night and
  lands on the night of its own day. After that a wave is due at any hour, small hours
  included, and arrives when due, day or night. Daylight starts as a break from new
  arrivals for scavenging and building, and its ending makes a defended home meet pressure
  during excursions too. Surviving waves and local enemies keep the early days from being
  safe.
- **Probes from the first night, big waves later.** The first probe comes on the first
  night, and the first big wave no earlier than three days into the run, so the pressure
  starts at once while a preparation window before a real threat remains.
- **Mixed waves move per kind.** Each kind in a wave moves as its own group from one shared
  release point towards one shared target, so fast kinds arrive ahead of slow ones. This
  reuses the horde model unchanged and gives a wave a vanguard.
- **Loot-bearing shamblers join waves.** The military, medic, worker and farmer shamblers
  come with their pockets, priced like shamblers because they fight like them; military
  ones unlock later. Their pockets reward fighting a wave, but must not make defending
  home an easier replacement for specialist-site raids.
- **Arrival sides are drawn uniformly.** Holdout has an arrival anchor on each side of its
  land, and each wave draws one independently, so a side may repeat. This is provisional,
  kept simple until a procedural pattern of sides replaces it (#2340).

The plant anchors both the player's investment and wave attraction. Waves remain the
forcing function because they come regardless of optional PoI fights, and the plant
draws them. Arrival and attention are distinct: going quiet stops fresh attention, not
the arrival of groups. Already-alerted groups continue toward the last-known spot.
This lets quiet operation matter without erasing a threat that has already noticed its
target. The plant's detectable emissions must make that cause understandable in the
world. Far noise is required alongside near noise: imprecise perception over long
ranges lets distant activity draw attention without revealing an exact target.

Hordes hear a list of world sources, the player's own sound among them, through the one
set of perception tiers. A plant that sounds all the time has no place in a model where
hordes hear only the player's latest one-off noise, and a second hearing path would let
the two disagree. See `packages/engine/src/core/agentPerception.ts`, `soundTier` and
`farBearingTarget`.

Each producing module makes its own authored loudness, a synthesized hum, whatever its
output, so the plant's noise follows the modules the player runs: more modules, more
sources, and a module that stops producing falls silent at once. A running module's
output never varies, so deriving loudness from it would compute one constant from
another; authoring it on the module is the honest model with one value. See
`packages/engine/src/core/sitePower.ts`, `SitePower.sounds`.

Sound and light both give a wave a target. Every light the player is not carrying
draws a group: a powered fixture, a dropped flare or glowstick. What feeds
a light is not an attraction rule, because the group sees only that something is lit.
A carried light already exposes the player to a member's sight, so it does not also draw
the group. A light draws only when a member sees it, by the same light sense individual
zombies use, so walls and covered windows stop it and sunlight masks it; the group's
centre is not an eye and may stand inside a wall. See
`packages/engine/src/core/agentHorde.ts`, `AgentHorde.seenLight`; and
`packages/engine/src/core/agentPerception.ts`, `visibleLightTarget`.

How far a light draws is content, its authored `seenFrom`, so a floodlight draws groups from well beyond a household
lamp with no rule of its own. See `packages/mods/skelly.electric-power/electric-power-furniture.jsonnet`, `floodlight`.

A target is kept through silence or darkness until the group arrives, and noticing the
same source again refines it; at a waypoint with nothing new, the group strays around it
as below. Switching a light off or stopping a module therefore stops fresh attention,
not a group already on its way. Far hearing does not point at the plant: it sets a
waypoint a fixed distance along a noisy bearing, so a far wave walks that stretch and
must hear the plant again to close in. A quiet plant therefore loses distant waves and a
running one pulls them in step by step, which is how going quiet matters without an
extra rule. A seen light is exact, so it counts as heard near. A released wave is not
drawn by a light: it was sent to where the player is, and the player's lamps stand there,
so a lamp would turn the hunt into a search that ends calm at the player's wall.

A wave keeps its target unless a surer source arrives: a near sound or a seen light
replaces a far target, and a source no surer does not divert it. So a far gunshot on a
supply run does not pull a wave already committed to the plant, and a flare does not
pull one already closing on a near hum. Surer means the near or far tier, so the rule
needs no loudness or brightness strength the tiers do not produce. When a sound heard
near and a seen light come at the same moment, the sound wins by plain precedence: both
are exact, and the commitment, not the choice, keeps the group from switching later. A
group drawn by light attends to a place, so it bashes what is in its way intermittently,
by the bashing rule in `packages/deadvox/DESIGN.md`, "Senses and AI". See
`packages/engine/src/core/agentHorde.ts`, `AgentHorde.updateHordes`; and
`packages/engine/src/core/agentPerception.ts`, `surerHearing`.

A group arrives at a source only when it is within its arrival radius and can get no
closer: it reached the source, or it gained no ground for the stall time. So a source
noticed from inside the radius still draws the group in, and a source it cannot reach
ends the commitment once the group is within the radius. A group stopped beyond the
radius stays committed until #2339 is resolved. A member bashing its way through counts as ground gained, because
bashing is attacking and the pause between blows is no sign the way is shut. A group at
something it cannot break gives up after a while instead of bashing forever, while one
breaking through stays committed: blows that do no harm count only for a capped time,
and a harmful blow or real ground gained renews it. A bash is loud too: its noise draws
groups like any one-off noise the player makes. See
`packages/engine/src/core/agentHorde.ts`, `AgentHorde.arrivedAtSource`; and
`packages/engine/src/game/session.ts`, `playNoisyWorldSound`.

A group that arrives at a located source, a sound heard near or a light seen, gets used
to it: that source no longer draws it, so a constant hum or a lamp left on stops
pulling the group rather than holding it in place, and the group strays around where its
last attention was until another source or a sighting draws it. Only a real source is
got used to. The player's one-off noise never is, and a far waypoint ends the commitment
without getting used to anything, because far hearing never found the source, so the
wave walks on by hearing again. Getting used to a source fades once it has been silent
or dark for the cool-off, so a restarted source catches attention again. A light is
known by where it stands, so a flare thrown somewhere new is a new source. See
`packages/engine/src/core/agentHorde.ts`, `forgetAbsent` and `lightKey`.

A group has no home: its home is where its last attention was, and by night it roams. A
member's sighting is attention too: it ends any source the group followed, without getting
used to it, and once sight is lost the group strays where it last saw its prey, not back
at the source. With several members in sight, the latest sighting counts. The arrival
radius, stall time, resisted-blow cap, cool-off and how far the group strays are content;
see `packages/engine/src/core/schema/actors.ts`, `ActorSchema`. One radius is code,
`packages/engine/src/core/agentHorde.ts`, `HORDE_ARRIVAL_METRES`: a wander or release point
is a place to walk to, so it counts as reached that close, and a group that close to a
followed source has arrived without waiting out the stall time.

Do not confuse this target contract with arrival placement. See
`packages/engine/src/core/eventRules.ts`, `advanceEventRules`, for event execution, and
`packages/engine/src/core/composeLayout.ts`, `composeLayout`, for compiled arrival anchors.

## Contested height

Big verticality must create playable routes and positions, not just tall scenery.
High ground is not very safe against specialised enemies: Brutes break constructions,
while leapers and climbers gain access by other means. Height changes how the
player defends a position rather than granting immunity to pressure. Construction
breaking and alternative access are distinct capabilities; neither implies attacks
through intact floors or damage unrelated to physical reach.

## Phase decisions

Card only the active phase's choices. Earlier play can reshape later questions, so
an up-front card queue for every phase would prematurely constrain the design. P1
restores the plant; P2 turns that investment into a defence loop.

P10's fliers are parked: flying actors need real three-dimensional movement, the
largest cost for the smallest part of the vision. Revisit after P6–P9 establish whether
height is contested enough without flight. This keeps the high-ground goal without
committing to an unnecessary movement system.

Plant instruments reflect real simulated state rather than constrain that state to an
invented display; see `holdout.md`, "Plant instruments".

## P1 build specification

P1 is built. The plant is restored by part service through
`packages/engine/src/core/craftCommands.ts`, `CraftCommands.partServiceOptions`, and the
command `craft.service-part`; modules gate on `packages/engine/src/core/sitePower.ts`,
`SitePower.available`; and `packages/deadvox/test/partService.test.ts` proves obtain, review,
Start, fit, power and reload. The sections below keep the reasons behind each owner. The
plant's instruments follow `holdout.md`, "Plant instruments": no temporary plant screen
stands in for them. Gates and service follow `holdout.md`, "Supplies and progression". The
shared heat-source ceiling remains a later question, so no code caps combined output and no
rule claims it unlimited.

### Slice A: lazy housing slots and transfer ownership

Housing slots belong to the block entity, not to unrelated pockets, so a plant's parts
have one owner and a pocket rule can never refuse a housing its own service; see
`packages/engine/src/core/blockEntities.ts`, `BlockEntities.housingView`, `takeHousingPart`
and `fitHousingPart`. The blueprint, slot compatibility and initial state are validated
content on the kind (`packages/engine/src/core/schema/furniture.ts`, `PartBlueprintSchema`;
`packages/engine/src/core/housing.ts`, `housingContentIssues`).

The view is a deeply readonly baseline with an owner-only sparse override: no override
means baseline, explicit absence means removed, and a changed item keeps its identity and
condition. An override whose condition equals the baseline is kept. Baseline variation
derives from the world seed,
the authored assembly identity and the slot path, never from allocated item UID or
observation order, so reading a housing in any order leaves the snapshot and the next item
identity unchanged and inspection makes no component permanent save data; see
`packages/engine/src/core/housing.ts`, `baselinePart`, and
`docs/decisions/0011-lazy-part-state.md`, "Scope".

Parts move between a slot and an owner only through
`packages/engine/src/core/inventory.ts`, `Inventory.housingTransfer`, which admits the
destination before either owner changes: a refused fit changes neither owner and allocates
nothing, and an accepted transfer leaves exactly one owner. The playable surface is the
piece's Work on review (`packages/presentation/src/ui/inventoryScreen.ts`,
`InventoryScreen.openWorldWork`); the look fixture is
`packages/deadvox/mods/skelly.deadvox.scenario.test-house.housing-slots-look/README.md`,
"Housing-slot look".

### Slice B: part-gated module sources

An inexhaustible source's output is content capacity, not fictitious generator fuel
(`packages/engine/src/core/powerContent.ts`, `PowerDeviceSchema`, kind `inexhaustible`),
and it joins the ordinary network (`packages/engine/src/core/power.ts`, `PowerNetwork`)
rather than a plant solver. A module produces only while
`packages/engine/src/core/sitePower.ts`, `SitePower.available`, holds. Switch intent stays
separate from that derived availability, so an enabled broken module does not produce and
no second readiness or plant-condition field is saved: the switch is the player's intent
and the parts are the truth.

The gate is a pure required-part predicate over the readonly view, whose failure causes
distinguish absent, incompatible and insufficient-condition parts
(`packages/engine/src/core/housing.ts`, `requirementFailures`). Each requirement's
content-authored minimum, with omission meaning failure only at ruin, goes through that one
predicate. Reads materialise no part and change no condition, and operation causes no wear,
so inspecting or running the plant cannot alter it. Housing requirements are explicit
content dependencies, not averages. Content validation rejects a non-critical seeded
condition range that can cross its minimum, so the authored critical-failure set stays
exhaustive.

Every parts, service or housing change settles power at the action timestamp first,
through `SitePower.aroundChange`, so no interval is supplied retroactively: a repair cannot
power the time before it and a maintenance window cannot produce. Maintenance
unavailability derives from the piece's service job and suppresses only the serviced
module; it is not a separately saved flag that could disagree with the job. The heat-source
ceiling is outside this mechanism pending its ruling, not rejected by it.

### Slice C: destruction preserves parts

A ruined housing's parts fall with it: `packages/engine/src/core/furnitureMove.ts`,
`planRuin` and `commitRuin`, beneath `ruinFurniture`, admit its slot contents in the same
whole-plan pile reservations as pockets, escrow and debris, not a second
post-destruction drop pass, so a ruin either keeps every part, with identity and
condition, or stands. Fitted parts keep their items; untouched baseline parts materialise
only once the destruction is admitted, so a refused ruin allocates nothing. The blow that
ruins a housing settles power before it, like any parts change
(`packages/engine/src/core/sitePower.ts`, `SitePower.aroundChange`), and a housing retained
by blocked drops is failed, not a live source. Lifting, setting down, sliding, dropping,
removing or destroying a module housing is a parts change too: power settles before it and
rebalances at its timestamp, so a housing off its placement stops producing at once while
its switch intent stays as it was; see `packages/engine/src/core/sitePower.ts`,
`SitePower.beforeRemove`.

### Plant instruments

World-mounted instruments make plant state discoverable without a temporary plant screen.
Each housing needs its own reading because a fault in one module is not a fault in every
source on the pooled grid. The period industrial look makes the housing read as maintainable
machinery; its enamel, brass, ivory and incandescent treatment belongs in
`packages/mods/skelly.electric-power/plant-instruments.libsonnet`, `panel` and `run`.

RUN and the dial's stopped position deliberately repeat one production truth: the emitting
lens works in darkness and at distance, while the incident-lit dial serves close inspection.
A renderer must not rebuild that truth from switches, fuel or parts, because a second
predicate could disagree with the simulation. See `packages/engine/src/core/power.ts`,
`production`, and `packages/engine/src/core/sitePower.ts`, `SitePower.instruments`.

Condition margin is useful where per-module delivered power is not: supply is pooled, sources
do not follow load, and condition does not derate output. The weakest required part matters;
averaging could hide it behind a pristine casing. Sharing `packages/engine/src/core/items.ts`,
`conditionBand`, with the item blips avoids a second damage vocabulary. The power owner supplies
the reduction so inspection stays lazy and the renderer owns no part policy. Replacements
better than the repair ceiling remain valuable; see `packages/engine/src/core/items.ts`,
`repairCeiling`.

Calibration and mounting must remain content choices, not renderer constants. Shared band
colours connect the dial to item blips, while tick position carries the reading without colour.
Decorative sway supplies the period feel without claiming fluctuating output or wear; crossing
a detent would falsely report a different condition. An empty required set has no weakest
part, so admission rejects it instead of inventing a producing reading. See
`packages/engine/src/core/schema/plantInstruments.ts`, `PlantInstrumentsSchema`, and
`packages/engine/src/core/plantInstruments.ts`, `plantInstrumentIssues`.

Mechanical flags remain meaningful on a dead bus. A powered fault lamp would go dark exactly
when diagnosis matters; a self-powered fault lens would introduce another emission rule.
Flags therefore need incident light and report slot failures, not shell damage. A retained
ruined housing may contain healthy parts. See `packages/engine/src/core/housing.ts`,
`requirementFailures`, and `packages/engine/src/core/sitePower.ts`, `SitePower.lights`.

A housing whose instruments carry a power switch is switched only at that switch, never by a
use anywhere on its body. The control is diegetic: the switch is the thing the player operates,
so aiming at it is the act of switching, and its lever pose shows the switch intent the player
set, which RUN alone cannot show when the source stops for parts. Housings without a switch keep
their use-anywhere control. The switch is picked by its own boxes as windows and doors pick
their panels, and only where the housing's drawn casing does not hide it. A switch can stand
inside the housing's own cells, so its cells cannot tell a use at the switch's face from one
through the housing, and a hidden switch must not be worked through its casing. See
`packages/engine/src/core/furniturePick.ts`, `switchDistance`, and
`packages/engine/src/core/sitePower.ts`, `SitePower.controlAt`.

Fault wording names the operational consequence rather than an invented damage threshold.
Unsuitability must not imply that a successfully fitted part could not fit its slot. Detail
exposes an authored minimum through hover or keyboard focus; omission must not turn the
comparison fallback into a claimed content value. Text belongs in
`packages/mods/skelly.ui/ui-screen-text.libsonnet`, `housingFault`, and its projection in
`packages/presentation/src/ui/housingFaults.ts`, `housingFaults`, under `INTERFACE.md`, "Text".
Service review must not repeat condition words already seen on the selected card; its
accessible blip follows `INTERFACE.md`, "Condition".

The module panel's load gauge reads its grid, not the module, so it stands on its own plate beside the
condition dial rather than replacing it; its reasons are in `docs/electricity.md`, "Authored building wiring".
Visual acceptance uses the isolated starts in
`mods/skelly.deadvox.scenario.test-house.plant-instruments-look/README.md`, "Plant-instrument look",
so BR judges mounting and readability without completing the restoration loop.

### Slice D: authored restoration loop

The plant's failures, spares and recipes are content in
`packages/mods/skelly.electric-power/thermal-plant.jsonnet`, and the plant and its
reachable supply destination are composed through
`mods/skelly.deadvox.scenario.holdout/holdout-site.libsonnet`, `scenario`. Service is a
parts-path job in the piece's work slot under `packages/engine/src/core/craftCommands.ts`,
`CraftCommands.partServiceOptions`, not a separate plant repair command or item exchange,
so the shared review, explicit Start, pause and ring-based continue serve the plant as they
serve any piece; zero-time work follows the same contract. Time and tool/skill requirements
are authored per part. No full-map viability solver or guaranteed random loot result
strengthens the authored-route ruling.

The Holdout start grants the skill the plant's part service asks for; see
`mods/skelly.deadvox.scenario.holdout/holdout-site.libsonnet`, `start`. Without it the
player could neither service the governor nor learn its spare's recipe, so a governor
failure would leave the plant unrepairable from the start.

The loop's proof is `packages/deadvox/test/partService.test.ts`, which traverses obtain,
review, Start, fit, power and reload through public command owners, paused service and
ring-based continue included, and the part-service steps of
`packages/deadvox/test/browser/craft-catalogue-flow.mjs`. Whole-world route sweeps stay on
demand under the repository test policy, and no test asserts production counts or exact
layouts, because both drift during development.

## Content ownership

Placement, site mix, loot, repair requirements, power and equipment values, wave pacing
and enemy capabilities belong in content. Code supplies the validated mechanisms rather
than selecting behaviour by Holdout-specific IDs; see `PILLARS.md`, "Content forward compatibility".
For the scenario and wave authoring boundaries, see
`mods/skelly.deadvox.scenario.holdout/holdout-site.libsonnet`, `scenario`, and
`mods/skelly.deadvox.scenario.holdout/holdout-waves.libsonnet`, `normal`.
