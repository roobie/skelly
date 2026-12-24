---
read_if:
  - you're changing food creation, serving transformations or exposure ownership
  - you're changing food freshness queries, stack compatibility or saved food history
  - you're changing how transfers, relocation or storage environments, a fridge's included, settle food aging
---

# Food ownership

Food history belongs to the ordinary item tree because moving, splitting or saving
food must not give it a younger past. Provenance is not freshness: storage can change
future aging without changing when food was made. Functional condition is unrelated.
See `packages/engine/src/core/items.ts`, `ItemFields`, and `packages/engine/src/core/food.ts`, `projectFoodExposure`.

A stack represents a homogeneous cohort. Unequal exposure must remain separate,
not average away rotten food or silently age fresher units, so an unequal cohort
takes another spot or the move is refused when there is none. Splitting carries the
same per-unit history without sharing mutable state. See `packages/engine/src/core/items.ts`,
`ItemFactory.split` and `stackRoom`.

Creation boundaries distinguish authored world stock from production. Inventory
admission is not production and must not refresh found food. A sealed nonperishable
package has no exposed serving history; opening it starts that serving's history.
Repackaging an existing perishable serving must preserve its history, while an
empty vessel must not retain it. See `packages/engine/src/core/inventory.ts`, `Inventory.transform`,
`packages/engine/src/core/craftWork.ts`, `craftActionHooks`, and `packages/engine/src/game/unpacking.ts`, `Unpacking`.

## What goes bad

Fruit, juice and what an opened tin holds go bad, each by its own time, so a fridge has more to keep than fruit. A
sealed tin keeps, and what it holds starts ageing when it is opened. Which food spoils, and how soon, is content; see
`packages/mods/skelly.packaged-foods/packaged-foods-items.jsonnet` and `packages/engine/src/core/schema/items.ts`,
`FoodSchema`.

## Environments

An environment is a rate of aging, and it belongs to the root of the item tree. Every
descendant of a cold root shares that root's rate: a bag inside a fridge is in the
fridge, and nesting never multiplies preservation. Deriving the rate from ancestry
means no item stores its parent or environment, so a move cannot leave a stale copy
behind. Rates are whole parts of one fixed denominator, so spans split at any
boundary sum to the same exposure. See `packages/engine/src/core/inventory.ts`, `Inventory.foodRate`.

The game's cold environment is a powered cold store's pockets; a carried or unpowered one is as warm as any
other place. See `electricity.md`, "Cold stores".

Each ownership change settles the leaving subtree under its old environment first,
so only later aging changes; `INTERACTIONS.md`, "Ownership", owns that boundary.

Commands bring power to now; questions never do. A place's rate can change between power's
ticks, so a command settles power before it plans, and its plan and its commit see one rate.
Settling food on a rate that power had already left would date a later change of rate before
the food's own settlement. Power splits a span without changing its result, so settling early
changes nothing. See `packages/engine/src/core/inventory.ts`, `Inventory.settlePower`.

## Queries and saves

A preview, hover, description or planning copy is a question: it projects food at the rate in
force and changes nothing, so looking cannot change simulation results. Running a generator
dry or stopping a fence because the player looked would be such a change. The accepted limit
is that a dry instant between two power ticks is not in a question's answer until the next
tick; simulating power forward to answer would cost a copy of the network for a difference
of one tick. What is eaten is the age the food has really reached, and consumption resolves
the actual serving, not its vessel shell. See `packages/engine/src/core/inventory.ts`,
`Inventory.shownFood` and `Inventory.currentFood`, `packages/engine/src/core/food.ts`,
`servingDef` and `spoilage`, and `packages/engine/src/game/survival.ts`, `Survival.finishConsuming`.

A screen's choice of pocket is a question too: it happens outside the recorded command, so a
change it made would be missing from a replay, while the command that follows brings power to now
and checks that pocket again, so the player gets the pocket they were shown. A stack may
therefore stay split at the instant a generator runs dry, which is accepted. See
`packages/presentation/src/ui/inventoryScreen.ts`, `InventoryScreen`.

Snapshots settle every saved item at one absolute calendar boundary, so restoring needs
neither a service journal nor inferred history. A cold store's contents are the exception:
power's own stretches keep them settled, and a snapshot copies them as they stand, because
how long they have been cold is power's to say and capturing must not advance power or
change live state. A load therefore accepts food behind the save only in a cold store. See
`packages/engine/src/core/blockEntities.ts`, `BlockEntities.snapshotState`,
and `packages/engine/src/core/coldStorage.ts`, `ColdStorage`. The clock origin
belongs at the conversion boundary, not in elapsed-time integration. Closing the
application adds no simulated time. Missing or corrupt history is refused rather
than repaired; see `packages/engine/src/core/saveState.ts`, `snapshotSession`, `packages/engine/src/core/saveFormat.ts`,
`validateActionReferences`, and `docs/decisions/0002-saves.md`, "Decision".
