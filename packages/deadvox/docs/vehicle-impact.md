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

The fallback also owns the rule that no part of a build ends a step inside a person by more than the solver's
allowance. An accepted place can pass the engine's legality and still sit in a build: a slow build pressing a person
against a wall only the engine knows advances a little every step, each miss under the allowance, while the proxy is put
back every step, so the overlap would grow unseen. Every accepted place is therefore checked against each build's boxes
as they moved over the step (`packages/engine/src/core/vehicleImpactLegality.ts`, `sinksInto`), which measures the true
depth of overlap and follows the box's turn at a constant rate as well as its travel, and a sink takes the fallback. The
path is sampled at a small share of the allowance, so an instant between samples is deeper than the nearest sample by
only a small share of it. A path too long to sample within the budget is counted as a sink, because only a host that
moved a fitting far past what a step may carry produces one. Fittings a host moves within a build are put back where
they began the step, because the host moves them outside the solve and a held build with a fitting that kept going
would still reach the person.

A body no restraint holds that the solve compresses past its tolerance is not counted as sunk: its compression applies
at once and retires it that step, so its sinking is the crush, and refusing it would make a person against a wall
unkillable. A restrained body's compression waits for its strike windows' decision, so retiring it that step is not
guaranteed, and its sinking is held out like any other. While a build is frozen it blocks the engine's own move of a
person, since the engine does not yet count a build that moved this step as standing; which builds are frozen is part of the saved state,
so a continuation walks a person into them as the run it came from.

## Why running gear is in the solve only near a person

Any extra collider on a car's body reorders the solver's contacts, and that changed how a car met a step on the replay
surfaces. A car with nobody near must drive exactly as it does without the layer, so `src/debug/driveSpike/carImpact.ts`,
`CarImpact`, adds the wheels' boxes only while `ImpactLayer.isActive` says the reach decision put the car in a component
with a person. Terrain and hulls have collision groups of their own (`src/vehicleImpact/groups.ts`) because Rapier
enables a pair when either collider's active types allow it.

## Why reach is a pure decision and the ceiling is checked at acceptance

Which bodies are in the solve is a function of the bodies as the step begins (`packages/engine/src/core/vehicleImpactReach.ts`,
`reachComponents`), with no memory: near, far and near again then give the same answer, a save changes nothing, and a
re-solve reuses the step's decision. Only a component with a person gets soft CCD, so a lone car drives bit-identically.
Speed is not predicted but enforced: a step that leaves a body or its path past the travel ceiling is rejected before it
is accepted and takes the joint fallback, so the reach radius, which assumes the ceiling, can never be outrun.

A build the decision selects is also held to the build bound, half the ceiling, its linear and angular velocity scaled
together: the soft CCD prediction covers a body only up to that bound, so a faster build near a person would be let
through instead of slowed. A build with nobody near is never held, so a lone car is untouched.

Soft CCD rather than hard CCD, because the solver predicts contact from a body's own velocity at the start of the
step. A body launched at rest beside a wall has no contact with it, however hard a build pushes it in that same solve;
the layer relaunches such a body with the velocity the solve gave it, so the second solve sees the wall coming.

## Why a struck body slides to rest on a carried velocity

The engine owns ground friction, so a proxy has friction 0 with the minimum combine rule: solver friction on a carried
proxy halved its displacement on a substep. The velocity a solve gave a person, less their own locomotion, is carried
into the next step's intent and decays by a content ground deceleration no weaker than `MIN_GROUND_DECELERATION`
(`packages/engine/src/core/vehicleImpactCarry.ts`). A sliding body is itself a seed of the reach decision, so it stays in
the solve until it rests, through bystanders, walls and a save.

## Why compression reads one person and refuses groups

Opposition is the pairwise measure over outside sources, never participants, and never along a net axis, so a bumper's
several contact points count as one push and a squeeze at an angle reads smoothly smaller
(`packages/engine/src/core/vehicleImpactPressure.ts`). Compressing more than one person at once is not modelled: a
touching group that a build pushes, and in which either the members' own reading or the group's summed reading finds
compression, is refused before acceptance and takes the joint fallback, which also closes the strike windows open on it.
Both readings are needed because summing across people can cancel a real squeeze and a member's own reading misses a
squeeze passed through another person.

## Why the envelope sweep probes the end pose and the swept path

A person's centre staying outside the hull is not enough: an accepted pose whose body overlaps a build by more than the
solver's allowance, or a path that carried a thin body through a hull between two clear poses, is a missed contact. The
sweep in `test/vehicleImpactEnvelope.test.ts` checks both (`test/sweptPenetration.ts`). Its yaw rates stop at the edge
of what the layer keeps clear: a hatchback spun faster than that sinks a grown person past the allowance.

## What the bench shows

- Mass decides the exchange: a build slows more against a heavy participant, which takes the smaller exchange.
- An unpowered heavy build keeps most of its speed through a crush; a light one loses nearly all of it.
- A car at road speed ploughs through a person, who then slides to rest.

## Known gaps

- Pressure is read for one person; groups are refused rather than compressed.
- The jointed contact model has no impact layer.
- A layer state does not carry the solver. The bench continues exactly, decisions and numbers, because it also saves the
  whole Rapier world (`ImpactBench.snapshot`, `resume`) and binds the layer's builds, proxies and holds back to the
  restored bodies by handle. A harness that restores only a layer state starts a solver without the contacts the
  last step left, and on a squeeze against a wall that changes the outcome: a trap releases on another step and a
  crush can fail to happen at all. The bench shows exact continuation on the squeeze, rolling-window and weak-and-strong
  fixtures in `test/vehicleImpactContinuation.test.ts`; no other contact is shown to continue exactly this way.
- The game's save has no solver world, so a save taken with a person in contact with a build cannot continue exactly
  there; it needs the world saved with the layer state, through `packages/engine/src/core/saveState.ts` and
  `saveFormat.ts`, with the binary identity, validation and size bounds a save needs.
- When a person is pressed into another against a wall, the fallback takes only the people the refusal names, so a
  build touching only the first is not held: the refusal reads compression, and a person nothing compresses is not a
  reason to reject the solve.
- Participants are added to the layer by the bench alone; its `walk` stands in for the engine's move of a person each
  tick.
- The cross-engine agreement of the person scenario is carried by the replay stage in
  `test/browser/vehicle-driving.mjs`, `runContactReplays`.
