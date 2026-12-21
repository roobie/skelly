---
read_if:
  - you want to know where a start's loot is, at which tiers, and what it rolls
  - you change loot tables, loot tiers, a site's loot context or which buildings a scenario places, and want a before and after
  - you want to compare where specific items roll and how far their nearest sources are from spawn
  - you suspect a placed building rolls at a tier other than the one its template declares
  - you change how a placement takes its loot context, or what the census reads from a site
tags: [deadvox, loot, tools, review]
---

# Loot census

Loot tables and placements can't be tuned blind: a change to a table, a tier or a scenario's buildings shows only
in what the points of a whole site roll. The census builds a start's site for given seeds as the game builds it and
rolls every loot point as the game stocks it, so a change can be judged against a baseline run on the same seeds.

## Running it

The npm script `census:loot` runs it; its arguments are in `tools/lootCensus.ts`, `USAGE`. It compiles content
first, so it reads the Jsonnet as it stands. The same start, seeds and content give the same report, so two runs
compare with a plain diff.

The census runs on demand only: it is no test, and no check runs it, because a whole site per seed costs too much
for every change and its counts drift with content. Reports are working notes, not tracked files.

## What it answers

- Where loot is: how many points a start places at each tier, and in which buildings, usages and destination
  classes. A destination class is what placed a building on a composed site, such as a fill's pool.
- What the points roll, by tier and item category, per seed and summed.
- Where a tier is lost: which points roll at a tier other than the one their template declares. A placement takes
  the context its site hands down before its template's, see `packages/engine/src/core/authoredPlacement.ts`,
  `placementOf`, so a site's tier can flatten a building's. A piece given a tier range by its assembly keeps it,
  because the range replaces the handed tier; see `packages/engine/src/core/loot.ts`, `withLootDepth`.

The report's sections are in `tools/lootCensusReport.ts`, `renderCensus`.

The census reads the site through `buildingLoot` on `packages/engine/src/core/authoredSite.ts`, `AuthoredSite`, and
`packages/engine/src/core/citySite.ts`, `CitySite`, the sources the game stocks its columns from, and rolls them as
`packages/engine/src/core/columnSupply.ts` does. It leaves out what no placement holds: a corpse's or an actor's
carried loot.

## Focusing on items

Repeat `--item` with item ids to compare sources instead of printing the whole census. Use the same seeds on both
sides of a change so that a different layout doesn't masquerade as a loot change. See `tools/lootCensusReport.ts`,
`renderFocusedCensus`.

A hit means a point rolled the item, including authored stock. Multiple stacks add units but only one hit. The
point denominator includes empty and ineligible points, so this measures how common a find is, not a table's
success rate. Only groups with hits are listed. Compare hit seeds with seeds that have points in the group:
a seed without such points says nothing about whether the building was placed. Both fractions use all requested
seeds. An item with no hits still shows its misses; the dash means no observed roll to classify.

Nearest uses the placed building's index within that seed and horizontal distance from spawn to the centre of its
turned footprint, as on the review map (see `src/siteMapInspect.ts`, `destinations`). Bands use unrounded metres.
Distance doesn't account for routes, access or carrying capacity. Separate item hits don't imply a complete kit,
and the census doesn't convert containers into contents or include salvage and crafting. The review map checks a
complete kit against furnished stock; see `docs/review-map.md`, "Finding items".

## Reading it

Counts are what the points roll, before furnishing puts them in their furniture; a roll that fits no pocket is left
out there, so the game can hold less than the census counts.

An item's first tier is the lowest tier its economy lists, not a promise that every point of that tier or above
admits it or a restriction on authored stock. What a table can roll depends on
`packages/engine/src/core/loot.ts`, `economyEligible`: the usage must match, and the tier must be listed, or lie
below the point's own when the point also takes lower tiers. A point counts under its own tier either way.

Units count single items, so loose cartridges outweigh everything else; read a category's units against its own
kind.
