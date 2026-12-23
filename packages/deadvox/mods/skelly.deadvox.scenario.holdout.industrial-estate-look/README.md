---
read_if:
  - you review Holdout's industrial estate or change its approaches or stock
---

# Holdout industrial estate look

Open `/?start-mod=skelly.deadvox.scenario.holdout.industrial-estate-look#{debug:true,seed:73}`.
Compare `map.html?start-mod=skelly.deadvox.scenario.holdout.industrial-estate-look&seed=73&layers=grid,rings,occupants`
with the sheets in the start kit. This start always has the estate; an ordinary run may not, see
`packages/deadvox/docs/holdout.md`, "Large sites". Waves stay off so the inspection can take as long
as it needs; local occupants stay on.

From the main gate, do the shutters draw the eye past the work yards? Try the personnel door and climb to the office.
Come back through the service gate: does the cut beside the works offer enough cover to choose it over the loading lane?

The estate should read as civilian trades sharing a freight court, not a third prize compound. It takes one cell and
leaves the armoury and laboratory in their own sites. The works keeps its sheet bearers empty so a visit adds chances
to find supplies without guaranteeing more sheet metal. See
`packages/deadvox/mods/skelly.deadvox.scenario.holdout/holdout-industrial-estate.libsonnet`, `ask`, and
`packages/deadvox/mods/skelly.deadvox.scenario.holdout/industrial-estate.content.ts`, `works`.
