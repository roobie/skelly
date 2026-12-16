---
read_if:
  - you're reviewing an authored layout, an assembled city or current-world terrain
  - you're changing the top-down review map, its baseline woodland tone or opening it in a debug session
  - you're deciding whether a layout property belongs in a test or in an authoring check
  - you're iterating on a site's layout or seeds, or change how the map picks its content, site or seed
  - you change how the map follows content edits or its game link
  - you change how the map labels or colours a composed site's destinations
  - you change how the map draws a compound's outline, perimeter or gates
  - you change the map's destination list, hover card or what the card says about loot and occupants
  - you change the map's layers, sampled cover overview, ground inspection or class share estimates and rounding
  - you change what a pinned destination says it holds, or the stock the map projects
  - you change the loot report the map opens in a tab, or its JSON download
  - you change the map's item search, its requirements or the look that shows them
  - you change the map's switchable layers (fill cells, distance rings, anchors and releases, roaming groups or occupants)
  - you change how the map draws or lists crowded cells, short fill rows or a refused composed site
  - you change the seed sweep, its summary links, outlier rules or worker startup
---

# Review map

The map page is a development review tool, not player knowledge. In a debug game it opens without pausing simulation, uses the active seed/site and supports inspection of the player's facing and coordinates. The standalone page reviews authored layouts and can open a debug game at a selected location. Keep these views separate from the in-game paper map, which belongs to the player-facing design. See `src/siteMapRender.ts`, `renderMap`, and `packages/presentation/src/presentation/play.ts`, `toggleReviewMap`.

The map cuts by voxel height because a top-down view hides the lab's levels and cellars, and there is no authored level catalogue to read instead. The map page owns its slice keys so no game action is lost. See `src/siteMapPage.ts`, `showSlice` and `pageKey`, and `packages/presentation/src/render/siteMap.ts`, `topSolidAtOrBelow`.

The map shows where a building stands; how it looks from the street, its faces and its storeys is the building contact sheet's job, see `docs/building-sheet.md`, "Building contact sheet".

Footprints and tracks are those of the site the game builds for the shown seed and
start: the map builds the site through the game's own path and reads the built site, so
it cannot draw a layout the game would not build. An authored or composed site's
footprints are its layout's buildings; a city's are its plan's placements but those
below ground, which lie beneath the others and show in the height slice. Roads and
tracks are those the site publishes, so a city's streets and a layout's tracks draw from
one record. Sites with neither, such as the forest, show sampled terrain without invented
footprints. See `src/siteMapModel.ts`, `drawnSite`, and
`packages/engine/src/game/worldSetup.ts`, `buildRunSite`. The surface topographic tone
area-samples the same baseline cover as the paper-terrain sampler, not satellite tree
pixels, so scattered young trees do not become map symbols. This preview is development
evidence, not carried-paper completion (#1483). See
`packages/presentation/src/render/paperMapRender.ts`, `createGroundCoverSampler`, and
`packages/presentation/src/render/siteMap.ts`, `siteMapPixels`. The topographic view shows standing water in its block
colour over the height tint, so a site's ponds read where its relief holds them.

## Destinations

A composed site's footprints are labelled and coloured from the composer's own record of
the seed: what placed each building, and what became of every fill cell. The map derives
none of it again, so a label cannot disagree with what the game composed, and the record
is plain data so a seed sweep can read the same outcomes. See
`packages/engine/src/core/composeLayout.ts`, `SiteComposition`, and
`src/siteMapModel.ts`, `drawnSite`.

A value class is the pool its fill row draws from, since content already names value
through pools and a second label would have to be kept in step with them. Colours follow
the order in which the fill rows name their pools, so content can add or rename a class
without a code change. See `src/siteMapInspect.ts`, `valueClasses`, and
`src/siteMapOverlay.ts`, `destinationLegend`.

The destination list and the hover card are how a review walks a seed: each building but
a road's transitions and a compound's perimeter, grouped by the ask that placed it and, within a fill, by value class
under the legend's swatch and order, with its distance and compass point from the
player's start. An authored layout or a city has no composition record, so its buildings
go by their index in the site. Bearings follow the game's compass, north at −z, so a card
reads the same as the player's heading. See `src/siteMapInspect.ts`, `destinations` and
`bearingBetween`.

A compound's perimeter is drawn, not listed: its outline dashed, its fence pieces in the outline's
colour and its gates as white bars across their openings, because a review of a large site needs to
see where its fence lets the player in, and a list of fence panels would bury its buildings. See
`src/siteMapOverlay.ts`, `drawCompounds`.

The card's loot context and points come from the built site through the accessors its
own constructor stocks the game with, and its marker spawns from the actors the site
starts with, so the card cannot drift from what a run holds. A city's card names no
loot or markers: `CitySite.buildingLoot` exists, but the map's `drawnSite` gives a city
no inspection, so the card has nothing to read from, and its plan keeps no marker
spawns. A city's occupant and roaming layers wait on #2341. See
`packages/engine/src/core/authoredSite.ts`, `buildingLoot` and `actorSpawns`, and
`src/siteMapInspect.ts`, `cardLines`.

## Stock

A pinned destination lists every loot point it has, empty ones included, with what the
game puts there on this seed. The map does not rebuild that: the engine projects it by
arriving the points' columns through the game's own column arrival into a scratch
inventory, so pieces and piles compete for space as they do in play and the panel
reads what that arrival produced. See `packages/engine/src/core/stockProjection.ts`,
`projectStock`, and `src/siteMapStock.ts`, `manifestSections`.

It is the generation stock, not what a run has disturbed: a world's loot changes as
it is played, and the map exists to judge what a seed lays out. Provenance follows
how the roll was made, a fixed count then rolled rows, whatever supply kind placed it. See
`packages/engine/src/core/loot.ts`, `rollLootParts`.

Three outcomes stay apart because they mean different things to a reviewer. Stock is what
furnishing placed. A rejected roll is an optional item that fit nowhere, which the game
drops silently, so it is shown but never counted as stock. A furnishing error is
required stock that fits nowhere, or a pile that throws, which stops the game. Arrival is
all or nothing per column, and a column spans buildings, so one building's error leaves
every point of the column unpublished: the panel then marks those points as diagnostics,
shows how far furnishing got, and leaves their stock and rejected rolls out of the totals.
Their furnishing errors still count, since they are why the column did not arrive. A surface point is named by the block
position of its pile, not by its furniture's origin. Totals sum
units by item type across stacks with fixed and rolled subtotals. A holder's contents
count under their own types and the holder is not counted apart, so a total does not
count one thing twice.

Actors are not promised as stock, since what a marker spawns is drawn when it arrives.
The panel lists what a building makes possible: the outfit mixes of its markers, what
each outfit wears, limited to the slots the actor type can wear, and carries, and the death-drop
table of the actor types. An authored corpse is furniture, so what it wears counts as fixed stock
through furnishing, beside what it was handed. A corpse with clothing but no container has no loot point
in the game, so the map names it by a point that rolls nothing; see
`packages/engine/src/core/stockProjection.ts`, `withCorpseStock`.

A site the game refuses, and a kind of site with no placements to furnish, show as
unavailable with the reason, never as an empty destination, and the reason shows whether or not a
destination is pinned, since a refused site may have none to pin. A city is read through its plan
index: its drawn buildings leave out the underground placements, so a drawn index is not
a plan index, and `src/siteMapModel.ts`, `shownPlacements` maps one to the other.

Computing it furnishes a column, which a large site cannot afford for every footprint,
so it runs on demand, when a destination is pinned or a report is opened, and never on
hover, redraw or sweep. The result is kept for the
model's life, and a seed, configuration or content change builds a new model and drops
it. The selection stays out of the URL, as every pick does. See
`src/siteMapStock.ts`, `projectedStock`.

Reading loot in the narrow pinned panel is clumsy, so a pinned destination, or the whole
site when none is pinned, opens as tables in a tab of its own, with a JSON download. One
report object, built from the cached stock, feeds both, so the tables and the file cannot
disagree. The tab is a snapshot the map writes, so it survives the map navigating away and
a reload blanks it: a link to it would have to carry the selection. It opens before the
report is built, because a whole site's first read can outlast the click's user
activation. Every row names its outcome in words, and an unpublished column's lines are
named diagnostics, as in the panel. See
`src/siteMapReport.ts`, `buildReport`, and `src/siteMapReportView.ts`, `renderReport`.

The stock look opens a small house that shows fixed and rolled stock, rolls that exceed a pocket, a
surface item, a ground pile, a packaged item in its holder, an empty container, an authored corpse and an actor marker with an
outfit mix and a death drop. Only automated checks cover an invalid furnishing, an unpublished
column, a refused site and a city's plan index, since the game does not run on content that
fails to furnish. Open the
map with `start-mod=skelly.deadvox.scenario.map-stock-look`, pin the house and open its loot report. See
`mods/skelly.deadvox.scenario.map-stock-look/templates.content.ts`.

## Finding items

Which destinations hold an item, and whether a seed lays out a whole kit, are questions about stock, so they read
the stock the map already projects and never roll or count a second time. The loot census lists separate hits that
prove no complete kit, and it counts rolls before furnishing, so it cannot answer them; see
`docs/loot-census.md`, "Focusing on items". See `src/siteMapSearch.ts`, `checkNeed`.

A search names an item, any of several (`a|b`) or a content category (`category:food`), and rings and ranks every
destination holding it, nearest to the start first by the straight-line distance the list shows. A requirement is the
same query with parts: all of them or any one, each with a minimum, optionally within a distance of the start and
crediting the start's kit. Minimums add up over every destination within the distance, because a kit is gathered on
a trip rather than found in one building. The report names the first unmet part, in the order written, and what the
seed has of it. Authors write requirements in the map's link, one `need` value each, read by `src/siteMapSearch.ts`,
`parseNeed`, so a link reproduces them and no game content changes. They run on click, never on load, hover or
sweep, since the first run furnishes every destination in reach.

The game publishes stock by column, so a destination spanning published and unpublished columns counts what it
publishes and is reported as incomplete; a search that finds nothing says so as confirmed only when no destination
in reach is incomplete, and names the distance it was bounded by. A part counts every unit of every item it names,
so in an all-of requirement one unit satisfies both an item part and a category part that includes it. Actor loot is
only possible stock and is never counted. Kit credit takes the character's own start rows and leaves out the world
rows the game sets down on the ground; see `packages/engine/src/core/startState.ts`, `startKitByOwner`.

A site that cannot say what its destinations hold shows the search as unavailable with the reason. A start is needed
only for a distance bound, which measures from it, and for kit credit, which reads its kit.

The search look is a three-shed site with fixed stock only, so its results read the same on every seed. Its link
carries both requirements, one met by the start's kit and one unmet within a distance, each one click away:
`/map.html?start-mod=skelly.deadvox.scenario.map-search-look&need=Met%20by%20the%20kit%3Ball%3Bcanned_beans*4%2Cbandage*3%3B%3Bkit&need=Unmet%20within%20100%20m%3Ball%3Bcanned_beans*4%2Cbandage*3%3B100%3Bkit`.
See `mods/skelly.deadvox.scenario.map-search-look/layouts.content.ts`.

## Layers

Layers start off so the plain map stays readable and a review adds only what its question
needs. The switched layers live in the URL, and the picked destination does not,
so a link reproduces what a review looked at without fixing
where it ended up. See `src/siteMapUrl.ts`, `MAP_LAYERS`.

Each layer draws what the built site already holds: the fill cells' outcomes from the
composition record, the roaming groups from the layout, the occupants from the actors
the site starts with, and the releases from the event rules the session runs, wave
director's included. A release names its anchor only by cell, and anchors never share
a cell because each reserves its ground (see
`packages/engine/src/core/composeLayout.ts`, `anchorCleared`), so the cell finds its
anchor. See
`src/siteMapInspect.ts`, `releasesByAnchor` and `mapAnchors`, and
`src/siteMapOverlay.ts`, `LAYER_LEGEND`.

Baseline cover explains why a seed has woods or fields, even where a road, lot or water
hides the ground. It is the site's classification, not the visible surface or the density
of trees. Hover bare ground for the decision at the block centre, even with the layer off.
The paper map keeps one woodland tone by density; class symbols wait for #1483. See
`packages/engine/src/core/baselineCover.ts`, `createBaselineCover`, and `src/siteMapRender.ts`, `renderCover`.

The surface layer starts with separated sample dots because a large site takes time to
classify. Gaps leave unsampled ground visible instead of implying exact boundaries. A
narrow class can fall between dots. The map labels the overview until exact block-centre
colours replace it. Hover and sweep read the classifier directly, never the temporary
pixels. See `src/siteMapRender.ts`, `sampleMarks`, and `src/siteMapPage.ts`, `drawCover`.

## Not placed

What the seed asked for and did not get is always drawn and listed last under "Not
placed", so a review never mistakes it for empty ground. A crowded cell is outlined
with the footprint it last tried, and a short cell is outlined too. A row that placed
fewer buildings than it asked for shows its counts and splits what it misses into cells it
never claimed, claimed cells its pool drew no building for, and drawn buildings that found
no room, then zooms to its empty cells. The unclaimed part is a count, not cells, so a row
missing only that has nowhere to zoom. The map and the sweep read that split from one
projection of the row's counts, so they cannot disagree; see `src/siteMapInspect.ts`,
`rowShortfall`. These are warnings, because the game builds the site
without them. A refused place ask is listed apart: the game refuses the site, so the map
shows the reason in its error panel and draws what was composed before it, the ask's
rectangle and its last candidate. The reasons are in
`docs/decisions/0010-composed-sites.md`, "Refused asks". See
`src/siteMapInspect.ts`, `notPlaced`, and `src/siteMapOverlay.ts`, `drawFailures`.

A fill follows every place ask, so no one site both refuses and crowds. The not-placed
look's two starts show one each on every seed; open the map with `start=refusedlook`
or `start=crowdedlook` and `mods=skelly.deadvox.scenario.not-placed-look`. See
`mods/skelly.deadvox.scenario.not-placed-look/not-placed-look.jsonnet`, `refused_look`
and `crowded_look`.

## Summary across seeds

One seed cannot say whether a site's design holds, so a sweep composes a range of seeds
and sums, per place ask and per fill class, how often each was placed, how far its
destinations stand from the start and in which directions, and which seeds failed or stood
apart. Each seed is read through the functions the map draws with, so a summary never
counts a seed differently from the map of that seed. See `src/siteMapSweep.ts`, `sweepSeed`
and `sweepSummary`.

Cover shares estimate how much of each built layout belongs to each class. Equal-area
samples include cleared and submerged ground so a change in tree density or road clearance
does not change the denominator. Zero means no sample hit the class; full coverage means
every sample hit it. A rare class can still fall between sample points. Sampling stays
outside the build timer so it does not inflate site construction times. See
`src/siteMapCoverShare.ts`, `sampleCover` and `coverPercent`.

Directions are the eight compass points the card names, measured from the player's start,
so a summary column and a card cannot disagree. Four sectors would hide a missing
diagonal, and sixteen would leave an ordinary class so few destinations per sector that
its gaps would be chance. Coverage is the share of seeds with a destination in a sector,
because a direction a player can never travel is what a review is looking for, not how
many buildings stand there. The tool reports coverage and flags seeds; how much coverage
a site needs is a design ruling for the scenario, not the tool's.

A seed is flagged where the key failed (refused, crowded or short), where it errored, where
its nearest destination of the key lies outside Tukey's fences of the sweep's nearest
distances, or where it lacks a key in a sector at least half the seeds fill. The nearest
destination is the trip a player takes. The fences are robust to the skew distances have,
and an outlier cannot widen its own fence as it widens a standard deviation. Quartiles of
fewer than four seeds that have the key mean nothing, so no seed is flagged near or far
below that; nor does a share of fewer than four built seeds say what most seeds have, so no
seed is flagged for a gap below that. A short seed has a row that missed buildings for want
of a cell or a draw, and its flag names how many of each; a crowded building is flagged
apart, since it had both and found no room. Both sides count, because a valuable class leans away
from home and so a prize near the start is the outlier. The half rule scales by itself: a
rare prize seldom fills half the seeds in any sector, so it flags no gaps, while an
ordinary class flags every seed with a hole. The row of every destination also flags a
seed whose relief left out a form or body of water, naming the rows short, because a left
out form is no failure of any ask but changes the land a review is judging. A seed whose
roads left a named ask, or the through road, unjoined is counted disconnected beside the
refused and errored seeds, naming the road, the target and why: the site promises the home
and every large site a road, so one left off the network is a failure, though the site
still stands. A fill cell a track did not reach is only flagged, since tracks reach some
small destinations, not every one. Each flagged seed links to its map, keeping the sweep,
so Back returns to the summary.

The heading gives the median and slowest build of the seeds a worker built, composition
included, so a change that slows composing a site shows in the sweep that reviews it. The
shown seed is read from the map's own build and carries no time, and only when it falls
inside the range; a range that excludes it is built entirely by workers.

A place ask's Placed column shows a dash: a place ask that misses refuses its seed, so it
is placed on every built seed and only its Refused count varies. The row of every
destination shows a dash for crowded, short and refused, which belong to one ask's rows.

Sweep workers fetch their module graph one at a time because simultaneous imports can
exhaust the browser's pending requests on the dev server; a worker's successor starts when
its imports are in, so choosing content, the longer part, overlaps. They build seeds in
parallel without a terrain raster. The seed the map already shows is read from that built
site instead of being built again, so the first summary row needs no worker. Stopping
terminates the workers because a message cannot interrupt synchronous composition. The
drawer scrolls as one box with its heading pinned, since a flex `details` does not shrink its
content slot. See `src/siteMapSweepRun.ts`, `runSweep`, `src/siteMapSweep.ts`, `siteRecord`,
and `src/siteMapModel.ts`, `siteMapSite`.

A range in the link reproduces the summary and refreshes it on content recompile. The
range limit guards against expensive typos. A copied seed link must also keep the chosen
layers and view even after the last result arrives. See `src/siteMapUrl.ts`, `parseSweep`,
and `src/siteMapSweepPanel.ts`, `refreshLinks`.

## Iterating on a site

A composed site differs by seed, so the standalone page steps, draws or takes a typed
seed and picks any site the loaded content defines. Each change is a history entry, so
Back returns to the last seed and its view. Another seed keeps the view on the same
ground, so seeds compare place by place; another site is fitted whole. A held seed key
steps once, since every step builds a world. A start mod fixes its site, so the picker
is shown but not offered while one is named. See `src/siteMapPage.ts`, `navigate`.

The overlay of a debug game names the run's start, so the map uses its storeys and
density, as the game does, unless the map's own link overrides them. See
`src/siteMapModel.ts`, `siteMapModel`.

Recompiled content restarts the dev server, which reloads the map; the reload keeps the
seed, site, view and viewport, so an author sees a Jsonnet edit on the same ground. A
compile failure, or content that cannot build the shown site, leaves the last good map
on screen with the error; each clears only when its own cause does. The recompile itself
is in `docs/jsonnet.md`, "Dev server recompile". See `src/siteMapPage.ts`, `show`.

A new seed or site aborts the renders of the one it replaces, and each render writes
fresh buffers, so a late result never lands on the wrong map. The game's chunk columns
are generated in the game's own terrain workers, nearest the view first, because a
kilometre-wide site has thousands of them. See `src/siteMapRender.ts`, `mapColumns`.

The game link keeps the map's `mods` and a named `start-mod`, so the linked game builds
the world the map drew. See `src/siteMapGameLink.ts`, `debugGameHref`.

## Authoring checks, not test gates

Door clearance is an authoring aid run ad hoc on a template, not a test gate. An author can block a door on purpose, for a barricade or a sealed room, so a test that fails every blocked approach or swing would reject legitimate layouts.
