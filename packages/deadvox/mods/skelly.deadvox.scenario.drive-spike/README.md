---
read_if:
  - you try out or change the driving spike's test track
---

# Drive spike

Open the [start](/?start-mod=skelly.deadvox.scenario.drive-spike#{debug:true}).

The spike compares arcade and realistic driving on voxel ground. The ground is bare, gently noisy and free of doodads, and the start narrows the view, so the world loads quickly and repeatably. The track's ground features are the block-scale cases that tell the two driving models apart; see `layouts.jsonnet`, `tracks`, and `templates.jsonnet`. The cars, the start and the view radius are content in this pack, so a driving experiment changes none of them in code; see `starts.jsonnet`. The cars stand at the head of a straight long enough to pass 100 km/h and stop again, because what breaks at speed shows only there; beside its far half lies rough ground with low hills, to leave the road onto without slowing. See `layouts.jsonnet`, `straightEnd` and `roughHill`.

The drive spike's debug action cycles the terrain collider the car drives on between the surfaces listed in `packages/deadvox/src/debug/driveSpike/terrainSurfaces.ts`, `SURFACE_KINDS`, so the same track shows what each does to a wheel; see `packages/deadvox/docs/vehicle-feasibility.md`, "Drive spike physics world". The ramps surface is the game's own ramp surface, which eases a one-block rise only where the ground's blocks have a ramp length; see `packages/deadvox/docs/decisions/0013-ramps-over-voxel-steps.md`, "Decision". The lanes and their features are therefore dirt, so their steps ease where the spike drives them; see `layouts.jsonnet`, `lane`.

A drive can be recorded and replayed, so one run of the track can be tried again on another contact model or surface: while driving, the debug actions record a lap (`packages/mods/skelly.controls/controls.jsonnet`, "debug.drive-spike-record"), replay it from where it started (`packages/mods/skelly.controls/controls.jsonnet`, "debug.drive-spike-replay"), and save it to a file or load one back (`packages/mods/skelly.controls/controls.jsonnet`, "debug.drive-spike-save", and `packages/mods/skelly.controls/controls.jsonnet`, "debug.drive-spike-load"). The debug panel lists their keys, and a readout in the top corner shows how the car and the recorder stand; see `packages/deadvox/src/debug/driveSpike/index.ts`, `readout`. A saved lap replays headless on every model and surface; see `packages/deadvox/docs/vehicle-feasibility.md`, "Drive spike measurements".

The pad carries a mass-placement pair: two hatchbacks carrying one ballast weight, one in the engine bay and one in the boot, equal in mass and different in where it sits; see `vehicles.jsonnet`. It also carries the six-wheeled military cargo truck, so the contact models are tried on a heavy build with a tandem rear rather than only on a front and a rear pair; see `layouts.jsonnet`, `vehicles`. The contact models and what they found are in `packages/deadvox/docs/vehicle-feasibility.md`, "Drive spike contact models".
