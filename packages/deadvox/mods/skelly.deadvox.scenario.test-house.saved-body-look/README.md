---
read_if:
  - you review saved corpse placement, outer-torso picking, reload, budget eviction or rot
---

# Saved bodies look

Open the game with `?start-mod=skelly.deadvox.scenario.test-house.saved-body-look#{debug:true,save:true}`.
The link admits this debug fixture and enables saving for the reload check. The start
removes setup: skills are granted, subjects are calm and the revolver is ready.

For rot, start a fresh run and leave the nearby authored officer's equipment alone.
Its body must disappear and equipment with room must land on the ground; equipment
without room goes with the body. The
fixture's short content-owned lifetime makes this a check within a minute, not a
wait for production decay. Restart between the rot, placement/reload and eviction
checks so the short lifetime does not cut another check short.

The raised subjects are on stairs, a voxel slope and a table edge. Shoot their heads
for death, or their torsos for a downed body to finish. Walk alongside each fallen
body and aim at an outer visible torso voxel, not its engine centre: the hint and
marker must select that body. Search, take a garment and carried stock, save and
reload, and repeat the outer-voxel check. Reload intentionally changes the tumble
into a canonical prone pose; it must not change the engine place or the item trees.
The authored officer nearby must obey the same search and take contract.

The ground-level subjects provide further deaths for eviction. Check the raised
bodies before killing those reserves: budget eviction removes an old body and its
kit together, never leaving invisible searchable stock. The fixture owns its budget
in `bodies.jsonnet`, `inventory`; production tuning is untouched. See
`packages/deadvox/DESIGN.md`, "Dead humans", and `packages/deadvox/DESIGN.md`, "Equipment ownership".
