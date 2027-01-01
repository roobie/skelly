---
read_if:
  - you're changing solid fuel, a furniture heat source, a standing fire or how one is lit or put out
  - you're adding something that needs a fire to be burning, or that asks when it goes out
  - you're changing what consumes, moves or destroys what is in a firebox
  - you're changing what a recipe that needs heat asks for, when its work moves or how the content check counts it
---

# Heat

## Standing fires

A fire is state on the heat source's own piece, so it travels with the piece and needs no registry of places. A chunk
that is not drawn changes nothing. See `packages/engine/src/core/heat.ts`, `FireState`.

A fire runs on the game calendar and is settled lazily: the result depends only on the instant reached, never on how
many steps led there. Whoever plans over the firebox or destroys the piece settles first, so a unit that has already
started burning cannot also be taken out. See `packages/engine/src/core/inventory.ts`, `Inventory.settleStanding`. A
removal already in flight settles power alone, so a fire can't take the item being moved. A planning copy never settles
a fire: it can finish no batch the fire feeds, and the command has settled the live one before copying it. A debug clock
jump runs no tick, so it settles as it lands; see `packages/engine/src/game/session.ts`, `jumpToCalendarGameSeconds`.

A unit of fuel is consumed whole when its burn starts, and the next queued unit follows without a gap. Putting a fire
out keeps what is left of the started unit and never gives the unit back.

`burnsOutAt` answers when a lit fire goes out if nothing changes. See `packages/engine/src/core/heat.ts`.

The fire in a processor's own firebox also drives its batch, so settling the fire is what moves the batch on. It stays
an ordinary fire for everything else, recipes within reach included; see `packages/deadvox/docs/processors.md`,
"Progress and finishing".

A heat source burns at one rate; what differs between fuels is the burn time of a unit. Burning is only an end use of
fuel: it produces nothing.

Lighting takes an igniter in hand under the same charge rule as lighting a light, and a refused lighting spends nothing.
See `packages/engine/src/core/heat.ts`, `igniterRefusal`.

## Heat for recipes

A recipe can ask for heat of a level, alongside whatever else it needs. Its work goes on only while a lit fire at least
that hot stands within the player's reach; a carried source doesn't count. Any one such fire serves, so the work depends
on no particular stove and goes on while any of them burns. A fire that goes out pauses the work with its materials and
progress kept, and the player continues it, as after a loss of power. Work that finishes as its fire or power ends is
done. See `packages/engine/src/core/schema/recipes.ts`, `RecipeSchema`, and `packages/engine/src/core/heat.ts`,
`heatInReach`. A refusal tells apart a fire that isn't lit, one that can't get hot enough and none in reach, as each has
its own remedy.

The power network's time moves such work, on a machine or by hand. A fire and a machine's power end at unrelated
instants, and two separate clocks could credit time that had only one of them. So the network ends an interval where the
fire goes out, served or not; a machine without heat asks for no power, and another consumer can have what it freed. See
`packages/engine/src/core/power.ts`, `PowerWork`, and `packages/engine/src/core/machineWork.ts`, `MachineWork`.

Heat is read as the work moves and never stored on the job. Work is credited with the pieces and fires as they stood, so
power is brought to now before a command acts on them, before a piece is moved or destroyed, and before a fire is
dropped as burnt out. A heat source gone between two ticks of the network would otherwise take the time it burned with
it. The periodic settling of fires leaves the network where it is while every fire burns on, so that looking at the
world, as a save does, does not move it. See `packages/engine/src/core/inventory.ts`, `Inventory.settleStanding`, and
`packages/engine/src/core/heat.ts`, `settleFires`.

The content check counts a recipe's heat as met only where a source that hot can be placed, fuelled with something it
takes and lit. A hot source with nothing to burn beside a burning low one meets nothing. See
`packages/engine/src/core/reachability/closure.ts`, `computeClosure`.
