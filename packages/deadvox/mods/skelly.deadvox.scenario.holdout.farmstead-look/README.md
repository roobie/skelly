---
read_if:
  - you review the farmstead approaches or change the Holdout farmstead look
---

# Holdout farmstead look

Open `/?start-mod=skelly.deadvox.scenario.holdout.farmstead-look#{debug:true,seed:73,freeze:true}`.

The trial keeps the rest of the land in play so the approach can be judged against the other destinations.
The open drive and the stalls should offer different ways across the yard without another prize to draw the
player in. See `starts.content.ts`, `farm`, and `barns.ts`, `sites`.

A farm is fenced low in wood, not chain link, and its working yard is gravel, not grass. The wooden fence
and gate are the Holdout perimeter kit's wood variant, `packages/deadvox/mods/skelly.deadvox.scenario.holdout/holdout-perimeter.libsonnet`, `woodFence`; the
gravel is a ground block, laid in the yard as a patch, `templates.content.ts`, `farm_gravel_patch`.
