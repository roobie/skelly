---
read_if:
  - you add, move or remove a Deadvox game-entry URL parameter or hash key
  - you change debug-only pack permission, mods-screen admission or the order of startup refusals
  - you change how practice links replace other start packs or handle dropped-pack warnings when storage is blocked
  - you author a demo mod or change how a URL selects mods
  - you name a run's start in a link or test with `start-mod`, or add a committed scenario pack
  - you change scenario-owned starts, product defaults or the starting kit, including the automatic debug kit
  - you change which start Continue, replay or a successor uses
  - you change how a start grants abilities or pools, or how a `starts` patch adds rows to another pack's start
  - you change admission or ordinary inventory placement of authored starts
  - you start at a compound child's entrance, switch placed pieces on or off from a start, or change how `switches` is
    checked or applied
  - you change how the camera or other view state is written back to the URL
  - you write a browser test or CI script that opens the game with a prepared URL
  - you change how the bench reads its run parameters or sets up its world
  - you build browser loading of Jsonnet mods
  - you coordinate URL mod loading with default mod selection or authoring-tool handoff
tags: [deadvox, mods, url, debug, testing, design]
---

# URL mods and hash state

This is the design plan for `docs/decisions/0006-url-mods-and-hash-state.md`, which holds the decision and its reasons.

## Start state in mods

Start rows belong to scenario content because location and kit depend on the map and run. A scenario may provide several starts, and a mod may add one. The product entry pack names its default scenario and start; a player picker is later UI work. See `docs/decisions/0009-content-defined-products.md`, "Starts and mixing".

Start definitions use ordinary admission rather than a private preset path; see `packages/engine/src/core/schema/starts.ts`, `StartSchema`, and `packages/engine/src/core/schema/files.ts`, `CONTENT_SECTIONS`. Shared topics need no scenario or start row because definitions are inert until a playable stack supplies its run.

The entry pack chooses the default normal run so reusable topics need not know its identity. Fresh product games select admitted rows and place their normal kit through ordinary owners; see `packages/engine/src/core/packAdmission.ts`, `PackManifestSchema`, `packages/engine/src/game/config.ts`, `configFromUrl`, and `packages/presentation/src/presentation/play.ts`, `startPlay`. A generated world is still a mechanism selected by content, not an authored scenario identity in runtime code.

Initial recipe knowledge belongs to the selected start; skill-earned unlocks remain character-owned. See `packages/engine/src/core/character.ts`, `initializeProgression`. Debug kits combine a normal start with the spawn menu or a mod-owned start row, rather than per-kit base starts. A debug run selects the product debug pack and wears its declared kit item before the selected start's kit, only when the start leaves that slot free; restored runs do neither. This gives admins and debug work room to carry test items without adding the item to ordinary content. See `packages/engine/src/game/bundledMods.ts`, `selectBundledMods`; `packages/engine/src/core/startState.ts`, `applyStartState`; and `packages/deadvox/mods/skelly.deadvox.scenario.debug/debug-items.jsonnet`.

Known abilities and pools are start grants too, and nothing else grants them, so an ordinary character has no mana. Pools fill to the maximum their attributes and modifiers resolve, so the grant comes after the kit and attributes. See `packages/engine/src/core/character.ts`, `initializeMagic`.

The seed in the start row is optional. A mod pins it when its demo must reproduce one world; otherwise a new game draws one. A hash `seed` overrides it, so exploring other worlds under the same demo stays a hash edit rather than a new mod.

The start row is an ordinary definition. Changing a single field of it from another mod follows `docs/decisions/0007-typed-field-patches.md`, "Decision".

A mod adds kit, ability or pool rows to another pack's start with a `starts` patch rather than by redefining the row, so two such mods compose in either order. Each row list is keyed by the id it grants, and a patch that repeats a key the start already has is refused rather than replacing the row, because a replacement would no longer commute. A patch reaches the start, and every ability and pool its rows name, only through the packs it requires; a broken row is blamed on the patch that added it. See `packages/engine/src/core/schema/starts.ts`, `START_ROW_KEYS`; `packages/engine/src/core/content.ts`, `applyStartPatch`; and `packages/engine/src/core/packAdmission.ts`, `checkReferenceDependencies`.

When browser loading of Jsonnet mods is built (issue #801), it must let a browser mod import bundled pack sources, so a browser mod can build on the same sources a demo mod does at build time.

Kit array order must not change equipment eligibility: admission and application check complete fitted items before placing worn roots, so a sling may follow its gun. Ownership references determine assembly order; cycles and competing destinations fail instead of winning by array order. Hands use roles so handedness does not require a different kit. Initial ammunition remains ordinary item state and obeys its mechanical checks. See `packages/engine/src/core/startState.ts`, `assembleStartKit` and `applyStartState`, and `packages/engine/src/core/startIssues.ts`, `kitIssues`.

Validation and application have separate responsibilities:

- **Pack admission** attributes unresolved references, conflicting site defaults and invalid kit ownership to their start row, using the same diagnostics as other content. See `packages/engine/src/core/startIssues.ts`, `startRowIssues`, and `packages/engine/src/core/content.ts`, `referenceIssues`.
- **Playable-stack validation** checks each start's recipe, kit and skill roots separately so another start cannot conceal missing knowledge. Production starts (non-debug starts targeting non-demo, non-debug sites) are gated strictly against their own site's sources—including shared non-core repair recipes—so another site cannot mask a missing local dependency; demo and debug starts retain stack-wide closure because look fixtures borrow playable-world sources. Validator numerical limits or certificate verification failures surface as explicit internal validator errors rather than passing silently. A lower-layer stack without starts needs no playable-world closure. See `packages/engine/src/core/reachability/index.ts`, `checkStartReachability`, and `src/cli/validate.ts`, `validate`.
- **New game** must use ordinary inventory placement and fitting so content cannot bypass pocket size or slot certification. A refusal stops startup with source and entry attribution instead of silently dropping the item. See `packages/engine/src/core/startState.ts`, `applyStartState`; progression remains character-owned through `packages/engine/src/core/character.ts`, `initializeProgression`.

A start sets placed pieces' switches with `switches`, saying of each whether it is on or off. It throws each piece's
own switch, the one the player works, so a look that needs a running generator, or a charger left switched off, gets the
state play would give rather than power state written by hand. A literal layout names a piece by furniture and origin
cell, the identity site power keys a device by; the piece must stand in one of the layout's literal templates, because
an assembly's pieces vary with the run's seed. On a composed site the seed moves that cell, so name the compound ask,
child and furniture instead. Every draw must place exactly one such piece in the child, so a change of seed cannot miss
the switch or pick the wrong one. Admission refuses a piece without a switch, a generator with no fuel switched on,
and a name where no such piece stands. See
`packages/engine/src/core/schema/starts.ts`, `StartSchema`, `packages/engine/src/core/startIssues.ts`,
`switchesIssues`, and `packages/engine/src/game/session.ts`, `throwSwitch`.

The [military complex look](../mods/skelly.deadvox.scenario.holdout.military-complex-look/README.md) pairs that
selector with `start.child` on the scenario to start at the command post entrance with its generator running.
Use a child entrance instead of the gate when the walk through the compound would get in the way of the check.
It must be clear before the player opens any doors. See `packages/engine/src/core/schema/scenarios.ts`,
`ComposedSiteSchema`, and `packages/engine/src/core/composeLayout.ts`, `compoundTargetIssues`.

A job that is already running, a cell charging in a charger, belongs to the piece and not to a start: it starts with
the piece's own stock, so a column that furnishes later still holds it. See `docs/electricity.md`, "Links and state".

Continue and replay use the saved start, not the link's choice. Its identity still matters for placement and for a successor's personal baseline, but only a fresh game applies its initial effects. Reapplying them could duplicate kit, refill a spent pool or undo a player's switch change. See `packages/engine/src/game/config.ts`, `restoreConfig`, and `packages/presentation/src/presentation/play.ts`, `startPlayWith` and `beginReentry`.

## Demo mods and URL loading

Demo mods are ordinary mod JSON with a top-level `id`, authored in Jsonnet under a new source root `src/content/demo`, added to `tools/jsonnet/compile.mjs`, `SOURCE_ROOTS`, and bundled with the game. They join the TypeScript-derived bundled mods in one id namespace and go through the same intake, `packages/engine/src/game/browserMods.ts`, `evaluateMods`. See `docs/jsonnet.md`, "Source boundaries".

`?mods=` takes a comma-separated list of bundled and demo mod ids, loaded in the order given. It never fetches a file; arbitrary files go through mod intake. An unknown id stops startup with the usual diagnostics. A direct `?modpanel` entry may remain, but it is not the only way to reach mod selection: selection belongs in the ordinary start flow, under `docs/decisions/0008-mod-authoring-tool.md`, "Testing, sharing and start flow". URL handoff from the tool is a separate intake contract, not an extension of this bundled-id selector.

URL mods and panel mods combine, so a demo can be tried with a player's own mods. Load order is the bundled packs, then URL mods in URL order, then enabled panel mods in panel order. Conflicts between them follow `docs/decisions/0007-typed-field-patches.md`, "Decision". Saves record every admitted pack in that order, single-file mods and folder packs alike, because a reordered stack can start a different run; see `packages/engine/src/core/saveFormat.ts`, `currentSaveVersionIdentity`. A world started under a demo only resumes with the same mods, the rule `content.md`, "Browser mod identity" sets.

## Debug packs

Debug mode is one switch, so a debug run means one thing: tools are enabled and debug packs are allowed. A link selecting a debug pack requires `#{debug:true}`, including when a dependency brings it in. Otherwise startup refuses the run and names the pack rather than silently enabling tools. Pack metadata, not id spelling, owns this requirement; see `packages/engine/src/core/packAdmission.ts`, `PackManifestSchema`, and `packages/engine/src/game/browserMods.ts`, `evaluateMods`. Kit packs must also declare the requirement so automatic kit selection cannot contradict it.

Link refusals precede mod choice and save loading; a pack refusal precedes a start-row refusal so one bad link produces one reason. See `src/main.ts`, `startupRefusalText`.

The mods screen consumes the same admission rule and refusal text, leaving Start disabled with the pack's reason until debug permits the selection; see `packages/presentation/src/ui/modsPanel.ts`, `chooseMods`.

## Start mod

`start-mod` names the run's starting point and gear. Its value is a mod id or inline mod JSON, told apart by the first non-space character; see `packages/engine/src/game/bundledMods.ts`, `startModFromUrl`. The inline form keeps a test's or link's start config with its owner, so a fixture is one row its test can read, not one parameter per setting or a row authored somewhere else. The id form names a committed mod. One parameter takes both forms, so a link cannot name its start two ways, and a refusal names the form it read. A link cannot repeat `start-mod` or pair it with the mods panel; see `src/pageUrl.ts`, `readPageUrl`.

Inline data goes through the same intake as a player's mod, with its admission, diagnostics and byte limit, and the save identity records it as an intake-admitted mod hashed from its data, so a world resumes only with the same data. An id loads like a `?mods=` entry. The start mod loads after the `?mods=` list and must supply exactly one start row, its own or one reached through an explicit dependency; depending on the entry pack alone must not select a start, because that dependency brings the common base stack every page loads, not an explicit choice of starting point. Any other count stops startup with a visible error. See `packages/engine/src/game/bundledMods.ts`, `selectBundledMods`. Browser stages and tools build inline start mods with `test/browser/gameUrl.mjs`, `inlineStartMod`; product links with `src/product/page.ts`, `linkStartMod`; and the launcher pages with `site/deadvoxLink.js`, `launcherStartMod`.

The start mod selects its row; otherwise the admitted stack supplies the default. A link whose selection is unavailable stays at startup rather than opening another run. Competing default setters require declared dependency overrides, not a winner chosen by URL order; see `docs/decisions/0007-typed-field-patches.md`, "Decision". The game reads a link selection through `packages/engine/src/game/config.ts`, `startConfigFromUrl`; the bench shares its selection rule through `packages/engine/src/game/startSelection.ts`, `runStartId`.

## Committed scenarios

Committed scenarios, the tutorial among them, are real mods a link picks through `?mods=`, so a playtest link, the practice link and a test name a world the same way a player's mod does. Each scenario has one opt-in `.play` pack that names the scenario's start as its default start and depends on the scenario's content; see `packages/deadvox/mods/skelly.deadvox.scenario.playtest.play/pack/manifest.content.ts`. The content stays in the product's default stack, which other pages and tools read, so picking the pack changes only where the run starts. One `.play` pack per scenario is the most straightforward approach, with the least surprise. As a consequence, picking a start and loading content stay in separate packs, so a scenario whose content is itself opt-in needs no `.play` pack. A loader rule that picks an already-loaded pack's start instead stays open.

Practice is its own page, not a mode inside a run; see `docs/tutorial.md`, "Disposable practice". Its link replaces other listed start packs while keeping non-start packs because admission refuses competing default setters instead of choosing by load order. It keeps the page's render choice and its `play-test` and `save-test` switches, so a browser stage observes practice like any other page, and a check that practice builds no save owner looks where a handle would appear. Warnings belong on the destination so navigation does not clear the developer's or mod author's explanation of a dropped pack. If storage blocks the handoff, a departing-page warning is best effort: player navigation outranks preserving the warning. The handoff is tab-local and consumed once, so shared links and reloads do not repeat a previous launch's warning. See `packages/presentation/src/presentation/tutorialUrl.ts`, `tutorialUrl`, `stagePracticeLink` and `logPracticeWarnings`; and `src/main.ts`, `practiceStart`.

A page that names `start-mod` does not offer practice. Practice uses `mods` because `start-mod` requires exactly one start row supplied through the selected pack. Practice discovery and save isolation follow content rather than a hard-coded scenario identity; see `packages/engine/src/game/bundledMods.ts`, `practiceModId`, and `packages/engine/src/game/startSelection.ts`, `isPracticeStart`.

## Hash state

The hash is one object in a relaxed JSON-like form: bare keys, bare word strings, numbers, booleans and arrays, as in `#{debug:true,cam:[1.5,2,3,90,0,0]}`. Strict JSON would turn every quote into `%22` in the address bar. Other text is a JSON string, escapes and all, and the writer writes `%` as `%25`, so the address bar's percent-encoding is the only encoding the reader undoes and every value written reads back; see `src/hashState.ts`, `writeHash`. The page reads it once at startup through `src/pageUrl.ts`, `pageUrl`. Its keys and value types are checked against one schema, `src/hashState.ts`, `HASH_KEYS`, and an unknown key or a value of the wrong type stops startup with a visible error naming the key, as an unknown query parameter does. Its remaining bounds belong to slice 2:

- A byte limit in trusted startup configuration under `src/config`, like the browser-mod intake limit, checked before parsing.
- A fixed nesting depth.

Every hash key applies at page load, and any `hashchange` reloads the page; see `src/main.ts`. The game reads its hash once, so one reload path replaces a second path that would apply each key live.

The debug panel writes back the camera and every look and weathering tuning key it changes, so a copied link reproduces the developer state the hash supports. The weathering profile choice is live only and is not written, so after a reload the site's own profile applies with the copied tuning. Write-back goes through `src/pageUrl.ts`, `replacePageUrl`, which fires no `hashchange`, so writing back never reloads the page and never adds history entries. Camera writes wait for the view to settle or move materially, because each `replaceState` costs the browser main thread; see `packages/mods/skelly.graphics/graphics.jsonnet`, `graphics.debugCameraUrl`, and `src/debug/camUrl.ts`, `camWriteDue`. Write-back keeps every other key as given and writes keys in a fixed order, so links stay stable and diffable. Restoring the camera keeps the pitch clamp in `src/debug/camUrl.ts`, `parseCamParam`, and ignores roll.

After death, New world keeps the query and the rest of the hash and changes only the hash seed. See `src/product/page.ts`, `newWorldHref`.

## Where each parameter goes

Settings without a home are not supported. One that is needed comes back as a mod, not a query parameter, so the query never again grows a second home for state that content or the hash already owns.

**In the start row:** the site, the time of day, storeys and density, with the seed and its hash override in "Start state in mods". A world reads them only from its start, which a link names as in `docs/url-mods.md`, "Start mod"; a row without a time takes the day cycle's default. See `packages/engine/src/game/config.ts`, `configFromUrl`. Wounds and skill levels require an authored row, not query switches. Debug kit ownership and its testing rationale follow `docs/url-mods.md`, "Start state in mods".

**In content:** the weathering profile is the site's authored profile or the default; see `packages/engine/src/game/config.ts`, `applyWeatheringConfig`. The debug panel can apply another profile live, but the address does not keep that choice.

**To the hash:** every developer key in `src/hashState.ts`, `HASH_KEYS`, among them the look switches in `src/debug/lookUrl.ts`, `LOOK_KEYS`, and the weathering tuning fields in `packages/engine/src/core/weatheringUrl.ts`, `WEATHERING_TUNING_KEYS`.

**To player options:** the graphics settings in `packages/engine/src/core/graphics.ts`, `GRAPHICS_KNOBS`, stored per player; no link sets them. Handedness is the player's choice when a new character is created, so no link sets it; see `packages/presentation/src/ui/saveController.ts`, `SaveController.launchNewWorld`. A test that needs a graphics setting loads a demo mod that replaces the core graphics policy default; see `content.md`, "Graphics policy".

**In the query:** the mod list, the start mod and the switches that choose the harness rather than the game; see `src/pageUrl.ts`, `GAME_QUERY`. The game entry stops startup with a visible error naming any other query parameter, and any hash it refuses; see `src/main.ts`. A script that still passes a dropped parameter fails at startup.

**Bench mode:** `bench` is a harness switch and picks which bench runs; everything else the bench reads follows the same homes as the game, through the same reader and the same refusal of unknown parameters.

- Its world, storeys, density and time of day are its start row's, chosen as the game chooses it; see `docs/url-mods.md`, "Start mod", and `src/bench/run.ts`, `benchStartConfig`. The game's and the launcher's benchmark links carry their own start mod, so a rerun measures the scene earlier results measured whatever the product default start becomes; see `src/bench/run.ts`, `BENCH_WORKLOADS`, and `site/deadvoxLink.js`, `startSite`. A bare `?bench=` link takes the shared start order.
- Its run settings are hash keys: the plan, the run index, quick mode, the shambler counts of either bench and the post-processing switch, with the seed as the hash seed override. A key the game already has keeps its one meaning, so the bench reuses `post`, `debug` and `actors`. Slope cost has its own key, not the game's `ramps`: one setting cannot say off and on, and a cost is the difference between two runs of one world on one machine in one sitting; see `src/bench/plan.ts`, `rampCostPlan`. The game's slope-cost link carries the world benchmark's start mod, since levelled ground has no rise to ease; see `src/bench/run.ts`, `rampCostHref`.
- The scene render scale is its own key, `renderScale`, because a scale is only worth knowing next to another at the same world and route: a link lists the scales and each is a run, back to back, as slope cost pairs its runs; see `src/bench/plan.ts`, `renderScalePlan`. It needs `post`, since the scale exists only in the post chain the game draws through; without the key the run keeps the content's fixed scale, and the report states the scale each run drew at, the scene target and the drawing buffer, because results from other screens or a resized window are not one comparison. A scale outside the content's range is refused, never clamped, since a clamped run would be reported as a scale it did not draw; the shambler bench refuses the key, and the report's render column is not isolated GPU time. See `src/bench/plan.ts`, `renderScaleRefusal`.
- A bench steps to its next run by changing only the run index in the hash and reloading, keeping the query, so each run loads the same world. See `src/bench/run.ts`, `loadNextRun`.

**Out of scope:** the site map and vehicle spike pages keep their own parameters, among them the map page's `site`.

## Browser scripts and CI

Browser scripts do not concatenate query strings. One helper builds a game URL from a mod list, a start mod, a hash object and harness switches, so the format lives in one place; see `test/browser/gameUrl.mjs`, `gameUrl`. The Chromium UI contract checks selection wiring and start-up handoff through `test/browser/mods-startup.mjs`, `selectFixtureMods` and `assertFixtureMods`. A change that moves a parameter moves every browser script, CI workflow and playtest URL that uses it in the same commit, so it lands green on its own. Among them are `.github/workflows/deadvox-browser.yml`, `tools/publish-playtest.mjs` and `test/site-launcher.test.mjs`. The rejection of unknown parameters catches any script a change missed. A stage that needs a fixture switch sets a page global from an init script rather than a query parameter, since the game refuses any parameter it does not read.

## Slices

The slices preserve each later slice's URLs while migrating one concern at a time. Start
state comes first so the flashlight demo proves the mod path before other setup moves
onto it. Tests follow `AGENTS.md`, "Tests": extend an existing flow rather than adding
a browser stage.

1. **Start state and URL mod loading.** Build URL mod loading on the admitted new-game path in `packages/engine/src/core/startState.ts`, `applyStartState`: the remaining work is the demo source root, `?mods=` admitting demo mods and `?modpanel`. Every script opening the panel with `?mods=1` moves to `?modpanel`. No other parameter moves in this slice. A flashlight-at-night demo with the flashlight in the dominant hand proves the new-game path. This slice owns URL migration, not default-entry UX: the independent default start-flow slice is owned by `docs/decisions/0008-mod-authoring-tool.md`, "Build plan". Coordinate its entry routes with this migration; both use shared admission and save-identity checks.
2. **Hash state.** The game page and the bench read their developer keys and run settings from the hash through `src/pageUrl.ts`, `pageUrl`, and the debug panel writes them back; the remaining work is the hash bounds in `docs/url-mods.md`, "Hash state".
