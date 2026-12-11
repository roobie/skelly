---
read_if:
  - you change item, recipe, appliance, charging, liquid-transfer, face-attachment or handling ownership
  - you change compressed long actions, interruption, reading or save behavior
  - you change work-item escrow, salvage or reachability
  - you change how a trap is set, springs, holds or is disarmed
---

# Deadvox interactions

This document keeps the reasons and ownership rules behind item use, crafting and appliances. The core/UI boundary is in [ADR 0001](docs/decisions/0001-ui-rendering-with-lit-html.md); the broader game design is in [DESIGN.md](DESIGN.md).

## Ownership

Queries must not acquire ownership: inspecting an action is not consent to spend. Commands revalidate at admission and completion because reach, tools and world state can change after inspection. Recorded intents carry identities and choices rather than executable plans, so replay cannot substitute nearby stock or another target. See `packages/engine/src/core/craftCommands.ts`, `CraftCommands.previewEntityRepair`, and `packages/engine/src/game/replayCommands.ts`, `ReplayActionPayload` and `applyReplayActionPayload`.

An item on a face remains Inventory-owned, not a second item inside its support. Cell and piece supports share one collection because they describe the same ownership; host-local coordinates let moving and swinging surfaces carry the position without copying item state. Recovery changes the owner, not the identity or the burning fuse. Saved traversal includes these roots so conservation and UID validation cannot overlook an attached item. Losing a support reserves the loose item's landing together with debris and displaced piles before destroying anything: a full floor must not erase a charge or forgive its fuse. Terrain replacement and broken leaves use that same admission, including replacement by the same block kind; a replacement is not the old support. A charge blocks lifting its piece rather than inventing a carried-host pose or another attachment owner. Ordinary recovery removes that lift refusal without changing the fuse. See `packages/engine/src/core/furnitureMove.ts`, `planRuin`, `releaseFaceSupports` and `liftFurniture`. See `packages/engine/src/core/inventory.ts`, `Inventory.mounted`; `packages/engine/src/core/faceAnchor.ts`, `facePosition`; and `packages/engine/src/core/itemTree.ts`, `savedItemTree`.

Non-owning selections cannot extend an owner's authority. A quickbar binding must not reach an item that has left the person, and transient UI state must not become saved simulation truth. See `packages/engine/src/game/quickbar.ts`, `Quickbar.resolve`, and `packages/engine/src/core/inventory.ts`, `Inventory.carriedByUid`.

Liquid service requires an explicit destination: silently choosing another vessel or discarding excess would hide a consequential player choice. Vessels retain their owners so pouring does not masquerade as fitting or moving a container. Each committed increment uses live admission rather than a saved plan, preventing competing requests from spending the same contents. Interruption keeps liquid already moved: cancellation must not undo physical effects or resume an unsaved pour. Explicit endpoint commands make replay independent of nearby stock. See `packages/engine/src/game/survival.ts`, `Survival.pour`, `packages/engine/src/game/replayCommands.ts`, `applyReplayActionPayload`, `packages/engine/src/core/liquids.ts`, `planLiquidTransfer`, and `packages/engine/src/core/inventory.ts`, `Inventory.planLiquidTransfer` and `Inventory.transferLiquid`.

A refused pour must distinguish a burning endpoint, a full receiver and an unheld source: a blanket incompatibility message hides the actionable state and falsely suggests the vessels cannot exchange fuel. See `packages/engine/src/core/options.ts`, `pourRefusal`.

The reservoir card is a transfer target, not an item slot. Keeping the receiver card fixed prevents source selection from changing the destination mid-gesture. Naming the other hand's vessel makes the destination explicit without a picker or nearby-stock search; emptying needs no separate ownership mechanism. The source's authored pour rate governs its flow because the source is the vessel being tipped. Measured contents stay on the opened card to avoid permanent HUD clutter. See `packages/presentation/src/ui/inventoryScreen.ts`, `detailsTemplate` and `InventoryScreen.hoverServiceTarget`, and `packages/engine/src/core/options.ts`, `pourRefusal` and `otherHandPour`.

An ownership change is where food can change environment, so it is also where food settles. A leaving subtree first takes its old environment's aging, so a new place changes only later aging and no command can rewrite the past. A refused or cancelled move leaves ownership as it was; aging that is already due is not undone. Relocated, fallen and destroyed furniture settles its pockets before they move. Plans stay pure: merge admission compares projected exposure without settling. See `packages/engine/src/core/inventory.ts`, `Inventory.settleFood` and `Inventory.currentFood`, and `packages/engine/src/core/furnitureMove.ts`, `beforeRelocating`.

Moves, crafting, appliances and quickbar actions share the reach query so they cannot disagree about accessible items. Keep one inventory counter per store; only add per-place counters if Slice 5 profiling shows view-model rebuilding cost needs them, and BR decides whether that evidence warrants the change. See `packages/engine/src/core/reach.ts`, `reach`, and `packages/engine/src/core/options.ts`, `options`.

Handling jobs use real time; long actions use game time and can run compressed. Saved work is plain data, not a closure. Snapshotting projects state without mutating the live session. See [ADR 0002](docs/decisions/0002-saves.md).

Inventory Management improves ordinary transfers and derived gathering, unpacking and search costs, and awards practice after successful completion. Firearms Combat owns firearm readiness, reload, rack, magazine work and attachment fitting/removal. Until Gunsmithing owns attachment work, Firearms Combat improves that work and receives its practice. Inventory Management does not speed or train firearm work.

## Held consumables

Food and drink use their food capability; painkillers use their analgesic capability, one pill per use; treatment uses its treatment capability on a wound it can help. The held item owns its primary action, while quickbar use remains a separate route. See `packages/engine/src/game/survival.ts`, `Survival.use` and `Survival.useFromQuickbar`.

## Crafting

Craft work owns progress and escrows item inputs so interruption cannot lose materials or duplicate spending. Liquid stays in the vessels chosen at begin until completion: switching vessels would spend one the player did not see, and unfinished work holding no liquid means taking it apart loses none. Hands, tools and workstation remain live requirements rather than promises made by a preview. See `packages/engine/src/core/craftWork.ts`, `craftActionHooks`, and `packages/engine/src/core/inventory.ts`, `Inventory.beginWork` and `Inventory.releaseWork`.

Recipes are content. Alternatives may compete for the same stock, so planning must find a feasible allocation rather than choose each group independently. Tools stay where they are and cannot also be consumed as item components. A player's alternative or source-vessel choice never silently falls back. Liquid is material and the vessel is not, so a recipe consumes liquid from reachable vessels while each vessel stays its owner's item. A vessel serving as a tool still supplies liquid because it is not consumed. Filled containers are not component stock, including when fitted to another component. See `packages/engine/src/core/crafting.ts`, `planCraft`, `packages/engine/src/core/items.ts`, `craftComponentEligible`, and `packages/engine/src/core/inventory.ts`, `Inventory.planLiquidDraws`.

World placement is crafting with an explicit destination, not a second inventory. The unfinished work owns its destination and escrows stock, so pausing, moving or saving that work cannot free the site for a second build. Cancellation releases that reservation and returns the same inputs. Completion rechecks reach, occupants and contents before changing the world; a blocked site keeps its finished work resumable rather than spending inputs on a different site. Finer entity positions reserve every terrain cell their box touches because movement, picking and occlusion still query cell occupancy. Support and collapse remain separate from placement admission under `SLICE-5.md`, "Settled construction rules". See `packages/engine/src/core/worldPlacement.ts`, `createWorldPlacement`; `packages/engine/src/core/worldDestination.ts`, `placementCells`; and `packages/engine/src/core/craftCommands.ts`, `CraftCommands.place`.

The planner is a disposable view. Commands obtain current reach and plan again; editing a returned plan cannot change later results. See `packages/engine/src/core/crafting.ts`, `planCraft`, and `packages/engine/src/core/longAction.ts`, `LongActions`.

Reading a recipe book is a long action only while its page is open. Closing it pauses work and retains progress; moving closes the page and lets movement proceed. Progress belongs to the action, not to the authored text. Readable-only notes and signs have no timed job. See `packages/engine/src/game/readingClose.ts`, `stopReadingOnClose`, and `packages/engine/src/core/bookReading.ts`, `bookReadingHooks`.

Take-apart work snapshots its yield so stopping and resuming cannot change the promised output after a skill, tool or burn change. Recovered liquid follows the source's own consumption record and remaining burn because only liquid actually used and not spent can return. A selected receiver and approval of any stated spill keep a consequential destination or discard visible to the player. See `packages/engine/src/core/disassembly.ts`, `planDisassembly`; `packages/engine/src/core/inventory.ts`, `Inventory.planLiquidReceipts`; and `DESIGN.md`, "Crafting".

Repair addresses an existing owner, not a new result: its name must describe the selected piece rather than a recipe's item output. An explicit entity identity prevents mending a replacement at the same position or another matching piece. Inspection grants no reservation or future permission; a refused completion returns escrow rather than silently choosing a different target. Saved work and replay must retain that same ownership boundary. See `packages/engine/src/core/items.ts`, `WorkTarget`; `packages/engine/src/core/craftCommands.ts`, `CraftCommands.previewEntityRepair` and `CraftCommands.repairEntity`; `packages/engine/src/core/craftWork.ts`, `entityRepairRefusal`; and `packages/engine/src/core/inventory.ts`, `Inventory.releaseWork`.

Craft completion awards practice; take-apart work does not. Recipe knowledge is explicit, and books add knowledge without changing item ownership. Practice is source-agnostic. A tiered activity trains a skill only up to its tier, and practice at or above that tier is dropped, so repeating easy work cannot carry a skill upward; see `packages/engine/src/core/character.ts`, `Character.awardPractice`, and `packages/mods/skelly.firearms/firearms-skills.jsonnet`, `training`.

## Long actions and interruptions

Movement and gameplay action input are ignored while resting, sleeping or crafting. Reading is the exception described above: movement closes the page and passes through. Each action keeps its own stop, cancel and wake behavior; an emitted interruption, such as a hit or critical need, drops compression and is handled by the action owner. An action that its owner refuses while it runs, by the owner's check on each tick or a refused cutting strike such as a torch running out of fuel, stops by itself with a notice saying why and no prompt, leaving the player free to move: Continue alone could not carry it on, so a prompt would only make the player press Stop. A refusal at completion, such as a removed vehicle part with no ground to land on, keeps the prompt, as an outside interruption does. See `packages/engine/src/core/longAction.ts`, `LongActions.stopWithNotice` and `LongActions.failedEffect`. A nearby or aware hostile alone neither refuses nor interrupts a long action. The player judges whether the area is safe. Every way into the inventory, its key and its tab keys alike, works over an interruption prompt, which waits on for Continue or Stop, because what stopped the action, such as a wound to treat, is often answered from the inventory, and one way in working while another does not would surprise the player. Other gameplay input stays locked while the prompt waits. One declaration both binds these keys at the prompt and admits them; see `packages/engine/src/core/inputActions.ts`, `PROMPT_ADMITTED_COMMANDS`.

Wait stops on movement. Rest can be cancelled through its anchor or its cancel action; movement does not stop it. Sleep starts at sleepable furniture; movement and its cancel action do not stop it, but an emitted interruption wakes the player. Craft uses its cancel action and resumes after interruption. See `packages/engine/src/core/longAction.ts`, `LongActions.syncInterruption`, and `packages/engine/src/core/sim.ts`, `Simulation.checkInterruptions`.

## Traps

The bear-trap rules and their reasons are in `SLICE-5.md`, "Settled bear-trap rules — issue #107"; this section keeps their ownership.

A set trap is an ordinary item lying in a ground pile, with its armed or holding state on the item. The pile already saves, splits by region and owns the item, so recovery is an ordinary pickup of that same item and no placed-object store is needed until construction places entities (`SLICE-5.md`, "Construction and persistent placement"). A set or holding trap refuses every move, so it cannot be picked up still armed or pulled off a caught leg. The holding state names its victim and how long its jaws still hold; the player's wound and the zombie's leg damage live in their own bodies. See `packages/engine/src/core/bearTrap.ts`, `BearTraps`, and `packages/engine/src/core/inventory.ts`, `Inventory.plan`.

Setting and disarming are handling jobs. Handling jobs are never saved, which makes the disarm non-resumable across a save as the rule requires. A hit, a critical need or movement withdraws a pending disarm instead of pausing it, so the next attempt starts its full duration. Its completion clears the armed state and fires nothing. See `packages/engine/src/game/bearTrapActions.ts`, `interruptDisarm`.

Only traps inside the block of nine regions around the player spring, and the test is positions only, never whether a column is loaded or drawn. See `packages/engine/src/core/worldRegion.ts`, `inPlayerBlock`. Unloaded zombies wait for Slice 4b catch-up without moving, so inside the block an unloaded zombie cannot newly enter a trap's cell; one already standing in it is still caught. See `packages/engine/src/core/actorSystem.ts`, `ActorSystemOptions`.

## Appliances

Appliance processes belong to block entities, not the character's hands or long
action. Inputs stay in ordinary pockets so cancellation and destruction need no
second item store. The charging owner uses inventory admission and splitting;
active ownership prevents withdrawal until stopped or complete. See
`packages/engine/src/core/batteryChargers.ts`, `BatteryChargers`, and `packages/engine/src/core/inventory.ts`,
`Inventory.plan`.

Settle old service before changing controls, wiring or ownership so a command
cannot rewrite past work. Rendering residency must not affect an initialized
process. Pause on loss of power; completion releases demand at its boundary,
not at the end of an absence. See `packages/engine/src/core/power.ts`, `PowerWork`, and
`docs/electricity.md`, "Solar and elapsed time".

Authored appliance identity must survive streaming and reload rather than depend
on whichever mesh is visible. See `packages/engine/src/core/sitePower.ts`, `SitePower`, and
`packages/engine/src/game/session.ts`, `createSessionPower`. Every power settlement, from a
scheduled tick or a control, updates charging cells in the same step, so power
and cell energy always share one boundary. A snapshot copies that boundary
without settling it, because settling would make saving change the run. See
`packages/engine/src/core/power.ts`, `PowerNetwork`; `packages/engine/src/core/batteryChargers.ts`,
`BatteryChargers`; and `packages/engine/src/core/saveState.ts`, `snapshotSession`.

Loading and collecting use ordinary handling so the same reach and ownership
checks apply at admission and completion. Starting and stopping do not occupy
hands; an opened inventory surface keeps machine diagnosis local without a
permanent HUD. See `packages/presentation/src/ui/chargerPanel.ts`, `chargerPanel`, and
`packages/engine/src/game/session.ts`, `chargerControl`.

Relocation and destruction settle before ownership changes, including pieces
that fall when their support moves, so reserved contents are neither lost nor
duplicated. A relocated charger loses its authored connection rather than carrying
service with it. See `packages/engine/src/core/furnitureMove.ts`, `FurnitureMover`, and
`packages/engine/src/core/batteryChargers.ts`, `BatteryChargers.beforeRemove`.
