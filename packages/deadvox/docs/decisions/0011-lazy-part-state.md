---
read_if:
  - you're designing assembly parts, their condition or their persistence
  - you're changing when inspecting or interacting with generated parts creates state
  - you're considering a shared lazy-state mechanism for parts and column supplies
---

# 11. Part state grows with changes, not exploration

**Status:** accepted design constraint; not a claim of implementation.

## Context

Instantiating every component of every discovered car or piece of furniture would
multiply save growth without adding player choices. The supply admission boundary is
`packages/engine/src/core/columnSupply.ts`, `createColumnSupply`, connected by
`packages/engine/src/game/session.ts`, `createSession`. Part generation must not repeat
that storage cost for untouched components. The precedent is cosmetic wear laid out from
item identity, `docs/vehicles.md`, "Wear follows the part"; it motivates repeatable
variation, not a separate source of simulation truth. That repeatability is visual only:
an item's id follows the order items are made in, so it seeds no simulation state.

## Decision

Part state is lazy: save size must grow with what the player changes, not with what
they have explored. An untouched assembly is its blueprint plus a seed. Compute each
part's condition from that seed; store a part only when a simulation action moves it
away from the computed state, through removal, fitting, replacement or damage. This
makes exploration cheap without losing the consequences of interaction.

A vehicle is stored whole while any of its parts differs from what its blueprint and
inputs build, or swings, and otherwise as its blueprint and inputs. Its parts depend on each
other's order, support and identity, so storing single parts would need merge rules that
could silently load a different car. Where a build has been carried to is one value of the
whole build, saved beside either form, so moving a car does not grow its parts' cost.

The lockstep contract in `0008-deterministic-world.md`, "Decision", requires:

- Derive a part's seed from its identity: world seed, assembly id and slot id. Never
  draw from a shared random stream on materialisation; peers can materialise in different
  orders without choosing different parts.
- Only a simulation event may materialise a part. Inspection, UI and condition reads
  must not write state, because different observations must not change snapshot hashes.
  Enforce a read side with no write path by type, rather than relying on review.
- Compute condition through the determinism math module, `packages/engine/src/math.ts`,
  so browser-dependent approximations cannot change simulation outcomes.

## Scope

Every assembly follows one condition rule: it has no independent condition beside
its parts. A structural housing is itself a part, not an exception that restores
assembly health. One rule keeps repair and failure tied to the same physical causes;
no second condition model remains permanently beside it.

Adoption is phased by kind. The plant and vehicles follow this rule; guns move when work next
touches their kind. A vehicle's work holds its part from Start, as a housing job does, so the
kinds that have moved share one job rule rather than temporary mixed semantics. The plant boundary belongs to `../holdout.md`,
"Supplies and progression". Lazy part constraints are engine-wide, not a plant-specific
persistence system, but do not require column supplies to move to difference-only
storage. That separate conversion must not silently expand P1.
