---
read_if:
  - you check that a resting corpse follows the ground and supports under it
  - you change when corpse figures are laid again, or what counts as a support of a lying body
---

# Resting corpses look

Open the [fixture](/?start-mod=skelly.deadvox.scenario.test-house.resting-corpses-look#{debug:true}).

At noon you face four dressed corpses lying east to west: halfway down a grass slope, across stone steps, on a desk and on the roof of a hatchback. A corpse is drawn again when what it lies on changes, so each support has to be taken away to see the body follow. The kit has no digging tool: use the debug build tools to remove terrain, the sledgehammer to shove the desk, and the debug drive to take the hatchback away. Your hands start empty and the sledgehammer is in the backpack: press Tab for the inventory, select the sledgehammer, press 1 to assign it to quickbar slot 1, close the inventory and press 1 to take it out. The grass slope falls one block in eight, so its tilt is gentle: judge the slope body against the flat desk and roof bodies, close up and from the side.

## Check

1. Each body lies on its support as it would on bare ground: along the slope, across the steps, flat on the desk and flat on the roof, without floating or sinking into it.
2. Remove the grass under the slope body. It settles to the ground left under it.
3. Remove the step under the stairs body. It drops to the lower step.
4. Shove the desk out from under its body. The body falls to the floor.
5. Drive the hatchback away. The body falls to the ground where the roof was.
6. A body whose support was not touched stays exactly where it was.
