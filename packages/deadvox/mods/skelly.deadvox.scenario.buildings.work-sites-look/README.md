---
read_if:
  - you review by eye the work sites a scenario scatters over open land
  - you add or change a work site and want to see it beside the others
---

# Work sites look

Open `/?start-mod=skelly.deadvox.scenario.buildings.work-sites-look#{debug:true}`.

Every work site stands on one walk at noon: a street per trade, each site's front on its
street, with a cross street down the west end joining them. The start is at the west end of
the first street, facing along it. The sites keep their occupants, so the walk is not safe.
See `layouts.jsonnet`.

Judge whether each site reads as its trade from the street before the door is opened, whether
the small, middle and large sites differ enough in bulk to tell apart at a distance, whether
each room has room to move and fight in, and whether what a site holds is worth what stands in
it. Sites that share a ground plan stand on different streets: judge whether their fittings
are enough to tell them apart inside.

Why the sites are drawn this way: `packages/deadvox/docs/building-pathway.md`,
"Worked example: work sites".
