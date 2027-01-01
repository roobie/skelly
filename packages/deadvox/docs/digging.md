---
read_if:
  - you change how a deposit is dug, refused or paid for
  - you declare a diggable block, or change how static reachability counts ground
---
# Digging a deposit

Digging is work on a terrain cell and shares its saved form with felling and clearing; see
`packages/engine/src/core/cellWork.ts`, `CellWorkTarget`. What applies to every job the
world pays for is in `packages/deadvox/docs/tree-felling.md`, "Asking", and
`packages/deadvox/docs/tree-felling.md`, "Paying".

## Which cell is a deposit

Only ground the world made is dug. A block a building stamped or a player placed is not a
deposit, and neither is a cell that was ever replaced, even by the same block: otherwise
digging and placing would make one deposit pay again, and a stale job would harvest its
replacement. A declared block can be neither rubble, made again nor felled, so one cell
never offers two jobs of work; see `packages/engine/src/core/content.ts`, `checkDigging`.

A deposit that ground cover puts down, such as a clay bank, is cover only: a site may not
lay it and a building may not stamp it. A stamped cell is never dug, so it would only look
like a bank. It lies in wetland patches, so finding one is part of the work, and a site
without wetland has none.

## What a dig may not do

Nothing is sacrificed to it. The removal refuses while anything stands on, hangs from or
is held by the cell, the digger included, and while the yield has nowhere to lie; see
`packages/engine/src/core/terrainStrike.ts`, `removeProtected`. What one dig gives must
fit one pile, so an empty pit always takes it.

A job asks no tool.

## Static reachability

Ground the world makes is its own stock beside the standing blocks, because a building's
block is never dug. Digging takes from both, so one cell is dug or broken, not both. The
stock holds only what the natural terrain generates, ways and floors it lays included,
and nothing stamped onto it, such as a tree: anything else would let the check count a dig
no player can start. See `packages/engine/src/core/reachability/siteFold.ts`,
`foldSiteBounds`, and `packages/engine/src/core/canonicalTerrain.ts`, `naturalBlock`.
