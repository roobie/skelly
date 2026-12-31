---
read_if:
  - you're changing solid fuel, a furniture heat source, a standing fire or how one is lit or put out
  - you're adding something that needs a fire to be burning, or that asks when it goes out
  - you're changing what consumes, moves or destroys what is in a firebox
---

# Heat

## Standing fires

A fire is state on the heat source's own piece, so it travels with the piece and needs no registry of places. A chunk
that is not drawn changes nothing. See `packages/engine/src/core/heat.ts`, `FireState`.

A fire runs on the game calendar and is settled lazily: the result depends only on the instant reached, never on how
many steps led there. Whoever plans over the firebox or destroys the piece settles first, so a unit that has already
started burning cannot also be taken out. See `packages/engine/src/core/inventory.ts`, `Inventory.settleStanding`. A
removal already in flight settles power alone, so a fire can't take the item being moved.

A unit of fuel is consumed whole when its burn starts, and the next queued unit follows without a gap. Putting a fire
out keeps what is left of the started unit and never gives the unit back.

`burnsOutAt` answers when a lit fire goes out if nothing changes. See `packages/engine/src/core/heat.ts`.

A heat source burns at one rate; what differs between fuels is the burn time of a unit. Burning is only an end use of
fuel: it produces nothing.

Lighting takes an igniter in hand under the same charge rule as lighting a light, and a refused lighting spends nothing.
See `packages/engine/src/core/heat.ts`, `igniterRefusal`.
