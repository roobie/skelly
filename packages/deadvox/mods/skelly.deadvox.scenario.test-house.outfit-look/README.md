---
read_if:
  - you review explicit actor outfit draws without enabling production kits
  - you check that an outfitted actor's body keeps its kit to search
---

# Outfit draw fixture

[Open the fixture](/?start-mod=skelly.deadvox.scenario.test-house.outfit-look#{debug:true}).
Use a secure origin and add `save:true` to the hash for save/load checks.

The stationary neighbours exercise the explicit spawn, placed-building, population-area
and site-default sources, with a moving horde nearby; see `layouts.jsonnet`, `layouts`,
and `outfits.jsonnet`, `actorOutfits`. Each source gives its own outfit, so the readout
names the source that won; the explicit spawn stands inside the placed building to show
it wins there. The existing debug aim readout exposes the saved outfit and owned item
identities, because baked clothes cannot communicate carried stock. The figures
deliberately retain baked clothes: this checks ownership, not crowd garment rendering.

An outfitted body keeps the tree its actor carried, so killing and searching the
neighbours checks that ownership survives death. The tester starts with a loaded shotgun
and maximum skills so the check costs no setup. See `packages/deadvox/DESIGN.md`,
"Equipment ownership".
