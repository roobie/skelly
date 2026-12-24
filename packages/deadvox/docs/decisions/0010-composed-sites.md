---
read_if:
  - you add a composed-site ask, anchor, landscape cover or population mechanism
  - you change how a composed site draws its relief or water, or levels a building on it
  - you change how a fill ask claims cells, draws buildings, skips a crowded cell or stands occupants
  - you add or change a compound ask, how a large site's plan takes its cell or where a start stands in it
  - you make an ask present on some seeds only, or name an ask from somewhere that needs it to stand
  - you change what happens when a place ask cannot be placed
  - you add or change a link that joins two asks with a road
  - you change how a roads ask routes a site's road network, or where a road may run
  - you decide whether a world feature belongs in the city planner or authored layout
  - you change supply guarantees or the boundary between wave content and runtime events
  - you change Holdout's starting building or decide whether it should force a base location
  - you change the relationship between Holdout PoI occupants and waves
  - you park a vehicle at a composed ask
  - you change how a wave director composes waves, or what a run saves of them
---

# 0010 Composed sites compile content asks into the authored layout

## Decision

Compile scenario asks into the authored layout before rendering. The layout schema is
the shared output format and the target that grows: new world features belong there,
not in city-only extensions. This keeps one terrain consumer and leaves city cores as a
future ask kind rather than committing to parallel site systems. What the layout schema
can express limits composition, and that limit is a growth path rather than a wall. See
`packages/engine/src/core/composeLayout.ts`, `composeLayout`;
`packages/engine/src/core/schema/layouts.ts`, `SiteLayoutSchema`; and
`packages/engine/src/core/authoredSite.ts`, `AuthoredSite`.

Incremental composition tolerates imperfect seeds because redundant affordances are
cheaper to retune than per-seed correctness certificates. Where a scenario guarantees a
supply, its source count is the hard rule; distance curves express preferences, which the
engine samples without knowing what any band of them means. A scenario may leave every supply unguaranteed, as Holdout does; see
`packages/deadvox/docs/holdout.md`, "Supplies and progression". Do not introduce distance
bands or route certificates as admission gates. See `packages/engine/src/core/composeLayout.ts`,
`guaranteeIssues` and `composedSiteIssues`.

Anchors and wave pacing belong to content so mods choose placement kinds and pacing; the
engine only resolves anchors, and a wave names an anchor, or a list of them to draw from,
never a cell. Content either authors its waves as rows or names a wave director, which the compiler
expands per seed (see "Wave director"). Either way the compiler resolves arrivals before
the session, keeping event execution independent of world generation. Actor types own
strength rather than wave-specific overrides.
See `packages/engine/src/core/schema/scenarios.ts`, `ComposedSiteSchema`;
`packages/deadvox/mods/skelly.deadvox.scenario.holdout/holdout-waves.libsonnet`, `normal`; and
`packages/engine/src/core/eventRules.ts`, `advanceEventRules`.

A link joins two placed asks with one authored road: each end names a walk gate whose
`type` names one shared road profile, and a transition assembly docks on each gate, its
route bending the road between them and oriented gate-to-outward however it was
authored. A candidate placement counts only once the road fits — gates mated,
transitions clear of the bounds, the buildings and every unrelated reservation — and the
ask the road leaves is retried too, because no later placement can unblock a gate that
cannot host its transition or lead the road away. Refusals name the link, both ports,
the profile and the transition, so a blocked road is attributable rather than silently
dropped. The profile fixes the road's width and surface, so the laid track carries the
profile's surface and a link names none; a profile has no class until something reads one,
since a track has exactly a width and a surface. Gates on profiles of different surfaces
are refused, because the one transition a link names does not change surface. The first
content uses single routes. A cycle of links is not yet proven to compose: the composer
re-rolls a gated assembly's turn only for an arriving link, so a ring closes only for some
seeds, and a test pinned to one seed would break on any change to the random stream. The
first content loop (#2003) is the trigger to prove it. The first gated assemblies are road ends with one gate each, though the schema
still allows an assembly to export a pair of gates, because an internal road is a slot with
two ports, joined locally and re-exported as gates, so exported pairs cost no engine work
and wait only on content. The site's start stands just outside its start ask's outgoing road gate, facing
along the road, so the player opens the game standing on it. A start may instead stand facing inward, for a start
about what is behind the gate or past the door, such as a tower's ladder. The transitions are
authored pieces and the stretch between them is a layout track, so terrain, vegetation
and paper maps treat the whole road as one surface. See
`packages/engine/src/core/schema/scenarios.ts`, `SiteLinkSchema`;
`packages/engine/src/core/composeLayout.ts`, `planLink`, `fromExitFits` and
`linkDiagnostic`; and `packages/engine/src/core/templates.ts`, `portsMate`.

An ask with a template may park vehicles beside its building. A vehicle names its spot in the building's cells and
its facing as the building stands unturned, so the building's turn carries both and the vehicle keeps its place
however the seed turns the building. Its outline joins the ask's reservation, so no later ask or anchor lands on it, and
every road keeps off it, the roads of its own ask included, which its reservation does not bar. A spot on the building is refused at load, and so is a vehicle on a pool ask, whose rows need not share one plan.
See `packages/engine/src/core/composeLayout.ts`, `parkedBeside` and `askVehiclesIssues`; and
`packages/deadvox/docs/vehicles.md`, "Parked vehicles hold level ground".

Composed population does not inherit city street pressure: local occupants belong to
the authored sites, not an unrelated street population. Holdout PoIs admit their own
occupants, scaled by the quiet, moderate and intense site mix. Waves remain the forcing
function because they arrive regardless of which optional encounters the player chooses,
and the power plant draws them. Local danger and wave pressure serve different purposes;
see `docs/holdout.md`, "A landscape of destinations", and
`docs/holdout.md`, "Waves and attention".
For population admission and scenario authoring, see
`packages/engine/src/game/worldSetup.ts`, `SCENARIO_SITES`, and
`mods/skelly.deadvox.scenario.holdout/holdout-site.libsonnet`, `scenario`.

Holdout's start should feel like a good place with potential, not a forced base. A
shared damaged rural plot invites improvement without making the player keep it.
The architecture and condition remain reusable content rather than a scenario-specific
ruin mechanism; see `packages/deadvox/docs/holdout.md`, "Shelter plot". Placement belongs
to `packages/deadvox/mods/skelly.deadvox.scenario.holdout/holdout-site.libsonnet`, `scenario`.

## Fill asks

A fill ask gives each free cell of a grid one building, because a map needs many destinations and a
list of single asks cannot coordinate them: each would draw alone, so how many valuable sites a run
holds would be chance; a cell another ask had taken would refuse the whole site; and value could not
lean toward the far cells. See `packages/engine/src/core/schema/scenarios.ts`, `FillAskSchema`, and
`packages/engine/src/core/composeLayout.ts`, `placeFill`.

Its mix rows claim their counts of cells in order and the rest row takes what is left, each row
drawing from a pool content names. The engine therefore never learns what value or tier means: a
value tag on buildings would move that meaning into code. A row's pool rows keep their `atLeast` and
`atMost`, so a row of a few rare sites does not repeat one of them; see
`packages/engine/src/core/composeFill.ts`, `drawBuildings`.

A fill ask follows every place and compound ask, so the start, the unique landmarks, the large sites
and every guaranteed supply keep first claim on the ground. A cell that already holds a placed
building or a compound's plan is that ask's destination and gets no second one.

A cell whose building finds no room stays empty and the site still composes. A supply's source
count belongs to `guarantee`, and a fill's buildings count towards none, so one crowded cell breaks
no supply rule; refusing a site over it would bring back the per-seed correctness the decision
above avoids. Validation refuses
a pool row that could never stand inside a cell with its apron, and a cell's building is tried only
at corners where it fits in the turn drawn, so a crowded cell comes of where one seed placed the
buildings before it, never of a content mistake; see `packages/engine/src/core/composeLayout.ts`, `askCandidate`. Validation therefore counts
no crowded cells: it composes no seed, and a seed's crowding is not something an author fixes.

A row whose pool's `atMost` caps run out before its cells do is a content mistake, so validation
refuses a mix row that asks more cells than its pool can give; see
`packages/engine/src/core/composeFill.ts`, `fillShapeIssues`. Caps count within one row's draw and a
mix row's count is authored, so that bound needs no seed. The rest row asks a share of whatever cells
the seed left free, so a capped rest pool can still fall short on one seed and not on another. A mix
row claims only free cells with weight under its distance curve, and how many of those the asks
before it leave free depends on the seed, so it can claim fewer cells than it asks. Validation
cannot see either shortfall without composing seeds.

The composer records what became of every cell and how far each row fell short, because a review of
one seed must show what is missing rather than leave it silently empty. A row's unclaimed part is a
count, not cells with an outcome, so a review reads a row's shortfall from its counts, through one
projection that the review map and its seed sweep share. See `packages/engine/src/core/composeLayout.ts`,
`SiteComposition`, and `packages/deadvox/src/siteMapInspect.ts`, `rowShortfall`.

A row may stand occupants around its buildings, as explicit layout actors on open ground near each
one. Most buildings carry no spawn markers, and a destination's danger should follow the row that
placed it, not wait for every building to be authored with markers; markers stay the way to put
occupants inside. See `packages/engine/src/core/composeFill.ts`, `occupantSpawns`.

Occupants are spawned bodies like a release's members, so they keep apart by the same check on
each actor's real footprint, a fused mass's included, rather than a spacing of their own: whether two
spawned actors start inside each other must not depend on which mechanism placed them. Each body is
checked against every occupant already placed, whichever cell or compound stood it, because a cell's
occupants may stand at its edge beside the next cell's. Each mechanism keeps its own way of choosing
spots. See `packages/engine/src/core/spawnClearance.ts`, `footprintsTouch`, and
`packages/engine/src/core/hordeSpread.ts`, `hordeSpread`.

## Compound asks

A compound ask stands several buildings on one authored plan that takes one whole cell of a grid over
the bounds, because a large site, a perimeter round a few big buildings and some small ones, is one
designed place: its buildings stand where the plan puts them against each other, which separate place
asks could not hold. See `packages/engine/src/core/schema/scenarios.ts`, `CompoundAskSchema`, and
`packages/engine/src/core/composeLayout.ts`, `placeCompound`. "Compound" in this ADR means this ask
kind; a place ask's walled assembly, such as a road's end or Holdout's home compound, is one building
and not a compound ask.

Each child is its own layout building at a literal spot on the plan, so each keeps its own terrain
lot: a fence panel or a hall levels only its own ground, where one assembly of the whole plan would be
one flat pad a cell wide that no cell of a relief could level. A child names its building as a place
ask does, a template, an assembly with a style or a pool, and is admitted as a place ask's building
is. A child is a building to walk into, a stretch of perimeter, a gate, ground laid in the open or a feature,
things left standing there, so the review map lists only the first and draws the perimeter and gates as the
compound's outline. A feature is a kind of its own because a fence pen or a stack of stock has no inside: as a
building it would owe an entrance and be listed as a destination, and it is not a surface as ground is.

The plan takes a whole cell that no earlier reservation reaches into, centred in it, in a seeded
quarter turn, and its cell is drawn by a distance curve as a fill row's cells are. Taking whole cells
keeps Holdout's containment rule: a large site never consumes a neighbouring cell or shares its own,
so it reserves the whole cell and not only its plan, and an ask after it and the fill find the cell
held. The cell is the fill's: validation refuses a compound and a fill on
grids of different sizes, since a compound's cell would then split the fill's cells. Validation also
keeps every child on the plan and apart from every other child, every gate's road ports opening out
through the plan's edge, and the plan with its apron within one cell in any turn, so the plan itself
is never what refuses a seed; only the land under it or a full grid can. See
`packages/engine/src/core/composeLayout.ts`, `compoundIssues` and `cellGridIssues`.

Each child stands on the land by the rule every placed building follows, under "Relief" below: its
own levelled floor, and ground that stays a walk among its neighbours' lots and every lot placed
before it. Only the land or a full grid can refuse a compound, so the composer tries the drawn turn
and then the others in each free cell, in the cells' drawn order, and passes over a cell only when no
turn stands every child there with a gate opening onto the land, a road's width of ground past its
mouth, since a gate against the bounds' edge is a way in no road can reach. When none does, or
everything placed before it has reached into every cell, the site refuses as a place ask's would,
because a large site is a landmark and not redundancy. See
`packages/engine/src/core/composeLayout.ts`, `placeCompound`, `compoundCandidate` and `gateOnLand`.

A compound's ways in are the road ports of its gate children, because a road joining the compound
docks on a port, as a link docks on a place ask's gate: authoring each gate once on its piece
makes one value serve the road, the start and the review map, where a gate listed on the compound
would be a second copy of the opening that could drift from the fence. A gate child is therefore an
assembly, since only a kit piece carries ports. A compound start still needs a way in even when a
look skips the walk from the gate by naming a child entrance. The entrance belongs to the building,
not the plan: a fixed world point would miss it when either the building or the compound turns.
See `packages/engine/src/core/composeLayout.ts`, `compoundStartPlayer` and `entrancePlayer`, and
`packages/engine/src/core/composeCompound.ts`,
`opensOutOfPlan`.

The plan is owned ground: the layout carries it as a yard, and no tree grows there, since a compound's
open ground is its parade square and its vehicle park, not woodland. See
`packages/engine/src/core/schema/layouts.ts`, `SiteLayoutSchema`, `yards`. Its occupants stand
anywhere on that open ground between its children; markers in the children's own buildings stay the
way to put occupants inside.

A plan may also pave its open ground. Paving is a field of the ask, not a `ground` child, because a
child's template lays a flat floor on a levelled lot, while a square or a drive follows the land it
crosses. It only replaces the top block, so it yields to whatever has a better claim on a spot: a
building's own floor, water and its shore, steps, and a road or a track that crosses it. It clears
vegetation by a road's rule, and is published to the maps as a road's surface. See
`packages/engine/src/core/schema/scenarios.ts`, `CompoundAskSchema`, and
`packages/engine/src/core/authoredTerrainEvaluator.ts`, `createAuthoredTerrain`.

## Occasional compounds

A compound ask may carry a chance, so that the seed decides whether the run has it at all. The land a player learns
then holds some landmarks always and others only sometimes. An ask the seed does not draw places nothing and reserves
nothing, so its cell goes to the fill like any other, and the composition records it as absent. Each ask draws from a
stream of its own, so adding, removing or reordering asks never changes which others a seed has. A drawn compound is
asked for like any other: land that cannot take it refuses the site, as "Refused asks" says. Absence is therefore never
how a failure looks, and the review map and its sweep list the two apart.

Whatever needs a compound to stand may not name one with a chance: validation refuses it as the start and as the
target of a start's switch. A road join may name one, because a join reaches only what was placed. A place ask has no
chance, because it is the start, a unique landmark or a guaranteed supply. A look that reviews an occasional site takes
the chance off, so it shows the site on every seed. See
`packages/engine/src/core/schema/scenarios.ts`, `CompoundAskSchema`,
`packages/engine/src/core/composeLayout.ts`, `compoundDrawn` and `compoundTargetIssues`, and
`mods/skelly.deadvox.scenario.holdout/holdout-looks.ts`, `alwaysThere`.

## Road networks

A roads ask lays a site's road network: road classes, each a road profile with the steepest grade it climbs, laid in
order. A class lays at most one through road, between exits drawn on opposite sides of the bounds, and joins each of
its targets to the network laid so far: a place ask's building at its front door, a compound at a gate whose road port
is the class's profile, or a share of a fill's buildings. The network is routed rather than authored link by link,
because the land under it is drawn per seed: a link's fixed road can cross a ridge or a pond, where a routed road takes
the way round. A link stays the way to join two asks with a road whose shape is authored. See
`packages/engine/src/core/composeLayout.ts`, `layRoads`.

The router searches a coarse grid of the shaped land, relief and every lot placed before the ask, for the least-cost
route from a target to any laid road, pricing climb above length so a road follows the contours. A step is refused
when any piece of it no longer than a grid step is steeper than the class's grade, and so is a straight run when the
route is pulled tight, because a step's ends alone would let a road cross a ridge narrower than the step. A route
ends only at a grid point from which a straight run onto a laid road's centre line is open and within the grade, so it
meets that road's surface rather than stopping beside it, as a grid point near a narrow road can. A road keeps
off every reservation but the tracks, which it may meet, and off its own target's footprint or plan, reaching its door
or gate by a stub; each laid road reserves its surface as a track, so what is placed after it keeps clear. See
`packages/engine/src/core/composeRoads.ts`, `roadRouter`.

Under a track the ground is levelled across the road to the profile at its centreline and blends back to the land's
own over the shoulder, so a road on a hillside is a cut shelf, not a tilted strip; a lot's and a spawn's ground keep
their profile, as they keep off noise. See `packages/engine/src/core/authoredTerrainEvaluator.ts`,
`createAuthoredGround`. Along its length a road still climbs in one-block rises, so a routed class's surface must ease
them into slopes, and validation reports one whose surface sets no ramp length; why paving eases where other asphalt
does not: `packages/deadvox/docs/decisions/0013-ramps-over-voxel-steps.md`, "Decision".

The main classes come before the fill and the tracks after it. A fill building within a cell's width of a road laid
before it prefers, for the first half of its attempts, a turn whose front faces the road, so the approach draws its
driveway, and takes any turn after, so a road never costs a cell its building. Tracks join a share of the fill's
buildings, so they can only follow the fill; they leave from each building's front door, wherever it faces. See
`packages/engine/src/core/composeLayout.ts`, `placeChosen`.

A class whose through road cannot be laid after the placement's attempts refuses the site, because its exits and every
road after it hang on it. A target no road can reach is recorded unjoined, with why, and does not refuse the site,
because the destination still stands and can be walked to; the map's seed sweep counts a seed that leaves a named ask
off the network as disconnected, a failure of the site's design, and only flags one that leaves a fill cell off it.
An exit anchor stands on its through road where the road leaves the bounds, so a wave arrives by the road; each
further attempt steps inward along the road. So the through road's ends lie on the bounds, and layout validation
admits a track end there when the road meets the edge head-on, keeping its full width on the land up to the edge;
every other track point keeps half its width inside, as a slanted end would cut its width across the edge. See
`packages/engine/src/core/authoredLayout.ts`, `endsHeadOn`. An anchor that no attempt resolves throws, as any unresolved anchor does,
since validation guarantees its road and the land gives it room. See `packages/engine/src/core/composeLayout.ts`,
`composedSiteIssues` and `anchorColumns`.

## Relief

A composed site's relief is drawn per seed into the layout's terrain, before the first ask, from content that names
the landform kinds, their counts, sizes and rises, the steepest grade they may make together, and the water they hold.
Drawing into the layout keeps one terrain consumer, and drawing first places every ask on known ground, so retuning
where asks go moves no hill. A fixed-spot ask is the exception: its spot, building and vehicles set the calm ground the
landforms keep off. Each row draws from a seeded stream named by its id, so adding or reordering rows changes no other
row's random draws. Placement and acceptance still depend on row order: rows are drawn in order, and each candidate is
tested against the forms and water already drawn, so reordering rows can change which candidates are accepted and the
water levels, and with them the ground destinations stand on. Placement that ignores order is not built, since nothing
needs it. See `packages/engine/src/core/composeRelief.ts`, `composeRelief`, and
`packages/engine/src/core/schema/scenarios.ts`, `ReliefSchema`.

The landforms are the layout's primitives, a valley among them: a channel along a polyline, a ridge turned over, which
authored layouts can use too. Rises take the highest where they overlap, as do valleys and basins each among their own,
and the three then add, so crossing valleys do not dig twice while a pond still hollows a valley floor. See
`packages/engine/src/core/authoredTerrain.mjs`, `profileHeight`.

A landform is placed only where it stays inside the bounds' calm edge band, off the calm ground around every fixed-spot
ask in any turn it may take, and within the grade, which bounds the steepest of each kind it meets and adds them. A
landform that finds no such place is left out and counted in the composition's record, because relief shapes the land
and no ask, count or guarantee depends on it, while a refused site would lose a whole seed to scenery. A row whose
smallest draw has no room even on empty land is different: it is an authoring mistake that would leave its scenery
missing on every seed, so validation refuses it. Validation reads the same room the drawing places a form in, so it
admits no hill or water row that has no room. See `packages/engine/src/core/composeRelief.ts`, `roundClaim` and
`reliefIssues`. It does not judge a water row's depth, because the level a body settles at reads the drawn terrain and
the ground's noise, which only a draw has. The edge band keeps edge arrivals level and stops the blend to natural ground making a wall; the calm ground keeps a fixed spot level
on every seed. A cell anchor names its height, which ground drawn per seed cannot be held to, so a site with a relief
refuses one.

A body of water is a basin with an outline that holds it, cut where the land already lies lowest among its tries. Its
level stays below the lowest point of its rim by the ground's noise and its freeboard, so no edge of it stands as a
wall, and above its deepest bed by its least depth past the noise, so it always holds water. It reserves its outline,
grown by its shore and by the reach of a lot's blend, so no ask, anchor or occupant stands in it and no lot's floor
reaches its rim.

Each building and its parked vehicles stand on one floor levelled from the land, and a candidate is refused like any
crowded candidate when its cut or fill exceeds the foundation tolerance, or when the ground its lot shapes, blending
into the slope and into the lots beside it, would rise more than a block between neighbouring columns. A road
transition's lot passes the same test. The levelling bounds only the footprint, and its blend into a slope can be far
steeper than the slope, so walkability is part of the test rather than left to the grade. Noise keeps off a lot's whole
reach, so the test reads the ground that is built. Validation and the composer share the test, so a composed building
never fails the validation of the layout it is composed into. See `packages/engine/src/core/authoredLayout.ts`,
`levelledFloor`, `foundationFits` and `walkableAround`. Anchors, occupants, roaming groups and an overlook start are
placed by their column alone, and take their height from the ground the site will build, which flattens exactly at each
spawn's column. See `packages/engine/src/core/composeLayout.ts`, `settleOnGround`.

A start may stand on the open crest nearest any water, facing it, instead of where its start ask would stand it, so a
look fixture opens on the relief. A seed whose relief left out its water or every open crest still opens, on the highest
open crest or ground, so a look never refuses a seed. See `packages/engine/src/core/composeRelief.ts`, `overlookStand`.

The ground buckets landforms and lots by the rectangle each reaches into chunk columns, so a column reads those whose
rectangle covers it rather than every landform and lot of the site. See
`packages/engine/src/core/authoredTerrain.mjs`, `groundIndex`.

## Refused asks

A place ask that no attempt could stand refuses the whole site, because a place ask is the start, a
unique landmark or a guaranteed supply: a run without one breaks the supply rule or the start, and
quietly building it anyway would hide that. A compound that finds no free cell, or none whose land
takes its children in any turn, refuses the site for the same reason. A crowded fill cell is
different, as "Fill asks" says, and stays a warning.

The refusal carries the ask, the rectangle it owns, its reason and its last candidate, with the
buildings, tracks and record composed before it, so the review map draws how far the seed got
instead of showing only a message. A compound's candidate is a cell: one refused by the land carries
the last cell it tried, and one that found no free cell tried none, so its refusal carries none and
the map only labels it. The game drops that partial site and still refuses; the map alone draws it,
over natural ground, since the site's terrain plan is built with the finished site. See
`packages/engine/src/core/composeLayout.ts`, `ComposedSiteRefusal`, and
`packages/deadvox/src/siteMapModel.ts`, `buildOrRefusal`.

## Roaming groups

A roaming group starts at an anchor and is a horde of an authored size, so the ground between
destinations is not safe by default. It reuses the horde, which already strays by day, roams by
night and follows sound, instead of a second wandering behaviour; and it reuses anchors, which
already find clear ground at a distance from the start. An open anchor is a seeded point anywhere on
the land, where an edge anchor is where a wave arrives. See
`packages/engine/src/core/schema/scenarios.ts`, `ComposedSiteSchema`.

## Wave director

A wave director is content that the compiler expands, per seed, into ordinary event rules
right after it resolves the anchors. Jsonnet is evaluated once per content, not per seed,
so a schedule that differs between runs cannot be expanded there, and putting the seed
into content would make content identity depend on it. The session therefore still
receives explicit rows and never a wave-index formula, arrivals are resolved before it,
and the schedule is finite because the director names a horizon. See
`packages/engine/src/core/waveDirector.ts`, `composeWaves`, and
`packages/engine/src/core/composeLayout.ts`, `composeLayout`.

Nothing new is saved. The schedule is a definition, rebuilt from the seed and content on
every load; the run keeps only its history, each rule's members, start anchor and firing,
as it does for authored rules. Content identity and the simulation fingerprint refuse a
save whose content or code changed, so a load recomposes the same rules. The run refuses
a saved rule the recomposition lacks, and a recomposed rule the save never admitted
cannot fire. See `packages/engine/src/core/scenarioRun.ts`, `ScenarioRun`. A director that ran during play would need its own saved state, a second
clock beside the rule calendar and draws at firing time, the point most sensitive to
frame timing.

Time is cut into slots from the run's start, with at most one wave in a slot. Each beat
walks a chain of weighted gaps across the slots, and an earlier beat takes a slot two
beats land in, so "a probe most nights and a big wave every few" is two beats of one
mechanism rather than two mechanisms. A beat may hold a due wave for a day phase; the
compiler does not know the start's time of day, since two starts on one site would
otherwise compose different worlds, so the phase condition is what keeps a wave to the
night. A beat may also end its hold: only slots starting before a set time since the run
started hold their wave, and a held wave may draw its arrival from a window of its own. The
compiler knows each slot's start on that same clock, so the deadline needs no new runtime
condition and leaves the session's event rules unchanged. A phase condition alone lets a
wave due after its night ends wait for the next slot's night. The held window prevents that:
the compiler still knows no time of day, so content sizes the window from its own start
row's time of day, ending it before that slot's night does. A wave whose slot is not held
draws over the whole slot and so can arrive at any hour. See
`packages/deadvox/mods/skelly.deadvox.scenario.holdout/holdout-waves.libsonnet`, `toMidnight`.

A wave's size is a threat budget: the threat curve at its due time times a share drawn
for the beat. It is spent on roster rows drawn uniformly among those unlocked, affordable
and under their most, and the members never exceed the horde count budget. Costs and
unlocks are the scenario's prices, not the actor's: a cost on the actor type would be one
scenario's pacing spread across actor packs, and another scenario may price a kind
differently.

Each beat's gaps, each wave's arrival time and edge, and each wave's size draw from their
own seeded streams. Retuning costs or the threat curve then moves no arrival time or edge
on a seed, so one world can compare two tunings. An edge is drawn per wave from named
anchors rather than as a fresh point, because only anchor resolution gives an arrival
cleared, flattened ground. An edge anchor may name the side it stands on, so a draw among
one anchor per side picks between distinct approaches rather than between points that
happened to resolve on one side. See `packages/engine/src/core/composeLayout.ts`, `edgeCell`.

Validation refuses a director without a horde count budget, an edge that names no anchor,
an arrival outside its slot, a phase deadline or held window on a beat with no phases, and
a roster row that is unknown, cannot join a horde, repeated, may exceed the budget, or that
no wave could field once it unlocks. The compiler also refuses
any compiled release over the budget, guarding the bound the session relies on. See
`packages/engine/src/core/waveDirector.ts`, `wavesIssues`.

## Growth constraints

- Asks are a union keyed by `kind`, so a new ask kind is one entry.
- Reservations are one plain list of rectangles that every ask, nested generators
  included, reads and adds to.
- Route checks run on the composed layout, not on city-only route code.
- Asks form a tree: an ask may own an area and child asks. Holdout's flat list is the
  shallowest case; nesting need not be built yet, only not ruled out.
- Template eligibility (settlement kinds) is passed down the tree, not ignored, so a
  borough's kind narrows which templates fit in it.

Resolve landscape cover before dependent anchors, using the same density evaluator as
vegetation; units supply exclusions rather than their own tree pass. Spawn admission
must agree with the generated land. See `packages/engine/src/core/composeLayout.ts`,
`settleOnGround`, and `packages/engine/src/core/baselineCover.ts`, `createBaselineCover`.

A compound ask is one level of that tree: an ask that owns an area and literal children, under
"Compound asks". Deeper nesting, children that are asks of their own kinds, and route diagnostics
need their own mechanisms; these constraints keep their extension points open without pretending
they are implemented.
The horde count budget is content and bounds every release, authored or directed, as the
sum of its members. The player-position horde target remains an engine constraint; move
it to content when adding a target mechanism.

## Rejected alternatives

Compiling asks reuses authored rendering without inheriting city shape or making
correctness certificates the cost of each retune.

Extending the city scenario would lose woods, tracks and terrain, which are what make the
shell choice a real trade-off, and would keep the forced hatch and map pool. It would also
leave two site systems standing for good.

Asks on hand-authored layouts would need per-seed validation of every layout, the
correctness burden Holdout does not want.
