---
read_if:
  - you review the farmstead approaches or change Holdout's farmstead
---

# Holdout farmstead look

Open `/?start-mod=skelly.deadvox.scenario.holdout.farmstead-look#{debug:true,seed:73,freeze:true}`.

The rest of the land stays in play so the approach can be judged against the other destinations. This start always has
the farmstead; an ordinary run may not, see `packages/deadvox/docs/holdout.md`, "Large sites".
The open drive and the stalls should offer different ways across the yard without another prize to draw the
player in. See `packages/deadvox/mods/skelly.deadvox.scenario.holdout/holdout-farmstead.libsonnet`, `ask`, and
`packages/deadvox/mods/skelly.deadvox.scenario.holdout/farm-barns.ts`, `sites`.

A farm is fenced low in wood, not chain link, and its working yard is gravel, not grass. The wooden fence
and gate are the Holdout perimeter kit's wood variant,
`packages/deadvox/mods/skelly.deadvox.scenario.holdout/holdout-perimeter.libsonnet`, `woodFence`; the
gravel is a ground block, laid in the yard as a patch,
`packages/deadvox/mods/skelly.deadvox.scenario.holdout/farmstead.content.ts`, `farm_gravel_patch`.
