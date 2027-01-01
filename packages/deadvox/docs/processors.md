---
read_if:
  - authoring or changing a processor furniture or a process recipe
  - changing how a batch is fired, paused, finished, abandoned or saved
  - changing what reaches, moves or destroys a fired chamber or its firebox
---

# Processors

A processor is furniture that takes an exact charge, is fired, and finishes the batch without further
work. Its rules live in `packages/engine/src/core/processRules.ts`, which content validation enforces,
and its live transitions in `packages/engine/src/core/processors.ts`.

There are two kinds, told apart by whether the piece is also a heat source:

- **Self-burning:** the charge is its own fire, so a batch takes a fixed stretch of calendar time.
- **Fed:** the piece's own firebox drives the batch, which goes forward only while that fire burns.

## Content

- **A chamber, and for a fed processor a firebox.** Each is an ordinary grid pocket that stockpiles
  nothing, and the piece has no other role over its contents or power. Nothing put elsewhere on the piece
  can then take the room the output needs, so output fit is proved once, at load. A fed processor names
  both pockets, so the player can tell them apart, and caps neither through a limit on the whole
  container, which fuel would use up and leave no room for the output.
- **Exact charge.** Each component is one item and count: the contents of the chamber name the recipe, and
  no two recipes of one processor share a charge.
- **Inert material in and out.** A charge is out of every ordinary walker's reach for the whole firing,
  so it may hold nothing, run on its own or change with time. An output is made with no world around it,
  however late the finish is noticed, so it is held to the same rule. A vessel is therefore never taken
  or given by a processor: one of fired clay is a hand recipe made over a heat source.
- **Heat from its own firebox only.** A fed recipe states a level its processor's heat source reaches; a
  self-burning one states none. A stove beside the piece never counts.
- **No hands.** A process takes no tool, workstation or practice, and no hand-crafting path starts one.
  The validator reaches it only through the placed processor, fuel its firebox burns where it has one, and
  a charged lighter (`packages/deadvox/docs/decisions/0017-static-capability-contract.md`, "Decision").

## Firing

- **The charge leaves the world, not the save.** Firing moves it into the piece's own keeping
  (`packages/engine/src/core/itemTree.ts`, `processRoots`): it still weighs and still owns its identities,
  but no plan, reach or container can name it. So no walker needs a rule for a fired chamber, only the
  common ownership checks.
- **The piece stays put and its chamber shut.** Lifting, sliding, putting things in the chamber and every
  world job on the piece are refused until the batch is done: a save holds no piece with both a job and a
  firing. A ruin that finds no room for its drops leaves the piece standing and still firing; once ruined
  it cannot be fired anew. Destroying it takes an unfinished charge with it.
- **A fed batch is fired on a lit firebox.** Lighting is already the firebox's own control, so asking for
  it first leaves no dead end, and one control lights it the first time and after it burns out.
- **The firebox keeps its own rules.** Fuel goes in and out, and the fire is lit and put out, as on a
  stove, whether a batch waits on it or not (`packages/deadvox/docs/heat.md`).
- **Stopping gives nothing back**, so firing is a commitment.

## Progress and finishing

- **Self-burning: one instant** fixed at Fire, so ticks, sleep, clock jumps and loading all reach the same
  result.
- **Fed: lit time.** A batch keeps what it still needs, and settling the fire takes off exactly what
  burned, however long the step. Nothing is lost while the fire is out, so a paused batch waits as it is.
  Once burned through, it has an instant like any other.
- **Finishing leaves the fire burning.** The fire and the batch are separate states.
- **Settled before it matters.** Due batches finish before anything allocates an identity, writes a save,
  or asks a question whose answer the finished batch changes. Both kinds finish together in order of
  their instants, so uids do not depend on when anybody looked. A copy of the world made to plan a command
  never finishes one.
- **A save holds no due batch**, and no batch with more time to go than its recipe takes.

## The opened processor

- **The warning is on the button.** Fire and Abort firing cannot be undone, and the cost cannot be seen
  beforehand, so each button states it on its own hover, focus and description
  (`packages/deadvox/INTERFACE.md`, "Text"). A second press would slow every batch for the same words.
- **Fire shows only for a known charge** lying in the chamber, judged as firing judges it. No completion is
  remembered, so the panel never reads a finished batch from what merely lies there.
- **The fire is worked as a stove's is**, and a fed processor says its chamber is shut while the firebox
  beside it still opens.
- **Time is told only here.** The opened panel gives the exact time left, which for a fed batch is time of
  burning; the world hint says only that the piece is firing or paused.
- **Charges are discoverable at the piece**, as a chamber takes nothing by hand crafting: it lists the
  charges the character knows.
