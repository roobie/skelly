---
read_if:
  - authoring or changing a processor furniture or a process recipe
  - changing how an unattended batch is fired, finished, abandoned or saved
  - changing what reaches, moves or destroys a fired chamber
---

# Processors

A processor is furniture that takes an exact charge, is fired, and finishes the batch by itself. Its
rules live in `packages/engine/src/core/processRules.ts`, which content validation enforces, and its
live transitions in `packages/engine/src/core/processors.ts`.

## Content

- **One chamber and nothing beside it.** The piece has one ordinary grid pocket that stockpiles nothing,
  and no other role over its contents or power. Nothing put elsewhere on the piece can then take the room
  the output needs, so output fit is proved once, at load.
- **Exact charge.** Each component is one item and count: the contents of the chamber name the recipe, and
  no two recipes of one processor share a charge.
- **Inert material in and out.** A charge is out of every ordinary walker's reach for the whole firing,
  so it may hold nothing, run on its own or change with time. An output is made with no world around it,
  however late the finish is noticed, so it is held to the same rule.
- **No hands.** A process takes no tool, workstation, heat or practice, and no hand-crafting path starts
  one. The validator reaches it only through the placed processor and a charged lighter
  (`packages/deadvox/docs/decisions/0017-static-capability-contract.md`, "Decision").

## Firing

- **The charge leaves the world, not the save.** Firing moves it into the piece's own keeping
  (`packages/engine/src/core/itemTree.ts`, `processRoots`): it still weighs and still owns its identities,
  but no plan, reach or container can name it. So no walker needs a rule for a fired chamber, only the
  common ownership checks.
- **The piece stays put.** Lifting, sliding, putting things in and every world job on the piece are refused
  until the batch is done: a save holds no piece with both a job and a firing. A ruin that finds no room for its drops leaves the piece standing and still firing;
  once ruined it cannot be fired anew. Destroying it takes an unfinished charge with it.
- **Stopping gives nothing back**, so firing is a commitment.

## Finishing

- **One instant.** The finish is a calendar instant fixed at Fire, so ticks, sleep, clock jumps and
  loading all reach the same result.
- **Settled before it matters.** Due batches finish before anything allocates an identity, writes a save,
  or asks a question whose answer the finished batch changes. They finish in order of their instants,
  so uids do not depend on when anybody looked. A copy of the world made to plan a command never finishes
  one.
- **A save holds no due batch**, and no finish further off than its recipe takes.

## The opened chamber

- **The warning is on the button.** Fire and Abort firing cannot be undone, and the cost cannot be seen
  beforehand, so each button states it on its own hover, focus and description
  (`packages/deadvox/INTERFACE.md`, "Text"). A second press would slow every batch for the same words.
- **Fire shows only for a known charge** lying in the chamber, judged as firing judges it. No completion is
  remembered, so the panel never reads a finished batch from what merely lies there.
- **Time is told only here.** The opened panel gives the exact time left; the world hint says only that
  the piece is firing.
- **Charges are discoverable at the piece**, as a chamber takes nothing by hand crafting: it lists the
  charges the character knows.
