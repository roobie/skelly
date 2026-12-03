---
read_if:
  - you check or change how ramp slopes look in the terrain mesh
---

# Ramps look

Open the [start](/?start-mod=skelly.deadvox.scenario.ramps-look#{debug:true}). Its ground has slopes, drawn and walked, which other starts leave off.

The features face the player in two rows: grass terraces, a sand dune, a grass verge above an asphalt lane and a concrete plinth in front; a sand and grass bank and a pit beside a crater behind. Each one tries one rule of `packages/deadvox/docs/decisions/0013-ramps-over-voxel-steps.md`: where slopes meet and merge, whose colour a slope wears, which blocks keep square edges and where a fall into a hole stays a step.

The kit's sledgehammer digs soil and its grenades blast it, so holes made both ways can be checked beside the natural ones: a dug hole keeps its square edges, while a blasted one eases like natural ground.

The debug action that turns slopes on and off remeshes the terrain in place, so both looks and the debug overlay's triangle count compare from one spot; the difference in triangles is what the slopes cost. It turns them off for feet, shots, sight and picking too, so with slopes off the player climbs steps again and with them on walks the slope the view shows. The debug panel lists its key; see `packages/mods/skelly.controls/controls.jsonnet`, "debug.ramps-toggle".
