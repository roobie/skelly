---
read_if:
  - you're choosing or upgrading the physics build for driving or ragdolls
  - you're asking why parked vehicle collision uses engine convex queries rather than Rapier
  - you're migrating ragdolls off npm Rapier or changing physics initialization and binary identity
  - you're checking which physics evidence remains necessary after engine selection
tags: [deadvox, adr, physics, vehicles, rapier, determinism]
---

# 9. One pinned Rapier f64 build

**Status:** accepted.

## Context

The simulation computes in doubles and must agree across browsers under [ADR 0008](0008-deterministic-world.md). The npm Rapier build computes in single precision. Maintaining different physics builds for driving and ragdolls would give the game separate binary identities, initialization paths and API versions.

## Decision

Use the project-owned deterministic Rapier f64 WASM build for driving and ragdolls. There is one Rapier build in the game, not a separate engine or precision for each consumer. Parked collision does not use Rapier: it uses the engine's own convex queries, so a standing vehicle needs no physics world and its answers stay exact on the same doubles as the rest of the simulation. The pinned f64 build remains the choice for every consumer that does use Rapier.

Migrate ragdolls to that build and remove npm Rapier when they move. This is a migration obligation, not a claim that the existing ragdoll consumer has already moved. Sharing the build does not turn presentation-only corpse motion into authoritative simulation or require parked vehicles to pay continuous driving cost.

Pin the f64 supply. Upgrade only on maintainer demand, under `AGENTS.md`, "Dependency age"; do not automatically follow upstream releases. The reproducible supply owner is `tools/rapier-f64/build.py`, `main`, with dependency pins in `tools/rapier-f64/Cargo.toml`. The age rule limits exposure to fresh releases, and explicit demand keeps a physics upgrade from silently changing results and binary identity.

## Consequences

One binary identity, one initialization path and one API version serve the physics consumers. Project ownership covers the double-precision bindings and reproducible supply rather than a fork of the upstream solver. The supply is reached only through the core seam (`src/core/rapier.ts`, `awaitRapier`); the simulation fingerprint hashes its WASM bytes, bindings and provenance, and rejects a vendor import by any other module, so unaccounted Rapier cannot enter simulation identity.

Engine selection does not prove a complete driving implementation. Collision-work bounds, save/replay continuation, unattended motion and integration with position-driven residency still require evidence under [ADR 0008](0008-deterministic-world.md). The sphere probes establish only the narrow findings in `docs/vehicle-feasibility.md`, "Driving probes"; they do not establish wheels, steering, rollover or mass-placement handling.
