---
read_if:
  - authoring or changing a processor furniture or a process recipe
  - changing how an unattended batch is fired, finished, abandoned or saved
  - changing what reaches, moves or destroys a fired chamber
---

# Processors

A processor is furniture that takes an exact charge, is fired, and finishes the batch by itself. Its
rules live in `packages/engine/src/core/processRules.ts`; content validation enforces them.

## Content

- **One chamber and nothing beside it.** The piece has one ordinary grid pocket that stockpiles nothing,
  and no other role over its contents or power. Nothing put elsewhere on the piece can then take the room
  the output needs, so output fit is proved once, at load.
- **Exact charge.** Each component is one item and count: the contents of the chamber name the recipe, and
  no two recipes of one processor share a charge.
- **Inert charge, lasting output.** A charge is out of every ordinary walker's reach for the whole firing,
  so it may hold nothing, run on its own or change with time. Outputs may not perish.
- **No hands.** A process takes no tool, workstation, heat or practice, and no hand-crafting path starts
  one. The validator reaches it only through the placed processor and a charged lighter
  (`packages/deadvox/docs/decisions/0017-static-capability-contract.md`, "Decision").
