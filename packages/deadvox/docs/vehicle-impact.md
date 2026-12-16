---
read_if:
  - you change how a vehicle and a person on foot meet, or what the impact layer measures, records or hands back
  - you add a participant kind to the vehicle world, or a collider to a build, or run a build's running gear
  - you ask why a person is a dynamic proxy in the vehicle world, or why the engine still decides where a person may stand
  - you diagnose a person that a car passed through, a strike that was not recorded, or a car that handles differently near people
  - you change the replay harness's scenarios that carry a person
tags: [deadvox, vehicles, physics]
---

# Vehicle and person impact

The layer is `src/vehicleImpact/impactLayer.ts`, `ImpactLayer`; its pure rules are in `packages/engine/src/core`, the
`vehicleImpact*` modules. This page says why it is built the way it is. The design and its numbered decisions are the
issue it grew from, and the ADR is `docs/decisions/0017-vehicle-impact-layer.md`.

## Why a person is a dynamic proxy

A kinematic proxy would give a car no reaction, so a heavy car and a light one would shove a person alike. A dynamic
proxy with the person's content mass lets the solve give both sides an impulse, and mass then decides who slows whom.
The engine keeps locomotion, step-ups and where a body may stand; the proxy has no gravity and never sleeps, and each
step it is put back at the engine's place. The accepted place is the intended one plus the contact-induced
displacement, kept only while the engine would let the body stand there.

## Why strikes, shoves and crushes are told apart

A strike is the exchange measured over a short window of the first contact. Whatever pushes after that is a shove, a
press, a stop or a crush, and never adds to the strike, so a car that leans on a person for a second does not turn into
a heavier hit. Compression counts only when the solver reports opposing reactions, so a free hit never crushes and a
person held between a build and a wall the solver does not have still does: the engine's solid cells around the person
become fixed bodies for a re-solve.

## Why the joint fallback exists

When a correction would put the person somewhere the engine forbids, the layer cannot keep both the solve and the
engine's rule. It restores the builds to where they were, takes their velocity toward the person and lets the engine move
the person against the build's exact pieces, with no strike recorded for the pair. The build is the thing that yields, so
a person is never inside a wall.

## Why running gear is in the solve only near a person

Any extra collider on a car's body reorders the solver's contacts, and that changed how a car met a step on the replay
surfaces. A car with nobody near must drive exactly as it does without the layer, so `src/debug/driveSpike/carImpact.ts`,
`CarImpact`, adds the wheels' boxes only while `ImpactLayer.hasNeighbour` says a person is within reach, and the reach
counts the gear's boxes whether or not they are in the solve. Terrain and hulls have collision groups of their own
(`src/vehicleImpact/groups.ts`) because Rapier enables a pair when either collider's active types allow it.

## What the bench shows

- Mass decides the exchange: a build slows more against a heavy participant, which takes the smaller exchange.
- An unpowered heavy build keeps most of its speed through a crush; a light one loses nearly all of it.
- A car at road speed shoves a person every step at the cost of the person's mass, so it slows hard against a standing
  person; that cost belongs to the proxy being put back each step.

## Known gaps

- A child-sized participant struck at road speed is deflected sideways through the hull's footprint: its centre is
  inside the hull for steps before it clears. The swept penetration sweep in `test/vehicleImpactEnvelope.test.ts` marks
  those cells as expected failures, so a fix shows as an unexpected pass.
- The jointed contact model has no impact layer.
- The contact models' internal state is not part of a layer state, so a continuation from a fresh harness is only as good
  as the rigid bench.
- The cross-engine agreement of the person scenario is carried by the existing replay stage in
  `test/browser/vehicle-driving.mjs`, `runContactReplays`; it was not run for this change.
