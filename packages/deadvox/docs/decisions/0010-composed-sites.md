---
read_if:
  - you add a composed-site ask, anchor, landscape cover or population mechanism
  - you change how a fill ask claims cells, draws buildings, skips a crowded cell or stands occupants
  - you add or change a compound ask, or how a large site's plan takes its cell
  - you change what happens when a place ask cannot be placed
  - you add or change a link that joins two asks with a road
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
future ask kind rather than committing to parallel site systems. See
`packages/engine/src/core/composeLayout.ts`, `composeLayout`;
`packages/engine/src/core/schema/layouts.ts`, `SiteLayoutSchema`; and
`packages/engine/src/core/authoredSite.ts`, `AuthoredSite`.

> A's real limit is "whatever the layout schema can express". That is a growth path, not a wall:

> Long term this merges the two site systems into one: the layout schema becomes the shared
> output format and the city generator becomes one ask kind. B would keep two systems forever.

Incremental composition tolerates imperfect seeds because redundant affordances are
cheaper to retune than per-seed correctness certificates. Where a scenario guarantees a
supply, its source count is the hard rule; distance curves express preferences. A scenario
may leave a supply unguaranteed, as Holdout leaves building materials; see
`packages/deadvox/docs/holdout.md`, "Supplies and progression". Do not introduce distance
bands or route certificates as admission gates. See `packages/engine/src/core/composeLayout.ts`,
`guaranteeIssues` and `composedSiteIssues`.

> The engine just samples the curve and never knows what a band means.

Anchors and wave pacing belong to content so mods choose placement kinds and pacing.
Content either authors its waves as rows or names a wave director, which the compiler
expands per seed (see "Wave director"). Either way the compiler resolves arrivals before
the session, keeping event execution independent of world generation. Actor types own
strength rather than wave-specific overrides.
See `packages/engine/src/core/schema/scenarios.ts`, `ComposedSiteSchema`;
`packages/deadvox/mods/skelly.deadvox.scenario.holdout/waves.libsonnet`, `rules`; and
`packages/engine/src/core/eventRules.ts`, `advanceEventRules`.

> Anchors are content, and the engine only resolves them.

> A wave effect names an anchor (or a list of them to draw
> from), never a cell.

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
along the road, so the player opens the game standing on it. The transitions are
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
the seed left free, so a capped rest pool can still fall short on one seed and not on another; that
is the only short row a seed can have, and validation cannot see it without composing seeds.

The composer records what became of every cell and how far each row fell short, because a review of
one seed must show what is missing rather than leave it silently empty, and the review map's seed
sweep reads the same counts. See `packages/engine/src/core/composeLayout.ts`, `SiteComposition`, and
`packages/deadvox/src/siteMapSweep.ts`, `sweepSeed`.

A row may stand occupants around its buildings, as explicit layout actors on open ground near each
one. Most buildings carry no spawn markers, and a destination's danger should follow the row that
placed it, not wait for every building to be authored with markers; markers stay the way to put
occupants inside. See `packages/engine/src/core/composeFill.ts`, `occupantSpawns`.

## Compound asks

A compound ask stands several buildings on one authored plan that takes one whole cell of a grid over
the bounds, because a large site, a perimeter round a few big buildings and some small ones, is one
designed place: its buildings stand where the plan puts them against each other, which separate place
asks could not hold. See `packages/engine/src/core/schema/scenarios.ts`, `CompoundAskSchema`, and
`packages/engine/src/core/composeLayout.ts`, `placeCompound`. "Compound" in this ADR means this ask
kind; a place ask's walled assembly, such as a road's end or Holdout's home compound, is one building
and not a compound ask.

Each child is its own layout building at a literal spot on the plan, so each keeps its own terrain
lot: a fence panel or a hall levels only its own ground once the land has relief (#481), where one
assembly of the whole plan would be one flat pad a cell wide. A child names its building as a place
ask does, a template, an assembly with a style or a pool, and is admitted as a place ask's building
is. A child is a building to walk into, a stretch of perimeter or a gate, so the review map lists
the first and draws the others as the compound's outline.

The plan takes a whole cell that no earlier reservation reaches into, centred in it, in a seeded
quarter turn, and its cell is drawn by a distance curve as a fill row's cells are. Taking whole cells
keeps Holdout's containment rule: a large site never consumes a neighbouring cell or shares its own,
so it reserves the whole cell and not only its plan, and an ask after it and the fill find the cell
held. The cell is the fill's: validation refuses a compound and a fill on
grids of different sizes, since a compound's cell would then split the fill's cells. Validation also
keeps every child on the plan and apart from every other child, every gate's road ports opening out
through the plan's edge, and the plan with its apron within one cell in any turn, so no seed can fail
inside the plan. Only the cell can be refused, when everything placed before it has reached into
every cell, and then the site refuses as a place ask's would, because a large site is a landmark
and not redundancy. See `packages/engine/src/core/composeLayout.ts`, `compoundIssues` and
`cellGridIssues`.

A compound's ways in are the road ports of its gate children, because a road joining the compound
(#2351) docks on a port, as a link docks on a place ask's gate: authoring each gate once on its piece
makes one value serve the road, the start and the review map, where a gate listed on the compound
would be a second copy of the opening that could drift from the fence. A gate child is therefore an
assembly, since only a kit piece carries ports. The compound records each gate where its child stands
turned, so the review map draws it and a start may stand at one: a compound with a gate may be the
start ask, and the player stands just outside its first gate's mouth facing in, by the same rule
that stands a start at a link's gate facing out. See `packages/engine/src/core/composeLayout.ts`,
`compoundStartPlayer` and `gatePlayer`, and `packages/engine/src/core/composeCompound.ts`,
`opensOutOfPlan`.

The plan is owned ground: the layout carries it as a yard, and no tree grows there, since a compound's
open ground is its parade square and its vehicle park, not woodland. See
`packages/engine/src/core/schema/layouts.ts`, `SiteLayoutSchema`, `yards`. Its occupants stand
anywhere on that open ground between its children; markers in the children's own buildings stay the
way to put occupants inside.

## Refused asks

A place ask that no attempt could stand refuses the whole site, because a place ask is the start, a
unique landmark or a guaranteed supply: a run without one breaks the supply rule or the start, and
quietly building it anyway would hide that. A compound that finds no free cell refuses the site for the
same reason. A crowded fill cell is different, as "Fill asks" says, and stays a warning.

The refusal carries the ask, the rectangle it owns, its reason and its last candidate, with the
buildings, tracks and record composed before it, so the review map draws how far the seed got
instead of showing only a message. A compound tries no candidate, since validation already stands its
plan in any cell, so its refusal carries none and the map only labels it. The game drops that partial
site and still refuses; the map alone draws it, over natural ground, since the site's terrain plan is
built with the finished site. See `packages/engine/src/core/composeLayout.ts`, `ComposedSiteRefusal`,
and `packages/deadvox/src/siteMapModel.ts`, `buildOrRefusal`.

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
night.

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
cleared, flattened ground.

Validation refuses a director without a horde count budget, an edge that names no anchor,
an arrival outside its slot, and a roster row that is unknown, cannot join a horde, repeated,
may exceed the budget, or that no wave could field once it unlocks. The compiler also refuses
any compiled release over the budget, guarding the bound the session relies on. See
`packages/engine/src/core/waveDirector.ts`, `wavesIssues`.

## Growth constraints

> 1. Asks are a union keyed by `kind`, so a new ask kind is one entry.
> 2. Reservations are one plain list of rectangles that every ask, nested generators
>    included, reads and adds to.
> 3. Route checks run on the composed layout, not on city-only route code.
> 4. The ADR names the layout schema as the target that grows; new world features go there,
>    not into the city.
> 5. Asks form a tree: an ask may own an area and child asks. Holdout's flat list is the
>    shallowest case; nesting need not be built yet, only not ruled out.
> 6. Template eligibility (settlement kinds) is passed down the tree, not ignored, so a
>    borough's kind narrows which templates fit in it.

Resolve landscape cover before dependent anchors, using the same density evaluator as
vegetation; units supply exclusions rather than their own tree pass. Spawn admission
must agree with the generated land. See `packages/engine/src/core/composeLayout.ts`,
`resolveAnchors`, and `packages/engine/src/core/baselineCover.ts`, `createBaselineCover`.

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

> **B** (extend the city scenario) loses woods, tracks and terrain, which are what make the
> shell choice a real trade-off, and keeps the forced hatch and map pool.

> **C** (asks on authored layouts) needs per-seed validation of every layout, the
> correctness burden Holdout explicitly does not want.
