---
read_if:
  - you want to know where a start's loot is, at which tiers, and what it rolls
  - you change loot tables, loot tiers, a site's loot context or which buildings a scenario places, and want a before and after
  - you suspect a placed building rolls at a tier other than the one its template declares
  - you change how a placement takes its loot context, or what the census reads from a site
tags: [deadvox, loot, tools, review]
---

# Loot census

Loot tables and placements can't be tuned blind: a change to a table, a tier or a scenario's buildings shows only
in what the points of a whole site roll. The census builds a start's site for given seeds as the game builds it,
rolls every loot point as the game stocks it, and writes the result as Markdown, so a change can be judged against a
baseline run on the same seeds.

## Running it

`npm run census:loot -- --start <start-id> --seed <n> [--seed <n>...] [--out <file.md>]` in `packages/deadvox`.
Without `--out` the report goes to standard output. It compiles content first, so it reads the Jsonnet as it
stands. The same start, seeds and content give the same report, so two runs compare with a plain diff.

The census runs on demand only: it is no test, and no check runs it. Reports are working notes, not tracked files.

## What it answers

- Where loot is: points by channel, usage, destination class and building, each split by the tier it rolls at. A
  destination class is what placed the building on a composed site: a fill's pool, an ask or a compound.
- What the points roll: rolled units by point tier and by item category, split by the item's first tier, the
  lowest tier its economy lists; and every rolled item with its units over all seeds.
- Where a tier is lost: every point whose placed tier differs from the tier it would roll at had its building kept
  its template's own context. A placement takes the context its site hands down before its template's, see
  `packages/engine/src/core/authoredPlacement.ts`, `placementOf`, so a site's tier can flatten a building's. A piece
  given a tier range by its assembly keeps it, because the range replaces the handed tier; see
  `packages/engine/src/core/loot.ts`, `withLootDepth`.

The census reads the site through `buildingLoot` on `packages/engine/src/core/authoredSite.ts`, `AuthoredSite`, and
`packages/engine/src/core/citySite.ts`, `CitySite`, the same sources the game stocks its columns from, and rolls
them as `packages/engine/src/core/columnSupply.ts` does. It leaves out what no placement holds: a corpse's or an
actor's carried loot.

## Reading it

A point counts under its own tier even when it also rolls the tiers below. An item whose first tier is Tier1 can roll
at any point; only an item whose first tier is higher marks a point's tier in what it rolls. Units count single
items, so loose cartridges outweigh everything else; read a category's units against its own kind.
