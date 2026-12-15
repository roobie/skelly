---
read_if:
  - you check that a resting corpse follows the ground and supports under it
  - you change when corpse figures are laid again, or what counts as a support of a lying body
---

# Resting corpses look

Open the [fixture](/?start-mod=skelly.deadvox.scenario.test-house.resting-corpses-look#{debug:true}).

At noon you face a row of four stations, each with one dressed human corpse: halfway down a grass slope, across stone steps, on top of a desk and on the roof of a hatchback. A corpse is drawn again only when something under it changes, so each support has to be taken away to see the body follow. Nothing in the kit digs: the debug build tools remove terrain, the sledgehammer shoves the desk, and the debug drive takes the hatchback away.

## Check

1. Each body lies on its support as it would on bare ground: along the slope, across the steps, flat on the desk and flat on the roof, without floating or sinking into it.
2. Slope: remove the grass under the body with the debug destroy tool. The body settles to the ground left under it.
3. Steps: remove the step it lies across. The body drops to the lower step.
4. Desk: shove the desk out from under the body with the sledgehammer. The body falls to the floor.
5. Hatchback: drive the hatchback away with the debug drive. The body falls to the ground where the roof was.
6. A body no support was taken from stays exactly where it was.
