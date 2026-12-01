---
read_if:
  - you try out or change the driving spike's test track
---

# Drive spike

Open the [start](/?start-mod=skelly.deadvox.scenario.drive-spike#{debug:true}).

The spike compares arcade and realistic driving on voxel ground. The ground is bare, gently noisy and free of doodads, and the start narrows the view, so the world loads quickly and repeatably. The track's ground features are the block-scale cases that tell the two driving models apart; see `layouts.jsonnet`, `tracks`, and `templates.jsonnet`. The cars, the start and the view radius are content in this pack, so a driving experiment changes none of them in code; see `starts.jsonnet`.

The drive spike's debug action cycles the terrain collider the car drives on between the surfaces listed in `packages/deadvox/src/debug/driveSpike/index.ts`, `SURFACES`, so the same track shows what each does to a wheel; see `packages/deadvox/docs/vehicle-feasibility.md`, "Drive spike physics world". The ramps surface spreads each one-block rise over several cells of flat run-up, because a low car's bumper meets a one-cell wedge before its wheel does; the debug panel's ramp length pair tunes how many, from `packages/deadvox/src/debug/driveSpike/terrainSurfaces.ts`, `DEFAULT_RAMP_RUN_CELLS`.

The pad carries a mass-placement pair: two hatchbacks carrying one ballast weight, one in the engine bay and one in the boot, equal in mass and different in where it sits; see `vehicles.jsonnet`. The contact models and what they found are in `packages/deadvox/docs/vehicle-feasibility.md`, "Drive spike contact models".
