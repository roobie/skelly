---
read_if:
  - you're changing persistent simulation state, save identity or restore guarantees
  - you change how a save or replay resolves the selected start
  - you're changing owner participation or distinguishing an omitted member from an added definition
  - you're changing the save envelope, required item history or deciding whether its schema number changes
  - you're changing how a save record is compressed or which size its caps bound
  - you're changing when the game autosaves
  - you're changing character death fences, successor saving or dead-world admission
  - you're changing what the title page offers when a save cannot be used
  - you're distinguishing unreadable storage from refused or corrupt worlds
  - you're changing world selection, save recency or replacement cleanup
  - you're changing optional world names, their creation-field grouping or the facts identifying saved worlds
  - you're adding or removing a scheduler system, or replacing the known scheduler id list
  - you're deciding what happens to a save whose mod state no longer matches its mod
  - you're changing what a restored world does when the running day length differs
tags: [deadvox, adr, saves, persistence, determinism]
---

# 2. Save the simulation, not the runtime

[[THIS is_grounded_by: ../../DESIGN.md]]

**Status:** accepted.

## Decision

A save is an exact snapshot of one world and its bound character. Compare simulation fingerprint, save envelope schema, deterministic generator versions and content identity before resolving saved references through content. Content identity covers the evaluated content, not its pack sources; see [ADR 0008](0008-deterministic-world.md). The snapshot is the save's truth; a replay log beside it stays bounded. A Git revision is diagnostic, not identity. Exactness lets a restored scheduler, random stream and action continue as if save and load had not changed the simulation. A changed column is saved whole and installed instead of generated, so no saved edit is applied over regenerated terrain; generator identity protects the untouched terrain that regenerates and its seams against saved columns.

The world owns its selected start as well as its site. The same admitted packs can supply several starts on one site, with different placement and reentry rules. Inferring the start from the site or the launching page could silently regenerate a different world. Resolve the saved row and require site agreement before building terrain; see `packages/engine/src/core/saveFormat.ts`, `SaveWorldOptions`, and `packages/engine/src/game/config.ts`, `restoreConfig`.

Bump `SAVE_SCHEMA_VERSION` when the save envelope or a required owner-state contract changes. The version gives a named format refusal before resolving content, rather than treating missing owner history as state that can be reconstructed. Food exposure in particular cannot be inferred from provenance once storage environments can differ. See `packages/engine/src/core/saveFormat.ts`, `Envelope` and `decodeSave`, and `packages/engine/src/core/items.ts`, `ItemState`. The simulation fingerprint also protects payload shape and validation because `packages/engine/src/core/saveFormat.ts` is a simulation entry (`tools/simulationFingerprint.ts`, `SIMULATION_ENTRIES`). Simulation-rule and content-only changes need no schema bump: the fingerprint and content identity cover them. Concurrent version changes follow `docs/PROCESS.md`, "Save envelope version".

The save is one compressed record. Players place, and take apart for resources, a great many blocks and pieces, so saved state grows with play; compression keeps that cheap to store and write, and one record keeps each commit atomic. The checksum, the canonical check and the payload cap apply to the uncompressed envelope, so save identity never depends on a browser's compressor output. The payload cap bounds the decompressed size, and a bound derived from it is enforced while inflating, so a small record cannot expand without limit; the storage cap bounds the compressed record. See `packages/engine/src/core/saveFormat.ts`, `encodeSave` and `decodeSave`, and `packages/engine/src/game/saveStorageRecord.ts`, `SAVE_RECORD_MAX_BYTES`.

Bump `INPUT_REPLAY_SCHEMA_VERSION` only when a field of `packages/engine/src/game/inputReplay.ts`, `ReplayWire`, other than `startSave` changes, because those fields are parsed before the starting save's identity is checked. That starting save's ordinary checks then refuse a replay whose simulation or content differs, so a simulation change needs no replay bump.

Change a generator's id in `defaultVersion` when its output for the same seed and options changes. The fingerprint refuses that change too, but the id is the part of identity that says saved columns now border other terrain, and a refusal names it.

Persist every future-affecting owner state with the change that introduces it. A save must distinguish a missing participant from a definition that never participated: the pack list cannot reconstruct the old effective registry. Each owner keeps its own participation contract beside its state. Missing participants refuse; absent optional members stay absent, without defaults. Timing anchors and delayed eligibility are history, not definitions: rebuilding them from running content can replay elapsed time or lose an admitted arrival. See `packages/engine/src/core/character.ts`, `CharacterState`, `packages/engine/src/core/actorState.ts`, `ActorState`, `packages/engine/src/core/scheduler.ts`, `SchedulerState`, `packages/engine/src/core/scenarioRun.ts`, `ScenarioRunState`, and `packages/engine/src/core/actorSpawns.ts`, `ActorSpawnEligibility`.

Supply history must survive even where terrain and contents never changed: absence of a terrain delta is not permission to supply the land again. See `packages/engine/src/core/saveState.ts`, `snapshotSession`.

Entity projections must make every future-affecting field's save decision explicit; see `packages/engine/src/core/actorState.ts`, `projectSnapshot`. Keep input, rendering and external playback out of the snapshot. Debug toggles are not saved, while world changes made with them are. Presentation changes preserve save identity only when their modules remain outside the simulation dependency graph; gameplay rules remain fingerprinted.

A saved scheduler system id that no registered system has is a reference that does not resolve, so `decodeSave` refuses it as an incompatible save the controller leaves untouched, not later as a crash in `packages/engine/src/core/scheduler.ts`, `Scheduler.restoreState`. The ids it accepts are `packages/engine/src/core/schedulerIds.ts`, `KNOWN_SCHEDULER_IDS`. `test/saveSchedulerIds.test.ts` fails when a registered system is missing from that list, so a new system cannot be left out silently.

Write snapshots through crash-safe A/B records. Disk work is asynchronous; a failed write leaves the previous valid record available. Serialization alone cannot protect progress: a stale tab must never overwrite a generation it did not load or acknowledge. Each session therefore names its observed base; a conflict stops its saves while retaining live state for export and offering reload. An unacknowledged commit requires a rescan, not an assumed failure or a new generation: a deadline and a worker failure can both lose an acknowledgement after bytes land. A request that never sent a commit leaves no such uncertain write and remains retryable. Backend collections are independent, so a worker restart must not redirect a live session's writes into another backend. See `packages/engine/src/game/saveStorageProtocol.ts`, `commitSavePayload`, and `packages/presentation/src/ui/saveController.ts`, `flush`.

A back/forward-cache transition does not require another save: a frozen page can hold the origin lock, so the last committed generation remains the recovery point. These safeguards reduce corruption risk but are not backups.

Each world owns its storage place, independent of its mods, so starting a different world never overwrites an earlier world's generations. Continue selects the compatible world with the newest successful commit, not the world's generation count, load time or a remembered preference: the default needs no separate selection preference. Other worlds remain explicitly selectable. Discovery retains metadata rather than every world's payload, so saved world count does not multiply the payload memory needed for a choice. An unreadable store is not evidence of corrupt bytes, so discovery failures must remain distinct from world refusals. A handoff names the selected world and observed generation; a changed generation returns to choice rather than entering another world. Delayed validation and clicks belong only to their original selection, so they cannot affect a different world's choice. See `packages/presentation/src/ui/saveController.ts`, `discoverSaves`, `inspectWorld`, `prepare` and `continueWorld`, and `packages/presentation/src/worker/save.worker.ts`, `commitRequest`.

World naming is optional so starting need not cost another decision. A blank name falls back to game day and last-save time rather than a seed-derived code: those facts usually distinguish worlds and read naturally in a replacement question, without a debug-looking identifier. Facts remain beneath every world, including named worlds, so duplicate names need not be rejected and players need not invent unique names. Trimming and a content-owned length cap are sufficient name rules. The name belongs to the world, not the character or its storage address, so continuing preserves it without affecting admission or recency. The naming field belongs inside the new-world group: grouping it with character creation distinguishes naming the replacement from renaming the selected save. It needs a label, not a placeholder, because a world not yet saved has no fallback facts to show and screen readers need an accessible name. Start over takes the new world's name from that same field without renaming the old world. See `packages/presentation/src/ui/saveController.ts`, `worldChoiceLabel`, `launchNewWorld` and `bindSession`, and `packages/engine/src/core/saveFormat.ts`, `makeWirePayload` and `restoreWirePayload`.

Start over means replace, with confirmation, but the only valid world must survive generation, encoding, quota and write failures. Retirement therefore waits for the replacement's first durable commit. The committed record owns the cleanup intent so a crash cannot lose the cleanup obligation. Cleanup is idempotent and generation guarded: another session's progress is not consent to delete that changed world. A cleanup conflict preserves the victim for recovery without stopping the replacement's saves: the replacement commit succeeded, and only the victim changed. Abandon that retirement request so later saves do not keep trying to delete the changed world. See `packages/presentation/src/ui/saveController.ts`, `launchNewWorld` and `flush`, and `packages/presentation/src/worker/save.worker.ts`, `retireRequest`.

An unusable save must neither strand the player nor be lost silently. Starting fresh preserves it as evidence, in a different storage place, because an unusable save is the best record of the bug that made it. Old-format physical records remain outside play discovery and can be exported without decoding an old format. Repair and migration stay out of scope (#1023). See `packages/presentation/src/ui/saveController.ts`, `startFresh`, and `packages/presentation/src/presentation/saveStorage.ts`, `readPreserved`.

Death ends the character, not the world: death alone must not make a durably saved world unreachable. Continue resumes a living bound character; a dead bound character's checkpoint instead admits a new character at the default spawn, never controlling or healing the dead one. The title action distinguishes those entries. Reuse the same restore and reentry owners rather than a separate dead-world loader, because compatibility and failure handling must not diverge. This admission also fits a shared world, where a dead player makes a new character while the world continues. See `packages/deadvox/DESIGN.md`, "Character". The entry owners are `packages/presentation/src/presentation/play.ts`, `beginReentry` and `advanceReentry`, and `packages/engine/src/game/session.ts`, `replaceControlledCharacter`.

Each death checkpoints, and each successor's play saves normally in the same world. Death fences belong to characters, not the world: preserve predecessor fences through reentry so queued captures cannot resurrect them. Within the page the fence holds without the marker, because browser preferences can block the marker while the death checkpoint still commits. A character's entry time is saved with it, so a restored successor's survival counts from its own entry, not the world's start; see `packages/engine/src/core/sim.ts`, `enteredAt`. A synchronous death marker without its matching durable checkpoint still refuses an older alive save. Closing before a successor's first successful save can lose that attempt, but leaves the death checkpoint open for another entry. Whole-world retirement removes its marker only after acknowledged cleanup; unrelated saves and cleanup conflicts leave it in place. If browser preferences prevent the synchronous marker and the final durable write also fails, crash-safe death cannot be promised. See `packages/presentation/src/ui/saveController.ts`, `finishDeath`, `enterCharacter` and `flush`, and `packages/presentation/src/presentation/play.ts`, `captureSnapshot`.

A completed scenario checkpoints its terminal outcome without treating the write
request as durable success. Only storage acknowledgement grants that claim;
failure leaves the prior record available and ordinary save recovery visible.
Continue of an acknowledged completion shows the terminal card, not a playable
pre-win survivor. Unlike death, an unsaved win does not invalidate the older
checkpoint: losing an unacknowledged completion is not resurrection. See
`packages/presentation/src/ui/saveController.ts`, `finishWin` and `winCheckpointStatus`.

Autosave checkpoints count simulated play time, not wall-clock time or game hours. Pausing therefore does not advance the interval, and changing the clock ratio does not change its cadence. Saves before sleep, on `visibilitychange` and on `pagehide` cover the time between periodic checkpoints.

## Compatibility

A world UUID locates a record; compatibility decides whether its saved simulation can resume under the running rules and content. The address and the decoded world's identity must agree, because a valid snapshot of another world is not a valid restore of the selected one. The record's self-digest protects its own components against tampering; it does not replace comparing those components with the running version. Typed differences preserve the refusal's cause without making diagnostic text part of admission. See `packages/engine/src/core/saveFormat.ts`, `decodeSave`, `versionDifferences` and `SaveCompatibilityError`.

Cross-version restore and migration are not supported before v1.0 beta (#1023). A changed simulation, schema, generator or ordered mod identity is not permission for an implicit upgrade. Preserve and refuse mismatched records, including additional mods; before #1023 closes, BR chooses between selecting a matching build and migrating old saves.

A restored world takes the running day length from its load on, because a mod may change the pace of days in an old world. The player's date must not jump, and nothing happened while the world was not played, so saved stamps and cursors stay as saved and nothing is replayed or skipped. One owner makes that change once, at restore, and its clock keeps the world's earlier paces, so no consumer needs its own exception. See `packages/engine/src/core/clock.ts`, `continueClock`, and `packages/deadvox/DESIGN.md`, "Clocks and units".

Mod state that no longer matches its mod is refused the same way as a pack mismatch, neither dropped nor migrated by the mod. The game and the modding framework own this policy and a mod has no say in it, so one restore rule covers every pack and mod and no mod can change what a save restores.

The save boundary lets mutable simulation state resume exactly while the running version rebuilds browser storage, rendering and input. See `packages/engine/src/core/saveState.ts`, `snapshotSession`, and `packages/engine/src/core/saveFormat.ts`, `decodeSave` and `SAVE_SCHEMA_VERSION`.
