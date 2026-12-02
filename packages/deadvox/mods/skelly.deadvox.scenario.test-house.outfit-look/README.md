---
read_if:
  - you review explicit actor outfit draws without enabling production kits
---

# Outfit draw fixture

[Open the fixture](/?start-mod=skelly.deadvox.scenario.test-house.outfit-look#{debug:true}).
Use a secure origin and add `save:true` to the hash for save/load checks.

The stationary neighbours exercise the explicit spawn, placed-building, population-area
and site-default sources, with a horde at its creation point; see `layouts.jsonnet`, `layouts`,
and `outfits.jsonnet`, `actorOutfits`. The existing debug aim readout exposes the saved outfit and owned item identities,
because baked clothes cannot communicate carried stock. The figures deliberately
retain baked clothes: this checks ownership, not crowd garment rendering.

Equipped death remains guarded pending #487's destination decision. Do not finish
these neighbours; the fixture is not a death/search rollout. See
`packages/deadvox/DESIGN.md`, "Equipment ownership".
