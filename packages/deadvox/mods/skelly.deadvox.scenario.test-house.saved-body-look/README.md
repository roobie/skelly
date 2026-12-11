---
read_if:
  - you review saved corpse placement, outer-torso picking, reload, budget eviction or rot
  - you need to distinguish the rot look shortcut from production timing
---

# Saved bodies look

Open the game with `?start-mod=skelly.deadvox.scenario.test-house.saved-body-look#{debug:true,save:true}`.
The link admits this debug fixture and enables saving for the reload check. The start
removes setup: skills are granted, subjects are calm and the revolver is ready.

Production rot takes days, not minutes. This fixture deliberately shortens the
lifetime only for the look: its quick disappearance is not game timing.

For rot, start a fresh run and leave the nearby authored officer's equipment alone.
After inspecting the body, use the debug hour-skip action to advance the ordinary
simulation without waiting out even the look's shortened lifetime. Its body must
disappear and equipment with room must land on the ground; equipment without room
goes with the body. Restart between rot, placement/reload and eviction checks so
the look shortcut does not cut another check short. See
`packages/mods/skelly.controls/controls.jsonnet`, "debug.skip-hour".

The raised subjects are on stairs, a voxel slope and a table edge. Shoot their heads
for death, or their torsos for a downed body to finish. Walk alongside each fallen
body and aim at an outer visible torso voxel, not its engine centre: the hint and
marker must select that body. Search, take a garment and carried stock, save and
reload, and repeat the outer-voxel check. Reload intentionally changes the tumble
into a canonical prone pose; it must not change the engine place or the item trees.
The authored officer nearby must obey the same search and take contract.

The ground-level subjects provide further deaths for eviction. Check the raised
bodies before killing those reserves: budget eviction rots the oldest body at once,
so its kit drops to the ground as rot's does and no invisible searchable stock remains. The fixture owns its budget
in `bodies.jsonnet`, `inventory`; production tuning is untouched. See
`packages/deadvox/DESIGN.md`, "Dead humans", and `packages/deadvox/DESIGN.md`, "Equipment ownership".
