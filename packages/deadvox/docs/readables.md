---
read_if:
  - you're authoring readable item or furniture content, or changing the player tuning used for plaque mounting height
  - you're changing how a sign's face letters its title, or the font it is lettered in
  - you're changing how authored text enters play or how reading owns time
  - you're changing gameplay input while a readable is open
  - you're changing how much light reading needs or where it is measured
  - you're deciding whether a scenario clue in the dark should be readable without a light
---

# Authored notes and signs

Items and furniture may carry immutable authored text. Each distinct note or sign is its own content type; copies share the text, and saves keep the existing type reference rather than duplicating prose or per-copy reading state. Keep authored text plain and render it as text nodes, never HTML. `npm run validate` owns the field checks; see `packages/engine/src/core/schema/items.ts`, `ReadableSchema`.

Loose notes, manuals and logs are items because their appearance should agree with pickup and carrying. Separate paper categories let content tune carrying weight, stacking and loot eligibility without treating a sheet as a manual. See `packages/engine/src/core/schema/items.ts`, `ItemSchema`, and `packages/mods/skelly.readables/models-readables.content.ts`, `models`.

Fixed signage stays furniture: wall plaques must look attached rather than occupy a wall-sized solid cell, while freestanding boards need legs. Shape and mounting are explicit content choices, never inferred from readable text or solidity. The mount and shape contract belongs to `packages/engine/src/core/schema/furniture.ts`, `FurnitureSchema`; host admission belongs to `packages/engine/src/core/content.ts`, `checkPaletteThing`. Plaques stay fixed and cannot be pried down. Nothing drops a plaque when its host wall is removed, so removing the wall can leave a plaque floating.

Plaques normally hang with their face centred near the standing eye line because they are read standing, not by looking down at the floor. Do not duplicate eye-height tuning: use `packages/mods/skelly.body/player.jsonnet`, `eye`, through `packages/engine/src/core/playerTuning.ts`, `playerTuning`, with placement scale in `packages/engine/src/core/scale.ts`, `BLOCK_SIZE`. An intentionally unusual height is an authored exception that needs a reason; a work site's name board hangs over its door because it is read from the street, over the heads of whoever stands at the door. Keep the face and its host aligned with the occupied cell so presentation, picking and host admission agree. See `test/authoredMedicalSite.test.ts`, "hangs wall mounts across the standing eye line".

## Sign faces

A wall-mounted readable letters its title on its board, so a building's trade reads from the street before its door is opened, and what the face shows and what reading it says cannot drift apart. Nothing else is lettered, and no per-sign texture is authored: a title is a content string, so a pack can retitle or translate a sign without an art pass. Author a title as the words painted on the board, not a description of the board. Maps and notices letter a short heading too, so a board worth walking up to says so at a glance without the HUD; the heading is the title, so the text does not repeat it. See `packages/engine/src/core/signFace.ts`, `signFace`.

A sign can be wider than one cell, because a title read from the street needs more board than a plaque does. It is still one thin board flush with its wall, and a template checks the wall behind every cell it covers. See `packages/engine/src/core/schema/furniture.ts`, `FurnitureSchema`, and `packages/engine/src/core/content.ts`, `checkPaletteThing`.

The lettering is drawn at runtime from a pixel font the stack names as content, through one glyph atlas shared by every sign, so a new title costs no texture, only its glyph quads. Signs of one design share their lettering geometry, and every sign in one ink shares a material. A title fills its face as large as it fits, wrapping only between words into lines of even width, so the lettering stays as large as the board allows rather than shrinking a long title to a sliver. The ink is dark on a light board and light on a dark one. See `packages/engine/src/core/schema/fonts.ts`, `FontSchema`; `packages/presentation/src/render/signText.ts`, `fitText`; and `packages/presentation/src/render/signLettering.ts`, `SignLettering`.

A loose note sits on a desk, crate or bench as fixed loot with surface placement: furniture raises the paper into view without adding a ground-placement mechanism. Gauntlet street leads, the maintenance memo and the camp's closing note all work this way. Each lead's text remains independently useful and its location spatially separate. Picking up its readable item counts as clue discovery; possession does not authorize the route. See `mods/skelly.deadvox.scenario.gauntlet.city/scenarios.jsonnet`, `composition`, and `packages/engine/src/core/scenarioDiscovery.ts`, `discoveryForPlan`. A note that belongs to one city building instead rides on that building's furniture as palette stock, so it appears wherever the building is drawn rather than at a site coordinate; it is flavour, not a scenario lead. See `packages/engine/src/core/schema/templates.ts`, `PaletteThingSchema`, and `mods/skelly.deadvox.scenario.gauntlet.city/gauntlet-city-scenes.libsonnet`, `onDesk`.

Do not combine readable with food or light: reading takes the item's use, so the other capability would be unreachable. This is an authoring constraint, not a validation rejection. Every hand route asks one rule what reads and passes one light gate, so a sheet that reads from the quickbar never falls through to "nothing to do" on a click. See `packages/engine/src/core/options.ts`, `isReadableItem`; `packages/engine/src/game/primaryAction.ts`, `CAPABILITY_DISPATCH`; and `packages/engine/src/game/survival.ts`, `readItem`.

The world-interaction action opens a sign through ordinary furniture reach and identity checks. Door interaction has priority over readable text, which has priority over container access. A readable/container hybrid opens for reading through F; inventory access remains ordinary.

The paper surface is one scrollable body, with no pages: page metadata, navigation, saved page state and repeated controls do not pay for the authored reading beats. It owns focus and scrolling while open. Gameplay, inventory and quickbar commands must not leak through. Closing it restores focus; closing a recipe book pauses its job and preserves progress, while movement closes the page and proceeds. The page shows its own progress endpoint because the player needs to know when reading is complete even with every HUD option disabled. See `packages/presentation/src/ui/reading.ts`, `mountReading`, and `packages/engine/src/game/readingClose.ts`, `stopReadingOnClose`.

Prototype samples remain explicitly marked as placeholders and separate from authored playtest lore. The medical sampling log and notice are drafts; approved evacuation and hunter text belongs to the playtest scenes. See `packages/mods/skelly.readables/readables.jsonnet` and `mods/skelly.deadvox.scenario.playtest/layouts-playtest.json`.

## Reading needs light

All readable paper, notes, maps, books and signs alike, opens only where the light reaches the content reading threshold, so a dark building asks for a carried light before its paper gives anything up. Carried paper is measured at the reader's eyes, because it is held there; a sign is measured at the sign, because that is where the player must bring light. The measure is the shared photometry the renderer draws (`DESIGN.md`, "Light"), so a page that looks readable is readable. Sky visibility comes from the simulation's cache, which answers open sky outside authored fields so missing data never reads as darkness, and it never depends on camera residency. See `packages/engine/src/core/illumination.ts`, `readingLightRefusal`, and `packages/engine/src/game/session.ts`, `readingLight`.

Scenario clues may lie in the dark, even by day, and nothing lights them for the player: no light at the clue, no indoor bounce, no light in the start kit and no lower threshold for clues. A scenario expects the player to find or make a light to read a clue in the dark, rather than handing every clue over in readable light. Tests that read such a clue bring a light the way a player does: pick one up and switch it on.

Light that fails while a page is open closes it with a short reason, and a book's timed reading stops, keeping its progress: reading on in the dark would let one lit moment pay for the whole text. See `packages/presentation/src/presentation/play.ts`, `closeReadingInDarkness`, and `packages/engine/src/core/bookReading.ts`, `bookReadingHooks`.
