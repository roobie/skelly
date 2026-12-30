---
read_if:
  - you're designing or implementing Holdout's world, encounters or progression
  - you're changing Holdout's power plant, wave attention or high-ground threats
  - you're checking what wave release means for travel through unloaded terrain
  - you're changing Holdout's wave pacing, its wave roster or where waves arrive
  - you're changing group-level light sensing, stalled approaches or source habituation
  - you're changing whether a found generator starts running, or which authored generator runs from arrival
  - you're changing who controls the siren's timing, how the siren or floodlight draws waves, or where the home compound mounts a light
  - you're authoring Holdout PoIs, balancing small discoveries against compounds or deciding what varies between runs
  - you're changing the shelter plot, its breach or its condition-look fixture
  - you're changing the start's parked 4x4, its fuel or its wear
  - you're changing where building materials or saws come from, or what the scenario guarantees
  - you're changing Holdout's home compound, or what shares the plant's grid
  - you're changing the destination classes, their counts, occupants or the destinations-look fixture
  - you're designing or changing a large site, such as the military complex or the research campus, or its look fixture
  - you're changing the research laboratory's chemical spills, floor loss or spill-look fixture
  - you're changing Holdout's relief, its water or the overlook-look fixture
  - you're changing Holdout's land cover, ground surfaces, soft borders between them, rock knobs, tree densities or mixes
  - you're changing Holdout's roads, their classes or the roads-look fixture
  - you're selecting Holdout phase questions or designing modular plant repair
  - you're changing the plant's housing slots, part-gated modules, housing ruin or part service, or their fixture starts
  - you're authoring part condition gates, seeded failures or plant service jobs
  - you're building or authoring plant instruments, such as the RUN lamp, module dial, load gauge, slot fault flags or fault labels
  - you're designing Holdout's powered equipment, new enemies or advanced-defence supplies
---

# Holdout

## Design contract

Holdout is an endurance scenario about building a home worth returning to and defending.
These rules own its intended experience.
The construction playtest belongs to `SLICE-5.md`, "Settled base-building playtest rules";
the composition architecture belongs to `docs/decisions/0010-composed-sites.md`, "Decision".
A paragraph tagged PROVISIONAL with an issue holds a ruling for work that issue owns and
that is not yet built; building it confirms or replaces the paragraph.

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
land's ordinary one. The land's two great prizes stand in its large sites, under "Large sites". Every
other site, small posts included, is drawn by weight under a cap, so no run is all of one trade.

The trades' small posts are a class of their own beside the homes, with the homes' crowd less
its farmers, who belong to the farms. No class brings workers: the busy and intense classes
ring military, medical and industrial prizes alike, and a site's trade shows in its own spawn
markers, so a class-wide worker crowd would put labourers around an armoury. See
`mods/skelly.deadvox.scenario.holdout/holdout-destinations.libsonnet`, `occupants`.

The laboratory trade's only sure sites are far, in the research campus, so a small post of its own
stands among the others: a survey office, rarer than they are, because a near-home laboratory
stop should read as a lucky find. Its stock is records and office electronics to strip, never
medicine, which belongs to the field station. Its maps are rolled like any other stock, because
Holdout invents no guarantees, so a run may find none; see
`packages/deadvox/docs/building-pathway.md`, "Worked example: work sites".

The countryside's own services, a police station, a medical post and a substation, join the
same classes rather than add to them, so the mix of worth holds. A destination is one pool
entry, so each stands as one plot that gathers its building, yard and fences; see
`mods/skelly.deadvox.rural-sites/rural-site-plots.jsonnet`. The station's plot leaves out the
officer's body its own start has, because its worn kit would be a certain find at every station.
Its armoury key stays on the roof: the key opens the way to stock the loot tables roll and
promises none of it.

A PoI can be a lone shack in the woods with a rusty knife or a large construction
site with abundant materials and enemies. Small discoveries matter alongside ambitious
raids; not every destination needs to be a building complex.

The fill asks more of its cells for small finds than for all its compound rows, the small
posts among them, but a seed need not place a small find in most cells: forcing a majority
of all cells would mean cutting worthwhile compounds, and the quiet stops between raids come
from the allocation anyway. See `test/holdoutFindAllocation.test.ts`. The rest row keeps
occupants few. A quiet stop may reward the visit with a find fitting its kind, and
promises none, so searching it is a real question. A wood lot need not have a saw left behind, but one found there should
almost always be for cutting wood. Holdout sets that mix separately from how often a saw
turns up, so other scenarios need not share its scarcity. See
`mods/skelly.deadvox.scenario.holdout/wood-lot.content.ts`, `loot`, and
`mods/skelly.deadvox.small-finds/finds.jsonnet`, `templates`.

A small find reads as its kind from how it is built and furnished, not from its loot alone,
because the player judges a stop before opening anything. The forest shack and the hunting
hut share one timber shell; the hut is a hide, with shooting slits a standing player can use
and its crate kept clear of them. The army tent is thin canvas on poles: furniture pieces
from `mods/skelly.deadvox.camp/army-tent.libsonnet`, fixed in place, that stand on the ground
and on each other. Canvas blocks span one cell, so a tent built of them holds only when
walled into narrow bays, which reads as bunkers rather than canvas. The support proof in
`test/buildingSupport.test.ts` still covers every block a find stamps.

Danger follows the same shape: each class stands its own occupants around its buildings,
so most sites are quiet and the few great prizes are intense. The contrast gives
exploration both relief and danger rather than making every supply run the same
encounter. A few small groups roam the open ground between
destinations, so a trip is never only a walk. Local encounters do not replace
waves: the player can choose which PoIs to approach, but waves arrive regardless.

Keep landmark kinds familiar across runs while varying their placement, contents and
approaches, and which of the lesser large sites a run has. Familiar functions reward learning; changed routes and circumstances keep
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
under "Relief"; how the site finds land that takes them all is
`docs/decisions/0010-composed-sites.md`, "Compound asks".

The land has one armoury and one closed laboratory in every run: they are its two great prizes, and a
run without either would have no far goal. Each stands in a large site, the armoury in the military
complex and the laboratory in the research campus, behind a barrier of its own, rather than alone in a
cell, so the prize sits behind the site's occupants. A large site is asked for once, so a run has
exactly one of each, and nothing else Holdout places holds either: no pool its asks draw from, and no
slot of a building it places, however deeply nested. The guarantee covers only what Holdout can place,
because a prize is an ordinary briefed building: another scenario may draw armouries from a pool of
its own, and briefed buildings nest by design, as a rural plot holds its house; see
`docs/building-pathway.md`, "Worked example: rural plot". Both large sites lean to the far cells, as the
prizes in them do, and the military complex, asked first, takes its cell first; see
`mods/skelly.deadvox.scenario.holdout/holdout-site.libsonnet`, `scenario`.

Only the large sites that hold a great prize are owed to a run. The industrial estate and the farmstead are each drawn
per run, apart from each other, so a run may lack either or both: with no prize to reach, a run without one is only a
different land to learn. A run may also have no construction site, large or small, so a large construction yard is
never a permanent destination. What an absent site leaves behind is
`docs/decisions/0010-composed-sites.md`, "Occasional compounds"; each site's chance is content, see
`mods/skelly.deadvox.scenario.holdout/holdout-industrial-estate.libsonnet`, `ask`, and
`mods/skelly.deadvox.scenario.holdout/holdout-farmstead.libsonnet`, `ask`. Neither holds promised stock:
"Supplies and progression" applies to them as to any destination.

Every large site's plan starts from references, real places and games alike, taken as patterns and
never as a copy of one base or one level: references make a site plausible, and its play comes from
choosing which patterns to keep. Each plan gives a sight line to its prize, cover on the way, and more
than one way in. Its fences, walls and gates come from one kit, so every site closes the same way; see
`mods/skelly.deadvox.scenario.holdout/holdout-perimeter.libsonnet`, `ring`. The large construction
yard follows #2350. `test/holdoutCompounds.test.ts` proves of every large site that it takes one whole cell,
that its perimeter and every inner barrier are shut but for their openings, and that every building's
entrance is reachable through each gate alone; and of the run that each great prize stands exactly
once, in its large site, and ranks a tier above any other building there, so the prize stays the
find worth the crossing. The once-only check walks what Holdout can place from its asks' pools and
named buildings down through every slot; see `test/holdoutCompounds.test.ts`, `unnamedPlacements`. The
test walks each plan alone, in one cell of a small empty land so that its gates open onto land as in
play; the whole-cell check needs the whole land composed, so it runs only under the sweep gate
(`AGENTS.md`, "Tests").

The military complex is the army's camp behind a chain-link fence. Its plan follows how garrison
compounds are laid out: a living half by the main gate, with a guardhouse beside the road in,
barracks round an open square and the command post at its head; a working half at the back, with the motor pool's shed, its vehicle
park and fuel point, and the depot; the arms behind a fence of their own in the corner farthest from
the barracks; and a vehicle gate of its own into the motor pool. Its way in, parade square and aprons
are tarmac in the paved road's own surface, because a garrison is built for vehicles and the camp
reads as that road carried inside the fence. The sight line from the main gate
crosses open ground to the armoury's inner fence, so the prize is seen before it is reached. The parked
vehicles give cover on the way in from the motor-pool gate. The command post is a blockhouse over a
bunker of two levels: the operations room, with lamps on a generator of its own that is found off,
and the strongroom below it.
Its tiers rise going down, by the rule in `docs/building-pathway.md`, "Loot tiers by storey", so the
strongroom is the complex's second find; the first is the armoury's magazine, the cellar under its
ready store. The magazine ranks a tier above every other building of the complex, but the deepest tier stays empty
until #1128 accepts its first item, so until then it rolls the same stock as the store over it. See
`mods/skelly.deadvox.scenario.holdout/holdout-military-complex.libsonnet`. To review it by eye, use
`mods/skelly.deadvox.scenario.holdout.military-complex-look/README.md`, "Holdout military complex look".

Two guard towers stand on the complex's perimeter, one in the corner over the main gate and one by the arms fence,
because a garrison watches its gate and its arms, and they give a besieged player a place to fight from. Only the
player climbs a ladder, and the cab stands above a leaper's jump, its floor and sill walls blocking acid's line from
the ground round it. It is no refuge to wait in: a horde that notices the player up there goes for its steel legs,
and the tower falls with the last of them (`DESIGN.md`, "Hordes at a tower's legs"). Its legs and cab posts fall
as loose scrap, because rubble bears weight and would hold the cab up where it stood. A crowd is needed to hurt a
leg, so the player holds the tower by thinning it, firing down through the open hatch, the floor's one opening.
The hatch is worked by hand: the player can shut it behind them. The cab's casement windows stay: closed they stop shots, open they let the player
shoot out, or crouch through and drop, a way out that costs the fall. Its floodlight starts dark, so lighting a corner of the camp is work the player chooses, by cabling
it. The towers stand in from the fence, leaving the strip inside the perimeter clear to walk. See
`mods/skelly.deadvox.scenario.holdout/guard-tower.content.ts`; to judge them against enemies, use
`mods/skelly.deadvox.scenario.holdout.tower-encounter/README.md`, "Holdout tower encounter".

The research campus is an institute's grounds behind a chain-link fence, quieter and stranger than the
complex: few occupants, mostly its own staff, and what the laboratories let out. Its plan follows
research stations and containment laboratories: zones of rising hazard from the gate inwards, with the
lodge and staff houses by the gate, the open laboratories round a green and the closed laboratory at
the back; a service gate of its own into a utility yard with the generator, workshop and stores; and
specimen pens set apart in a far corner. The closed laboratory stands behind a concrete wall, the
second barrier, that hides it from the grounds but for its gate, which stands on the axis from the main
gate, so the laboratory's steel door is seen down the length of the campus before it is reached. A
service door in the wall from the utility yard is the other way to the prize: the separate route for
supplies and waste that containment laboratories keep apart from the staff's. Each building carries
its own work site's loot; the pens hold no loot, only what was kept in them. The holding pen at the end
of their lane cages an amalgam on purpose, too big for its gateway: a horror seen through the mesh rather
than a fight, so the campus stays stranger than the complex and quieter. A thrust passes chain-link, so
a stand-off rail round the cage keeps every place a player stands beyond the amalgam's reach, and the
fight starts only when a player shoots over it. See
`mods/skelly.deadvox.scenario.holdout/holdout-research-campus.libsonnet`. To review it by eye, use
`mods/skelly.deadvox.scenario.holdout.research-campus-look/README.md`, "Holdout research campus look",
and for the holding pen's stand-off by play,
`mods/skelly.deadvox.scenario.holdout.holding-pen-look/README.md`, "Holdout holding pen look".

### Laboratory spills

A damaged reagent bench can leave corrosive liquid on the closed laboratory's floor. The hazard is
contamination already on the floor, not a continuing leak: removing or repairing the bench cannot
clear it. Losing any part of the affected floor removes the pool. Rebuilding the floor or filling the
hole with rubble cannot restore the chemical.

The player must judge the crossing on arrival rather than memorise a safe line. Each eligible bench
rolls independently. Neither a spill nor a dry route is guaranteed. Protective footwear works as it
does for other acid on the ground. See `mods/skelly.deadvox.work-sites/laboratory.ts`, `reagentBench`;
for the comparison by play, see `mods/skelly.deadvox.scenario.holdout.spill-look/README.md`, "Holdout laboratory spill look".

The pool reads as a thick, ominous ooze with an uneven outline, but the outline sits inside the area
that hurts. A faint stain out to the hazard radius therefore marks where it is safe to step. The
renderer draws only lightness and coverage, so the spill's content colours alone set its hue and a mod
can recolour it. See `packages/presentation/src/render/spillDecal.ts`, `createSpillTextures`.

## Roads

The land has a road network, because roads are how a run's destinations read as places people went: one paved road
crosses the land and leaves it by two sides, a dirt road joins the home and each large site to it, and tracks run out to
some of the small destinations. A large site's dirt road docks at a gate, since its gates are its ways in. The roads
follow the land rather than cutting through it: each class keeps to a grade, the paved road's the gentlest, so a road
climbs along a slope rather than up it, and on a slope the ground across the road is levelled into a shelf. Where two
roads' shoulders meet, the ground between their shelves blends from one to the other, so it stays a walk. Roads are
laid after the large sites and before the fill, so the destinations stand clear of them and the buildings near a road
face it, and the tracks after the fill, so they reach buildings already standing; no road crosses a large site's plan,
a building or water.

A small destination no track reaches is left off the network rather than refusing the seed, since it still stands and
can be walked to. The home and each large site must be joined on every seed; the map's seed sweep counts a seed that
leaves one off as disconnected. The classes, their grades and the share of destinations the tracks reach are content;
see `packages/deadvox/mods/skelly.deadvox.scenario.holdout/holdout-roads.libsonnet`. How a composed site routes them is
`packages/deadvox/docs/decisions/0010-composed-sites.md`, "Road networks". The slow sweep `test/holdoutRoads.test.ts`
checks across seeds that the network is joined and clear. To review the roads by eye and by driving, use
`mods/skelly.deadvox.scenario.holdout.roads-look/README.md`, "Holdout roads look".

## Site placement and the start

The home is the hub of the site and takes a fixed spot in the middle of the map, for two reasons: the
plant's stores and the valuable destination classes are placed by distance from it, so its spot decides whether they
fit; and the start must sit mid-sheet so its kit map covers the land around it. The home's corner stands at the
centre of the bounds. A cell grid aligned to the bounds puts that centre on four cell corners, and a placement's
position is its building's corner, so the home lies within one of the four middle cells rather than across them. Map
size and cell size are content. See `packages/engine/src/core/schema/scenarios.ts`,
`PlaceAskSchema`, for a fixed spot, and `packages/deadvox/test/composedHoldout.test.ts` for the properties that the
home stands at the centre and the start lies on its kit sheet.

The start offers a worn 4x4 parked beside the shelter on a few litres of fuel. It is a resource made to fail rather
than the run's transport: the engine burns what is in the tank, and nothing promises more. Its worn parts give out once
condition and collisions act on driving (#2301); until then they drive as new ones would. See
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

## Land cover

Land cover follows the relief, so each seed's land has its own woods and fields and reads at a glance: forest,
dense and mostly conifer, on high, steep ground; mixed broadleaf woodland on the lower slopes; scrub and heath on high,
gentle ground below the crests, the hill shoulders and upland flats; pasture and fallow fields on the flat low land;
wetland by the water; and rock on the crests and the steepest slopes. Scrub and heath take high, gentle ground because
thin, exposed upland soil is the poor ground they grow on, not the foot of a slope or a seeded patch of poor soil.
Each named pair is two classes on one rule, split per seed by a field of its own, so the land reads as a patchwork
rather than one blend. Cover does not steer where sites go, so placement never trades a destination for a wood.

Heather, mud and exposed rock follow the same patches as the trees so a thinly wooded slope reads even between
trunks. They replace grass, leaving beaches and shores legible, routes unbroken and building plots clear through
their level apron. Wet ground changes the look and sound underfoot, not movement. Reeds wait for #2349.

Most land holds none of those classes, so generating a column of ground classes it by tile where it can, and keeps
generation near the cost of grass alone with the same output. See `packages/engine/src/core/baselineCover.ts`, `classAmong`.

Exposed rock is a mosaic, not a sheet: a class may carry a `mix`, layers of noise-thresholded surfaces whose thresholds
slide with a depth into the class, so patches crowd its edge and the rock itself gives way to open ground there. The
first layer to hold wins; the mix's `fallback` is what shows where none does, so a mix is complete by itself. The depth
is an approximate share of cover, not a distance: probes at the mix's reach, interpolated over a lattice; see
`packages/engine/src/core/coverMix.ts`, `createCoverMix`.

A mix changes how ground looks, never how it walks. Each mix block must be solid and shaped as the class surface, and
ease rises as it does; ground whose slopes come only from its own block cannot be stood in for by another block, since
that would change where its rises ease. Content validation enforces both, so the ramps over a mix are the class
surface's; see `packages/engine/src/core/content.ts`, `mixWalkingProblem`, and `packages/engine/src/core/rampSurface.ts`,
`rampField`. What outranks cover (plots, tracks, sand, steps) still does. The rock, loose stone and heather colour
themselves in the chunk shader from their block's `patternColors` and `patternValues`, decoded to the colour space the
chunk is drawn in; one set serves every block of a pattern, so blocks of one pattern must carry the same set; see
`packages/engine/src/core/schema/blocks.ts`, `PATTERN_SETTINGS`.

Where two natural surfaces meet at one level the shader frays the border. Blocks that opt in with `softEdge` draw
their neighbour's surface within a fringe of a fraction of a metre. Every face resolves the classes around it by one
rule from the fragment's world position and draws each class as its nearest cell would, so a junction of three classes
draws the same on each face that meets it, within a chunk and across a chunk seam, plain ground included; see `packages/presentation/src/render/softEdge.ts`, `softEdgeColour`. The mesher
hands each border face the classes around it and leaves every other face to merge as it did; see
`packages/engine/src/core/softEdge.ts`. A cell counts as a neighbour only where its own ground is not eased by a ramp,
which depends on columns beyond the neighbour, so a chunk's mesh is rebuilt for an edit that far beyond its faces; see
`packages/engine/src/core/world.ts`, `INVALIDATION_REACH`. A border across a step, along a slope eased by ramps, or
against a surface that did not opt in stays hard, because a fray there would draw a surface over a wall or a ramp.

Knobs are the rock's small outcrops, split by clefts. They stand through the tree scatter and thin with the mix's
depth, and a knob is kept only where its final, jittered footprint lies wholly on ground cover leaves alone: no track,
step, shore sand or tree, and no column left hanging over a drop. They are off unless a layout or the Holdout scenario
sets `knobs`, so a look can compare both. The shapes, density and scatter are content: see
`mods/skelly.deadvox.site-generation/site-generation.jsonnet`, `vegetation.knobs` and the `rock` profile.

The ground round the home and the edge arrivals is always open land, so the player sees waves coming. No code places
it: that calm ground lies flat at the site's ground, which the last rule takes as fields, and
`test/holdoutCover.test.ts` sweeps it as a property with the rest of the rules. The rules are in
`mods/skelly.deadvox.scenario.holdout/holdout-site.libsonnet`, `scenario`, and each class's surface and vegetation in
`mods/skelly.deadvox.site-generation/site-generation.jsonnet`, `vegetation`; the mechanism is
`DESIGN.md`, "A world that feels real". The overlook look shows the cover from the ground and the review map shows the
whole land's woodland tone; see `packages/deadvox/docs/review-map.md`.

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

Placement, supply and wave pacing remain scenario concerns in
`mods/skelly.deadvox.scenario.holdout/holdout-site.libsonnet`, `scenario`. The spawn uses
the plot's entrance rather than preserving the old house's entrance. Visual review
uses `mods/skelly.deadvox.scenario.holdout.condition-look/README.md`, "Shelter condition look",
so judging the breach and condition does not require a supply trip or surviving a wave.

## Home compound

The plant is the home: the shelter plot and the plant's hall stand together as one home compound, which the start ask
places as one building. A home apart from its most valuable installation would split what the player defends between
two places a trip apart, and the waves the plant draws would come to a spot the player does not live in. One building
is also one grid, so the plant powers the home's equipment with no cable, and nothing beyond the compound draws on it
until the player carries power out. A powered piece set down elsewhere in the compound stays on its grid, and reaching
beyond it takes a cable; see `docs/electricity.md`, "Wiring", and `docs/electricity.md`, "Cable".

The compound is its own assembly of the shared breached plot and the plant's hall, not a Holdout fork of the plot, so
the plot stays the shared building the condition look compares with its intact twin. The hall stands beside the
plot with its door by the yard path. The hall is its own assembly too, so a look can place the plant without the
home. See `mods/skelly.deadvox.scenario.holdout/holdout-home.libsonnet` and
`mods/skelly.deadvox.scenario.holdout/holdout-plant.libsonnet`, `plant`.

A floodlight stands in the open by the hall's door, on the plant's grid, so the restored plant lights the ground the
player defends. It also draws waves, so lighting the yard trades seeing for being seen; see
`holdout.md`, "Waves and attention". It is mounted fixed, so the yard always has its light. The player can build
more; one set down in the open stands outside every building and takes a cable to light, as any piece does; see
`docs/electricity.md`, "Cable", and `packages/mods/skelly.electric-power/electric-power-items.jsonnet`,
`build_floodlight`. Beside it, a concrete apron holds a worn hand saw and hammer, so every run can reach basic
carpentry tools and break down household furniture into usable planks for a first workbench without promising bulk
materials or spares. See
`mods/skelly.deadvox.scenario.holdout/holdout-home.libsonnet`, `floodlight` and `yard_tools`, and
`mods/skelly.deadvox.scenario.holdout/holdout-plant.libsonnet`, `floodlightPad` and `yardToolsPad`.

## Supplies and progression

A rich site supplies most essentials in its speciality, not everything the player could
want. Construction sites offer building materials such as brick and planks; advanced
defences require military or laboratory access. Separating bulk essentials from advanced
specialities keeps excursions worthwhile as the home improves. Automated defences are
part of that ambition, not a reason to turn every supply site into a universal stockroom.

Supplies come from loot tables, and no place holds a promised stockpile, so that runs differ and searching matters. Beyond
the worn hand saw and hammer on the home compound's yard apron, a guaranteed pile would make every run's first days the
same. Construction sites are drawn like any other destination, so
a run may have no building materials near home or no construction site at all, and the rest comes from salvage and
loot; a run short of planks is variation to play around. The plant's stores are stocked the same way: they make spares
and their materials likely without promising them. A run may therefore offer no spare and not the materials to craft
one, and then no way to restore the plant. That is accepted; widening how spares are crafted belongs to #2631. See
`mods/skelly.deadvox.scenario.holdout/holdout-plant.libsonnet`, `stocked`.

**PROVISIONAL (#2282).** Advanced-defence supplies come only from high-tier sites, so the
far and dangerous trips are the route to the home's strongest defences.

The unique thermal electric power plant is the home anchor. It starts broken but is repairable,
making restoration part of progression. Its fixed resource gives the player an unusually
valuable reason to build around it rather than relocate. Repaired, it provides inexhaustible
energy for increasingly ambitious electrical equipment, with automated laser turrets an
end-game example. Inexhaustible energy does not settle output capacity or equipment
requirements; content must define those without equating energy with unlimited instantaneous
output. The value of the installation, not an arbitrary home designation, makes defending it
worthwhile.

**PROVISIONAL (#2279).** Six powered consumers serve the home, in this order: floodlights,
a siren decoy, an electric fence, powered workshop machines, a fridge and turrets. Each but
the turret is one the player can obtain in play and run from the plant, so restoring the plant
changes how the player defends and lives. The compound has a floodlight, the player can build a
siren, an electric fence and a fridge, and a fridge in the compound runs on its grid and keeps food longer there; see
`holdout.md`, "Home compound", `electricity.md`, "Electric fence", and `electricity.md`, "Cold stores".
No run yields a turret until the laser emitter has a loot row (#2320); see `electricity.md`,
"Laser turret".

Ready-made fence pieces stand only at large sites a run may lack, farms among them, and never
where every run has a site, so a fence found whole is luck and building one is the sure way. They
stand unpowered, a defence to salvage rather than one already working: panels and the energiser can be
carried home, and a gate is used where it stands or taken apart. They are clear of each site's ways in and
vehicle routes. See `mods/skelly.deadvox.scenario.holdout/farmstead.content.ts`,
`farm_fence_pen`, and `mods/skelly.deadvox.scenario.holdout/industrial-estate.content.ts`,
`estate_fence_stock`.

Workshop machines give restored power something to build with. The plant ends power shortage on purpose: a player who
has restored it can turn to crafting and defences instead of rationing watts. Where supply is limited, as with fuel
generators, solar panels and batteries, the player chooses what runs, and a machine gives way to every defence; see
`docs/electricity.md`, "Workshop machines".

Restoration means finding or crafting a spare part and fitting it, rather than repairing
an independent plant health value. The plant reports only its housings and slotted parts.
A housing is itself a block-scale part with its own condition; see
`packages/engine/src/core/blockEntities.ts`, `BlockEntities.conditionOf`. It is not a
second condition for the assembly. Use placed housings with item slots, not vehicle-style
fittings: those would promise a movable plant despite its fixed thermal resource.
The cross-kind rule and phased adoption belong to
`docs/decisions/0011-lazy-part-state.md`, "Scope". Its lazy-state constraint keeps
inspection from making every component permanent save data.

Housing slots belong to the block entity, not to a pocket, so a plant's parts have one owner
and a pocket rule can never refuse a housing its own service; see
`packages/engine/src/core/blockEntities.ts`, `BlockEntities.housingView`, `takeHousingPart` and
`fitHousingPart`. The blueprint, slot compatibility and initial parts are validated content on
the kind; see `packages/engine/src/core/schema/furniture.ts`, `PartBlueprintSchema`. A
housing's parts are lazy as `docs/decisions/0011-lazy-part-state.md`, "Decision", requires, and
a slot a simulation event changed stays stored even once it matches its baseline again, because
the event happened; see `packages/engine/src/core/blockEntities.ts`, `overrideHousing`. Parts
move between a slot and an owner only through `packages/engine/src/core/inventory.ts`,
`Inventory.housingTransfer`, which admits the destination before either owner changes: a
refused fit changes neither owner and allocates nothing, and an accepted transfer leaves
exactly one owner.

Each output module is a separate source with content-authored required slots and
capacity, and every module of the plant supplies the home compound's one grid. A
single-module plant uses the same mechanism; later progression adds modules through
content rather than a second repair system. A module's output is content capacity, not
fictitious generator fuel, and it joins the ordinary network rather than a plant solver; see
`packages/engine/src/core/powerContent.ts`, `PowerDeviceSchema`, and
`packages/engine/src/core/sitePower.ts`, `SitePower`, which wires each placement's grid
(`holdout.md`, "Home compound"). Do not average part conditions into output: a pristine
casing must not compensate for a ruined controller. Modules convert energy from the shared
heat source. No code caps their combined output and no rule claims it unlimited; any such
ceiling belongs in content. No mechanism may assume temperature stays outside the plant's
simulation: the heat source stays a quantity the simulation can model, not a constant built
into code.

Each requirement has a content-authored minimum condition; omitting it means the part
stops working only at ruin. Ruin is the lowest threshold of the same predicate, not a
second gate mode, so content can choose simple survival behaviour without a hard-coded
substitute for authored gates. The gate is one pure predicate over the housing's parts, and
its failures tell an absent, an incompatible and a too-worn part apart; see
`packages/engine/src/core/housing.ts`, `requirementFailures`. It reads stored or computed
condition through `packages/engine/src/math.ts` and writes nothing, preserving lazy part
state. A part's condition does not drop while its module runs: there is no wear by use. So
neither inspecting nor running the plant can alter it.

Whether a module's parts let it produce is derived; see
`packages/engine/src/core/sitePower.ts`, `SitePower.available`. Why it is derived and never
saved, and why every parts, service, move or ruin change settles power at its
timestamp first, belongs to `docs/electricity.md`, "Wiring".

Plant service takes the parts path in `DESIGN.md`, "World repair selection": one job
removes or fits one part and lives in the piece's work slot, so the shared review, explicit
Start, pause and ring-based continue serve the plant as they serve any piece. Reusing the
piece's work owner avoids two paths for fitting a part, so there is no plant repair command
or item exchange; see `packages/engine/src/core/craftCommands.ts`,
`CraftCommands.partServiceOptions`. Time and tool/skill requirements are authored per part.
Instant service is that same job with zero time and no tool or skill, still with review and
Start; there is no separate instant mode, and it is done at Start, so it never shows a running
job its review called instant. Service time is Holdout's core tension: work exposes the
player during a lull before the next wave, while per-part times keep trivial swaps from
inheriting heavy maintenance costs. While a service job is under way, its module does not
run: service is a maintenance window. The playable surface is the piece's Work on review;
see `packages/presentation/src/ui/inventoryScreen.ts`, `InventoryScreen.openWorldWork`.

A fit takes the spare the player picks in the review, which lists every fitting spare in
reach; see `docs/crafting-layout.md`, "Slots are the parts review's subject". An
automatically chosen spare would hide which part went in, so a part just removed to the feet
could stay there while another went in, and look duplicated.

The spare a fit takes may be held in hand at Start, which takes it from the hand; any
other held item still refuses the job for full hands. A player naturally picks up the
spare and then works on the piece, so refusing because the hand holds the very part to
be fitted is a false refusal. See `packages/engine/src/core/inventory.ts`,
`Inventory.handsFreeBut`.

A slot's name belongs to the slot, as `docs/crafting-layout.md`,
"Slots are the parts review's subject", says, while position and socket art belong to
optional slot anchors on the housing.
Anchors are all or nothing: a set that misses, repeats or invents a slot is a content error,
not a quiet list-only fallback. Socket art reuses furniture shape boxes, so art keyed to the
part kind and uniform art are both content choices with no code. Socket art is optional: an
anchored slot without it gets a default marking of its pick region, because an empty vehicle
site has no part and no authored art, so the default must work with no content and keyed art
is optional content on top. See `packages/engine/src/core/housing.ts`, `housingContentIssues`,
and `packages/presentation/src/render/slotSockets.ts`, `siteMarks`. To review slots by eye,
use `packages/deadvox/mods/skelly.deadvox.scenario.test-house.housing-slots-look/README.md`,
"Housing-slot look".

Author the required initial failure, with the seed choosing among authored critical
failures, and a crafting recipe for each such part's spare. A non-critical part's seeded condition
range never falls below its requirement's minimum, and content validation refuses one that
could, so the authored critical failures stay the only ones a world starts with; see
`packages/engine/src/core/housing.ts`, `housingContentIssues`. Parts should be abundant
across supply destinations, with recipes broad enough that ordinary loot-table items
probably permit repair. Nothing promises it: no engine code places a spare, and no
full-map viability solver proves a route. The plant's failures, spares and recipes are content in
`packages/mods/skelly.electric-power/thermal-plant.jsonnet`.

The Holdout start grants the skill the plant's part service asks for; see
`mods/skelly.deadvox.scenario.holdout/holdout-site.libsonnet`, `start`. Without it the
player could neither service the governor nor learn its spare's recipe, so a governor
failure would leave the plant unrepairable from the start.

Destroyed housings release surviving internals into ordinary world item piles, through the
same whole-plan drop admission as any ruined piece (`DESIGN.md`, "Ruined furniture"): if the
parts have no room, the piece remains standing at full damage and no contents disappear.
Fitted parts keep their identity and condition, and untouched baseline parts materialise
only once the destruction is admitted, so a refused ruin allocates nothing. A housing kept
standing this way is failed, not a live source. This follows `DESIGN.md`, "Vehicles", where
surviving detached parts remain world items. Do not introduce a wreck owner beside piles or
ruin pristine internals merely because the housing failed: both would replace a shared,
understandable consequence with a second rule. See
`packages/engine/src/core/furnitureMove.ts`, `planRuin`, `commitRuin` and `ruinFurniture`.

## Plant instruments

The rules every power instrument shares are in `packages/deadvox/docs/electricity.md`, "Instruments".
Each housing needs its own reading because a fault in one module is not a fault in every
source on the pooled grid. The period industrial look makes the housing read as maintainable
machinery; its enamel, brass, ivory and incandescent treatment belongs in
`packages/mods/skelly.electric-power/plant-instruments.libsonnet`, `panel` and `run`.

RUN and the dial's stopped position deliberately repeat one production truth: the emitting
lens works in darkness and at distance, while the incident-lit dial serves close inspection.
See `packages/engine/src/core/power.ts`, `production`, and
`packages/engine/src/core/sitePower.ts`, `SitePower.instruments`.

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
`packages/engine/src/core/schema/powerInstruments.ts`, `PlantInstrumentsSchema`, and
`packages/engine/src/core/powerInstruments.ts`, `powerInstrumentIssues`.

Mechanical flags remain meaningful on a dead bus. A powered fault lamp would go dark exactly
when diagnosis matters; a self-powered fault lens would introduce another emission rule.
Flags therefore need incident light and report slot failures by reading the gate, not shell
damage. A retained ruined housing may contain healthy parts. On an anchored housing each
slot's flag stands on its anchor's mount. See `packages/engine/src/core/housing.ts`,
`requirementFailures`, and `packages/engine/src/core/sitePower.ts`, `SitePower.lights`.

A housing's lever pose shows the switch intent the player set, which RUN alone cannot show when
the source stops for parts; how the switch is picked is in `packages/deadvox/docs/electricity.md`,
"Instruments".

Fault wording names the operational consequence rather than an invented damage threshold.
Unsuitability must not imply that a successfully fitted part could not fit its slot. Detail
exposes an authored minimum through hover or keyboard focus; omission must not turn the
comparison fallback into a claimed content value. Text belongs in
`packages/mods/skelly.ui/ui-screen-text.libsonnet`, `housingFault`, and its projection in
`packages/presentation/src/ui/housingFaults.ts`, `housingFaults`, under `INTERFACE.md`, "Text".
Service review must not repeat condition words already seen on the selected card; its
accessible blip follows `INTERFACE.md`, "Condition".

The module panel's load gauge reads its grid, not the module, so it stands on its own plate
beside the condition dial rather than replacing it; its reasons are in `docs/electricity.md`,
"Wiring". Visual acceptance uses the isolated starts in

`mods/skelly.deadvox.scenario.test-house.plant-instruments-look/README.md`, "Plant-instrument look", so BR judges mounting and readability without completing the restoration loop.

## Waves and attention

Holdout's seeded wave director schedules releases, not encounters with the player.
A small probe most days and a big wave every few days each spend a share of a threat
that grows with the run; see
`docs/decisions/0010-composed-sites.md`, "Wave director", and
`mods/skelly.deadvox.scenario.holdout/holdout-waves.libsonnet`, `normal`.

- **Night first, then any time.** For the first five days each wave is released on the
  night of its own day. After that waves are released when due, at any hour of day or
  night. The night restriction leaves daylight free of new releases for scavenging
  and building, not safe from earlier waves or local enemies. Lifting it can put home
  under pressure even during excursions.
- **Probes from the first night, big waves later.** The first probe is released on the
  first night and the first big wave no earlier than three days into the run. This puts
  pressure on the player from the start but leaves time to prepare for a big wave.
- **Mixed waves move per kind.** Each kind forms its own group so it can keep its own
  pace under the usual horde rules. The intent is for faster groups to form a
  vanguard, but arrival order is not guaranteed.
- **Loot-bearing shamblers join waves.** The military, medic, worker and farmer shamblers
  come with their pockets, priced like shamblers because they fight like them; military
  ones unlock later. Their pockets reward fighting a wave, but must not make defending
  home an easier replacement for specialist-site raids.
- **Release anchors are drawn uniformly.** Each wave draws independently from one anchor
  per side of the land and one at each end of the paved road, so a side or road end may
  repeat. The road ends let waves enter where travellers would, but mark a starting
  point, not a route to follow. The uniform draw keeps the choice simple pending a
  procedural pattern of sides (#2340).

All groups in a wave share a release point and an initial target: where the player stood
at release. The intent is for them to travel in from the edge. Release does not wait for
terrain to load, but a group cannot move while all its members are unloaded (#2618).
See `DESIGN.md`, "Scenario events". For release and movement eligibility, see
`packages/engine/src/core/actorSystem.ts`, `ActorSystem.releaseHordes` and `ActorSystem.tierAt`.

The plant gives the player a reason to defend home and can draw groups there. Waves
are released regardless of which PoI fights the player chooses or whether the plant
is running. Silencing a source stops fresh attention from that source, not a scheduled
release, and does not erase a group's last-known target. This lets quiet operation
matter without making an existing threat disappear. The plant's emissions must make
that danger understandable in the world. Far noise is required alongside near noise:
imprecise perception over long ranges lets distant activity draw attention without
revealing an exact target.

Hordes hear a list of world sources, the player's own sound among them, through the one
set of perception tiers. A plant that sounds all the time has no place in a model where
hordes hear only the player's latest one-off noise, and a second hearing path would let
the two disagree. See `packages/engine/src/core/agentPerception.ts`, `soundTier` and
`farBearingTarget`.

Each producing module makes its own authored loudness, a synthesized hum, whatever its
output, so the plant's noise follows the modules the player runs: more modules, more
sources, and a module that stops producing falls silent at once. A running module's
output never varies, so deriving loudness from it would compute one constant from
another; authoring it on the module is the honest model with one value. A running fuel
generator hums the same way, so power away from the plant costs noise too; see
`docs/electricity.md`, "Wiring", and
`packages/engine/src/core/sitePower.ts`, `SitePower.sounds`.

The siren sounds continuously where it stands while switched on and supplied. The player switches it from home
with a remote, through a switch box on its cable, to choose when to draw a group away. It does not cycle by itself,
so the timing stays the player's choice. It uses ordinary hearing, not a command to abandon a chase or forget a
destination. See `docs/electricity.md`, "Cable".

A wailing siren is something a mob would plausibly want to smash, so a group that reaches one attacks it: each member
that gets to it strikes it with its ordinary bash strike, and the rest crowd round. A decoy left on is therefore used
up, and switching it is how the player spends it. The group stops when the wail does, and gives up by the stall and
resisted-blow rules when it cannot get to the siren or its blows do no harm. Which sources provoke this is content,
not the siren's name; a hum is only something to get used to. The siren is tough enough that a group needs a while to
wreck it, which leaves the player time to act, and it is tuned by the piece's own breach so zombies stay as they are.
Members far from the player strike with the same blow and waits, because the player usually switches a siren on from
home. A lamp does not draw a member away from what its group attacks: at night any lamp nearby would end the attack.
See `packages/engine/src/core/agentHorde.ts`, `AgentHorde.attackedBy`;
`packages/engine/src/core/agent.ts`, `AgentController.strikeAttacked`; and
`packages/mods/skelly.electric-power/siren.content.ts`, `build_siren`.

The siren's voice is a slow rise and fall that keeps its level for some metres before it fades: heard from home it
must be recognisably a siren over the groans and a running generator, and no other sound sweeps like it. More gain
alone would hurt beside it. What hordes hear is still the device's hum radius. See
`packages/mods/skelly.electric-power/siren.content.ts`, `build_siren`, and
`packages/engine/src/core/schema/models.ts`, `SoundSchema`.

A found generator starts off. Restoring power costs noise, so the noise is always the player's choice: a generator
running from arrival would draw attention and burn fuel before the player chose either. A fixture that needs one
running switches it on itself. The gauntlet lab is the authored exception: its generator runs from arrival on a small
fuel reserve, because its temporary lights are the scenario's design; see `DESIGN.md`, "Gauntlet", and
`mods/skelly.deadvox.scenario.gauntlet.city/gauntlet-lab.libsonnet`, `gauntlet_lab_generator`.
The Holdout plant's turbo-generator is found with its switch on and still fits the rule: the plant starts broken, so
it produces nothing and makes no noise until the player repairs it, and that repair is the player's choice; see
`holdout.md`, "Supplies and progression", and `packages/mods/skelly.electric-power/thermal-plant.jsonnet`, `turbo_generator`.

Sound and light both give a wave a target. Every light the player is not carrying
draws a group: a powered fixture, a dropped flare or glowstick. What feeds
a light is not an attraction rule, because the group sees only that something is lit.
A carried light already exposes the player to a member's sight, so it does not also draw
the group. A light draws only when a member sees it, by the same light sense individual
actors use, so walls and covered windows stop it and sunlight masks it; the group's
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

A group follows a source until it reaches it or gains no ground for the stall time, even if
it stalls beyond its arrival radius. Noticing a source inside the radius still draws the
group in. A long walk is not a stall, and time with every member unloaded does not count
because none can move. Reaching an attacked source ends nothing, so only giving up does. A
member breaking through an obstacle keeps the group committed: the pause between blows is no
sign the way is shut. Blows that do no harm count as progress only for a limited time,
renewed by a harmful blow or real ground gained. A bash draws groups like any one-off noise
the player makes. See `packages/engine/src/core/agentHorde.ts`,
`AgentHorde.arrivedAtSource`; and `packages/engine/src/game/session.ts`,
`playNoisyWorldSound`.

Whether it arrives or gives up, a group gets used to a hum it heard near or a light
it saw. A constant hum or a lamp left on no longer holds the group in place. It strays
around its last attention by day and roams by night. The group never gets used to the
player's one-off noise or a far waypoint: far hearing never located the source, so the
wave walks on by hearing again. A group is used only to the run it met: a source that
stops and starts again is new, however short the pause, since a siren starting up is an
event and a wait before it counts again would read as the mob not caring. So the source
keeps count of its starts instead of the group listening for silence, which a short pause
could slip past between two looks. Lamps follow the same rule, so nothing needs a
setting. A light is known by where it stands, so a flare thrown somewhere new is a new
source. See `packages/engine/src/core/power.ts`, `PowerNetwork.starts`; and
`packages/engine/src/core/agentHorde.ts`, `AgentHorde.updateHordes` and `lightKey`.

A group has no home: its home is where its last attention was, and by night it roams. A
member's sighting is attention too: it ends any source the group followed, without getting
used to it, and once sight is lost the group strays where it last saw its prey, not back
at the source. With several members in sight, the latest sighting counts. The arrival
radius, stall time, resisted-blow cap and how far the group strays are content;
see `packages/engine/src/core/schema/actors.ts`, `ActorSchema`. One radius is code,
`packages/engine/src/core/agentHorde.ts`, `HORDE_ARRIVAL_METRES`: a wander or release point
is a place to walk to, so it counts as reached that close, and a group that close to a
followed source has arrived without waiting out the stall time.

**PROVISIONAL (#2280).** The first new enemies are the night stalker, which is quiet,
avoids light and attacks the lone and the unlit, and the bloater, which is slow and bursts
on death, harming structures and people near it. Each brings a capability no existing enemy
has, so the defences are contested in new ways rather than by more of the same; the stalker
gives floodlights another reason to matter.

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

P10's fliers are not built: flying actors need real three-dimensional movement, the
largest cost for the smallest part of the vision, while contested height may hold without
flight. This keeps the high-ground goal without committing to an unnecessary movement
system.

**PROVISIONAL (#2287).** Options not chosen first are deferred, not rejected, and follow the
first Holdout work: sparse or graded destination density, roaming groups that are out only
at night and a noise-driven wave trickle (#2283); carried batteries as a route home (#2284);
electrical, agricultural and quarry industry (#2285); and a climber, a screamer and a
wrecker of cables and machines (#2286). Playing the chosen set first decides which of them
is worth building.

## Content ownership

Placement, site mix, loot, repair requirements, power and equipment values, wave pacing
and enemy capabilities belong in content. Code supplies the validated mechanisms rather
than selecting behaviour by Holdout-specific IDs; see `PILLARS.md`, "Content forward compatibility".
For the scenario and wave authoring boundaries, see
`mods/skelly.deadvox.scenario.holdout/holdout-site.libsonnet`, `scenario`, and
`mods/skelly.deadvox.scenario.holdout/holdout-waves.libsonnet`, `normal`.
