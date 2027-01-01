---
read_if:
  - you change recipe authoring, browsing taxonomy, workstation, disassembly or salvage rules
  - you change material conservation, reversible-family validation or destructive-route dominance rules
  - you change the distinction between ready-to-use stock and built furniture
  - you change craft ownership, progression, reading or save behavior
  - you change the repair progress arc or presentation between compressed scheduler ticks
  - you change furniture repair start, hand admission or completion refusal
  - you change Crafting or pinned Repair row naming, admission or refusal accessibility
  - you change the browser proof of pinned Repair presentation
  - you change reachability validation or the repair-corner scenario and its authored stock destinations
---

# Crafting ownership and planning

Crafting shares the item-tree, reach, option and long-action owners. This document keeps the constraints behind those boundaries; implementation lives in `packages/engine/src/core/crafting.ts`, `packages/engine/src/core/itemTree.ts` and `packages/engine/src/core/longAction.ts`.

## Ownership

Inventory owns item trees, moves, splits, consumption and escrow. Work items own their recipe or disassembly payload, progress and exact inputs; the reserved second hand is not a second owner. Quickbar and selected-light references remain non-owning UIDs. Restoration validates ownership before exposing live inventory, and a saved reference is not silently repaired.

The planner is pure and disposable. Commands obtain current reach and plan again. Component alternatives can compete for stock, so allocation must find a feasible combination. Tools stay in place, may provide multiple qualities, and cannot also be consumed as components. Filled containers are not stock. Player preferences never silently fall back.

Gathering uses ordinary handling costs; work time follows recipe content, station bonuses and character skill. A partial retrieval is one handling operation. Choosing a smaller stack when retrieval costs tie uses leftovers first. See `packages/engine/src/core/crafting.ts`, `planCraft`, and `packages/engine/src/core/clock.ts`, `simToGameHours`.

## Recipe browsing

Recipe classification is independent of item categories and skill gates so repairs and
future world results can share navigation without pretending to be inventory items.
A tree gives each recipe one browsing home; tags express overlapping properties without
duplicating branches. Content owns the labels and search terms so packs can extend or
translate the catalogue without a code registration. See `packages/engine/src/core/schema/recipes.ts`,
`RecipeSchema`, and `packages/engine/src/core/content.ts`, `checkRecipeCategories` and `checkRecipe`.

Browsing is inspection, not admission: filtering must not spend stock, grant knowledge or
change a running job. Unknown recipes remain hidden, including their exclusive branches
and tags, because navigation must not disclose knowledge the character lacks. Selection
clears rather than silently choosing another recipe when a query hides it. See
`packages/presentation/src/ui/recipeBrowser.ts`, `recipeBrowser`.

A furniture repair preserves an existing world identity, so it names the piece rather than the recipe's item result. It belongs only in the target-pinned Repair vertical, not in ordinary Crafting: a recipe list cannot choose a world identity for the player. Both admission preview and Start must receive that same pinned UID; a generic item plan cannot establish whether a world piece is repairable. See `packages/presentation/src/ui/craftReadout.ts`, `craftRows`; `packages/presentation/src/ui/craftController.ts`, `mountCraftPanel`; and `DESIGN.md`, "World repair selection".

## Work and progression

A craft, including furniture repair, refuses when either hand is occupied and never moves a held item out of the way. Stowing must be the player's active choice rather than an automatic side effect of starting work. See `packages/engine/src/core/craftCommands.ts`, `CraftCommands.startReason`.

Escrow prevents other actions consuming inputs mid-craft. Lost tools or stations must not erase the player's investment, and cancellation owes the exact inputs rather than equivalent replacements. A refused repair completion must return its reason as well as its inputs, because silently losing the work would hide why the piece was not repaired. See `packages/engine/src/core/craftWork.ts`, `craftActionHooks`, and `packages/engine/src/core/longAction.ts`, `LongActions.finishJob`.

Disassembly promises its yield when work starts, so stopping, skill changes or tool changes must not alter it. Taking apart built furniture recovers components through work; ready-to-use stock is already material, so it is taken out of containers instead. Boxed small goods use unpacking, not furniture disassembly; see `packages/mods/skelly.materials/materials-items.jsonnet`, `nail_box`. Repair improves an existing target rather than supplying disassembly results. Craft completion earns practice; take-apart does not. Practice may come from any activity. See `packages/engine/src/core/disassembly.ts`, `planDisassembly`, and `packages/engine/src/core/character.ts`, `Character.awardPractice`.

Recipe entitlement from skill levels stays separate from explicitly acquired knowledge, so a later rule or mod change takes effect without another level-up. Books and start grants can shortcut the skill grind; only that acquired knowledge belongs in the save. Readers share the character owner's union rather than interpreting unlocks themselves. See `packages/engine/src/core/character.ts`, `Character.knownRecipes`, `Character.learnRecipes` and `Character.snapshotState`.

Blades already dull with use, so each wearing blade has two sharpening repairs: a grind at a grinding wheel found in garages and workshops, and a weaker hone with a carried whetstone. A fixed wheel at a base and a weaker field stone make keeping an edge a trip-or-carry decision. See `packages/engine/src/core/wear.ts`, `wearMeleeWeaponOnHit`, and `tools/jsonnet/lib/sharpen-recipes.libsonnet`, `sharpenRecipes`.

Reading a recipe book progresses only while its page is open. Closing the page pauses work and preserves progress; movement closes it and passes through. Readable-only notes and signs do not create a timed job. See `packages/engine/src/core/bookReading.ts`, `bookReadingHooks`, and `packages/engine/src/game/readingClose.ts`, `stopReadingOnClose`.

## Conservation and reversible families

Admission rejects any repeatable chain of solid-stock crafting, unpacking, disassembly, salvage, boarding removal or world destruction that returns net material gain, using exact rational conservation over solid transformations rather than single-recipe heuristics; recipes with liquid-only requirements and liquid alternatives within mixed groups stay outside the solid-stock solver, while crafting itself plans liquid draws and solid stock in exact integers so rounding cannot silently lose or mint stock. See `packages/engine/src/core/materialCycles.ts`, `materialCycle`; `packages/engine/src/core/content.ts`, `checkMaterialCycles`; and `packages/engine/src/core/crafting.ts`, `planCraft`.

Charcoal is compact fuel and never free fuel: it is handier to carry than the wood it came from, so every recipe that makes it loses both mass and burn time over everything it takes, on each alternative. Only a recipe may give it, since salvage or rubble says nothing of what it was made from, and a charge whose mass or burn time can't be added up is refused. See `packages/engine/src/core/content.ts`, `checkCharcoalConversion`.

Authoring validation enforces three additional safety policies across every reversible family:

- **Replenishable resets are rejected even in lossy exchanges.** Returning a consumed replenishable input—such as a battery, fuel-bearing vessel, igniter, burning light, perishable item or item with factory-fitted children—lets the player trade cheap common scrap to mint fresh charge, fuel, burn time, fill or freshness instead of refuelling, recharging or preserving stock.
- **Lossless wear resets and alternative substitution are rejected.** A craft-and-recovery loop must not preserve all solid stock while minting fresh condition or fresh fitted state, and intact recovery must not return more of an alternative component than the recipe guaranteed to consume, which would launder one material into another.
- **Destructive dominance is assessed across repeated batches.** Salvage or ruin debris is compared against intact disassembly, unpack or take-apart across the exact recovery cone, including zero-yield intact routes. If breaking items apart yields at least as much usable stock over repeated batches—directly or after further intact recovery—as careful intact recovery, careful recovery loses its purpose.

See `packages/engine/src/core/reversibleFamilies.ts`, `reversibleFamilyIssues`.

## Long actions

Long actions are saved data, not closures. Each retains its own stop/cancel/wake behavior. An emitted interruption drops compression; proximity alone does not refuse or interrupt work, leaving the player to judge safety. Rest/sleep and crafting share the core action owner, but their progress belongs to their respective saved state.

Scheduler batching must not make ongoing repair appear stuck. The arc may account for simulation time accrued since the owner's last tick, but must not advance, spend or complete work or use an independent animation timer. See `packages/presentation/src/ui/craftReadout.ts`, `runningCraftPresentation`; `packages/presentation/src/ui/hud.ts`, `handlingViewModel`; and `packages/engine/src/core/longAction.ts`, `LongActions.advance`.

## Appliances and stations

Appliance behavior comes from components, not ids: containers own pockets, controls issue commands, workstations provide qualities, processes run without the player, and power joins the electricity graph. A process catches up when its chunk loads. Settle state at every rate change before applying the new rate; inside the block around the player, test catch-up against ordinary ticking, including a mid-run rate change; beyond it, test that the coarse result is deterministic (`docs/decisions/0008-deterministic-world.md`, "Decision"). Appliance controls, processes and power are Slice 5 work.

A recipe that requires heat is paused when its fire goes out (`docs/heat.md`, "Heat for recipes"). An appliance-owned process does not occupy hands or require compression.

## Reachability and tests

A screen selection is not proof that its frame-owned panel has rendered. Presentation checks must wait for the target's visible panel rather than racing a synchronous visibility read against presentation; see `packages/presentation/src/ui/craftController.ts`, `mountCraftPanel`.

Debug garage stock is authored evaluation content, not a recipe-coverage oracle. A new
tool or changed recipe requires a hand edit; unlisted supplies remain absent rather than
being synthesized by game logic. See `docs/test-house.md`, "Garage".

`checkReachability` skips demo layouts because evaluation stock must not make a recipe
look reachable in ordinary play. Fixed-stock checks protect admission and authored item
state, not completeness against the recipe catalogue. See `packages/engine/src/core/reachability/index.ts`,
`checkReachability`, and `test/debugScenarioMod.test.ts`.
