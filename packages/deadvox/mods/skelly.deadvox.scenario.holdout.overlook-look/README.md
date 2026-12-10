---
read_if:
  - you review by eye or by play the shape of Holdout's land, its hills, ridges, valleys and water
  - you change Holdout's relief or how a composed site draws one
  - you review by eye or by play Holdout's land cover, its woods, fields, scrub, wetland and rock
---

# Holdout overlook look

Open `/?start-mod=skelly.deadvox.scenario.holdout.overlook-look#{debug:true}`.

The fixture is the Holdout land at noon with no wave due and the regional map in a
pocket. The start stands on the crest nearest any water, facing it, so the first view is
the relief and review time goes to walking it. See `overlook-look.jsonnet`.

Judge whether the land reads as rolling hills cut by a valley or two with a ridge line,
whether the relief feels moderate, whether every slope is a walk, and whether the ponds
and the lake sit in hollows rather than on the land. Walk down to the water and along a
valley floor. Reload with another seed to see whether the land differs enough; the whole
land of a seed reads at once on the review map's topographic view, see
`packages/deadvox/docs/review-map.md`.

The view also judges the land cover. Look for dense, mostly conifer forest on the high,
steep ground, broadleaf woodland on the lower slopes, thin scrub and heath on the
gentle high ground below the crests, sparse trees on the crests and by the water, and
open fields on the flat low land round the home and along the edge. On the review map,
`map.html?site=holdout&seed=N`, the woodland tone should follow the hills rather than
fixed shapes, and move between seeds.

The relief and the cover are content; see
`packages/deadvox/mods/skelly.deadvox.scenario.holdout/holdout-site.libsonnet`,
`packages/deadvox/docs/holdout.md`, "Relief", and `packages/deadvox/docs/holdout.md`, "Land cover".
