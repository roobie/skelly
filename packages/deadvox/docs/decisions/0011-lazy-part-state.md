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
that storage cost for untouched components. The precedent is cosmetic wear seeded by
vehicle and fitting identity, `docs/vehicles.md`, "Seeded wear"; it motivates repeatable
variation, not a separate source of simulation truth.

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

Adoption is phased by kind. P1 implements the plant; guns move when work next touches
their kind. Vehicles move with #1949, together with the vehicle producer for the Work on
screen and the retirement of vehicle inspection into it, because that is when Start's
promise for a vehicle is settled: vehicle work holds its part from Start, as a housing
job does. Moving them together puts the screen, the job rule and lazy state under one
ruling. This keeps the playable slice small without making temporary mixed semantics a
permanent design. The plant boundary belongs to `../holdout.md`,
"Supplies and progression". Lazy part constraints are engine-wide, not a plant-specific
persistence system, but do not require column supplies to move to difference-only
storage. That separate conversion must not silently expand P1.
