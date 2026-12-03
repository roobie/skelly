---
read_if:
  - you check or change how ramp slopes look in the terrain mesh
---

# Ramps look

Open the [start](/?start-mod=skelly.deadvox.scenario.ramps-look#{debug:true}), and the [same start drawn as steps](/?start-mod=skelly.deadvox.scenario.ramps-look#{debug:true,ramps:false}) to compare.

The features face the player in two rows: grass terraces, a sand dune, a grass verge above an asphalt lane and a concrete plinth in front; a sand and grass bank and a pit beside a crater behind. Each one tries one rule of `packages/deadvox/docs/decisions/0013-ramps-over-voxel-steps.md`: where slopes meet and merge, whose colour a slope wears, which blocks keep square edges and where a fall into a hole stays a step. See `templates.jsonnet`.

The kit's sledgehammer digs soil and its grenades blast it, so holes made both ways can be checked beside the natural ones: a dug hole keeps its square edges, while a blasted one eases like natural ground.

The debug overlay's triangle count, read once with slopes and once with `ramps:false` from the same spot, is what the slopes cost the terrain mesh.
