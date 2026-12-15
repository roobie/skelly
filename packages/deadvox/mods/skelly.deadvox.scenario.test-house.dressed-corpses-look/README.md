---
read_if:
  - you stage or review authored corpse wardrobes, pocket loot or carried-body presentation
  - you change which production bodies the dressed corpses fixture uses
---

# Dressed corpses look

Open `/?start-mod=skelly.deadvox.scenario.test-house.dressed-corpses-look#{debug:true,save:true}`.
The fixture grants maximum skills and starts beside the bodies; no setup or waiting is required.
See `bodies.content.ts`, `fixtureIds`, for the production rows and `layouts.jsonnet` and `starts.content.ts` for staging.

1. Search the officer. Loot a visible garment through the ordinary inventory move;
   it must disappear from the body without changing the other garments.
2. Search the researcher. Loot the jacket and check that its pocket loot comes with it.
   The exposed base must return, including the back, without a decorative coat left behind.
3. Search the soldier. Loot the vest and check that the jacket remains underneath;
   then loot the helmet and check that the head is exposed.
4. Save, reload and Continue. Check that looted garments and their pocket loot still belong
   to the player, and that none return to their bodies.
5. Empty both hands and carry a body that still has clothing. Turn and tip it, then put it down;
   the remaining clothing must follow the body rather than remain on the floor.

Visible clothes are owned items rather than a second decorative uniform, so the same check
covers the promise made by the body's silhouette and the loot it yields.
