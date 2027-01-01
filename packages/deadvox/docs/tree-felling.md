---
read_if:
  - you change how a standing tree is named, felled or paid for
  - you change work on a terrain cell, its saved target or the protected removal
  - you declare a fellable trunk or its tools, or change how static reachability counts trees
---
# Felling a tree

Felling is work on a terrain cell, like clearing rubble, and shares its saved form; see
`packages/engine/src/core/cellWork.ts`, `CellWorkTarget`.

## Which tree a job names

A tree is what one planted placement wrote, not any wood in the world, which content also
builds with; see `packages/engine/src/core/treeHarvest.ts`, `standingTree`. Two placements
that share a cell are both refused, because taking one would take part of the other.

A job ends for good once its aimed cell is replaced, even by the same block; otherwise a
rebuilt trunk would revive old work. The other cells are compared by what stands in them, so
the world needs no record of every leaf.

## Tools

A job pins the very tools it started with and goes on with no others, so progress means the
same work by the same means. It does not hold them: they stay where they are and stay usable,
and the job only asks that they be in reach. Content may ask for any number of qualities,
none meaning bare hands; see `packages/engine/src/core/schema/blocks.ts`, `BlockSchema`.

## Paying

The wood comes only out of the protected removal of the tree, never out of releasing the
work item, so nothing can be paid for a tree that still stands or paid twice; see
`packages/engine/src/core/terrainStrike.ts`, `removeProtected`. A refused removal keeps the
finished work for another try.

Proving a large tree safe to remove walks all of it and what rests on it. It runs at the
start, on Continue and at the finish; a running job only rechecks its hands, reach and tools,
and reads the tree again only after the world changed; see
`packages/engine/src/core/felling.ts`, `Felling`.

## Static reachability

Trees are their own stock: wood placed as blocks is not a tree. A scatter stands at most one
tree in each cell of its grid whatever the shape, so all shapes draw on one stock bounded by
that grid, and each shape only on its own eligibility. Open ground is planted too. Natural
trees add nothing to a start's structural floor, since no particular one is guaranteed. See
`packages/engine/src/core/reachability/siteFold.ts`, `foldSiteBounds`.

A bound may overstate what the world yields, never grant what it cannot: only the claimed
generator's trunk is felled, and a density that can never be positive stands no tree.
