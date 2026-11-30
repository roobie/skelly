---
read_if:
  - you review corpse-owned clothing, pocket loot or carried-body presentation
---

# Dressed corpses look

Open `/?start-mod=skelly.deadvox.scenario.test-house.dressed-corpses-look#{debug:true,save:true}`.
The fixture grants maximum skills and starts beside the bodies; no setup or waiting is required.
See `layouts.jsonnet` and `starts.jsonnet` for staging.

1. Inspect the officer's vest, trousers and boots. Search the jacketed body next to it.
2. Loot its jacket through the ordinary inventory move. Check that the exposed base returns,
   including the back, and that the jacket retains its pocket loot.
3. Save, reload and Continue. Check the jacket and pocket loot still belong to the player,
   and the body remains without its jacket.
4. Empty both hands and carry the remaining dressed body. Turn and tip it, then put it down;
   the clothing must follow the body rather than remain on the floor.

Visible clothes are owned items rather than a second decorative uniform, so the same check
covers the promise made by the body's silhouette and the loot it yields.
