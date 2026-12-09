---
read_if:
  - you review by eye or by play Holdout's roads, their routes over the land, where they meet, or where they leave it
  - you change Holdout's road classes or the road router a roads ask runs
---

# Holdout roads look

Open `/?start-mod=skelly.deadvox.scenario.holdout.roads-look#{debug:true}`.

The fixture is the Holdout land at noon with no wave due. The player starts at the home with the regional map in a
pocket, and the worn 4x4 parked beside it has its tank filled, so the roads can be driven at once. See
`roads-look.jsonnet`.

Judge these by eye and by driving:
- whether the paved road reads as the one road through the land, and whether it leaves by two sides;
- whether the dirt roads to the home, the military complex and the research campus read as roads to those places,
  meeting the paved road or each other rather than ending in a field, and whether each reaches a gate;
- whether the tracks to some small destinations read as farm and works tracks, and whether the share of
  destinations they reach feels right;
- whether the roads climb as roads do, along the slopes rather than straight up them, and whether any stretch is too
  tilted across to drive;
- whether the roads read on the regional map as they do on the ground.

Tests prove every road stays clear of the compounds and stands on walkable ground. Open the map with
`map.html?site=holdout&seed=N` to see the roads over the land; reload with another seed to see them laid again. The
site map sweep names a seed whose roads left a destination unjoined.

The classes are content; see `packages/deadvox/mods/skelly.deadvox.scenario.holdout/holdout-roads.libsonnet` and
`packages/deadvox/docs/holdout.md`, "Roads".
