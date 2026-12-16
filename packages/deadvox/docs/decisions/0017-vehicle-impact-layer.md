---
read_if:
  - you decide how a driven vehicle and a person on foot exchange momentum
  - you propose a kinematic body, a sensor or an engine-only collision for a person near a vehicle
  - you ask why a participant is solved in the vehicle world and handed back to the engine
tags: [deadvox, adr, vehicles, physics]
---

# 17. Vehicle impact: a dynamic proxy in the vehicle world, handed back to the engine

**Status:** accepted for the bench; the contact models carry it behind a debug option until the integration slice.

## Context

A person on foot is moved by the engine's own rules, and a vehicle by Rapier. They must meet with consequences on both
sides: the car slows by what the person weighs, the person is hit by what the car carries, and neither passes through the
other or through a wall the engine knows and the solver does not.

## Decision

Each person near a vehicle gets a dynamic proxy with the person's content mass in the vehicle world for the step. The
solve gives the contact its impulses; the layer reads them, measures a strike over a short window, and hands the person
back to the engine at a place the engine accepts. Where the engine would refuse the place, the layer re-solves with the
engine's solid cells as fixed bodies, and past its bound restores the builds and lets the engine move the person against
the build's exact pieces.

## Consequences

- A heavy build is barely slowed and a light one is, as it should be.
- A person pinned by engine geometry is crushed under a build that presses, with or without the solver having the wall.
- Running gear and any other extra collider on a car's body changes how the solver orders its contacts, so the gear is in
  the solve only near a person.
- Soft CCD on bodies near a person, a travel ceiling enforced at acceptance and a struck body's slide to rest keep a
  person out of a hull across the envelope. Compressing several people at once is refused; both are in
  `packages/deadvox/docs/vehicle-impact.md`, "Known gaps".

## Alternatives

A kinematic proxy gives no reaction and made mass irrelevant. A sensor sees contact without exchanging momentum. Moving
the person by the engine alone and treating the car as a wall gives the person no mass and the car no cost.
