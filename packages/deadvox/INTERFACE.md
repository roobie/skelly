---
read_if:
  - you're writing or changing any player-visible text
  - you're changing what the pause or title card shows, or how its pages work
  - you're showing a number to the player
  - you're deciding what the interface may tell the player and in what voice
  - you're changing prompts, HUD language, feedback or bodily cues
  - you're admitting an action mode or deciding whether a denied action stays active
  - you're changing HUD options, UI layering or choice controls
  - you're changing where keyboard focus goes in pointer-locked menus, how it shows, or which keys a focused control owns
  - you're changing single-choice shortcuts or battery refusal language
  - you're changing placement picking geometry, reach, refusal facts or the ghost's failing-cell feedback
  - you're changing debug/playtest separation or inventory layout
  - you're changing piece or terrain repair entry, rubble clearing, ephemeral Repair tabs or requirement refusals
  - you're changing how a player picks among a crafting or world-work input group's alternatives
  - you're implementing or refining inventory item pictures, lighting, clear fuel fill or material wear
  - you're showing a condition band or changing its colour blip
---

# Deadvox interface

[INTERACTIONS.md](INTERACTIONS.md) owns the UI/core boundary. This document keeps the interface rules: what the character may know, how the game presents it, and what remains development-only. The design rationale is in [DESIGN.md](DESIGN.md).

## Diegesis and development

Prefer information carried by the world, the character's body and held items. The interface adds only what those cannot convey. Development readouts, instructions and test controls may break diegesis when clearly separated from the shipped profile and removable as a whole.

Every element is diegetic, bodily, spatial or meta. Prefer bodily cues over persistent statistics when a state can be communicated through sight or sound; use spatial outlines only when the world cannot make an interaction clear. Meta HUD elements start enabled and can be turned off individually, except the GameMaster marker, which stays on while the role is held because it exists to warn the player who turned the rest off (`docs/game-master-mode.md`, "Entry and presence").

A new element names its kind at the view-model boundary and explains why a less intrusive kind would not suffice. See `packages/presentation/src/ui/hudOptions.ts`, `DEFAULT_HUD_OPTIONS`.

## Bodily cues

Cues scale with severity, fade quickly, avoid spam and use the character's own sounds. Pain and strain sounds are world noise events with tunable radii in content; BR judges their attention cost in play and decides whether to tune or disable them. A player-only refusal cue does not become simulation noise. The red damage vignette and tilt are the reference; BR judges replacement bodily cues in play before a HUD line retires. Needs and bodily states should become legible without requiring a number on screen. BR also chooses which sounds accompany each bodily state; the content examples are proposals, not approved recordings or a fixed cue list.

Pain tiers drive diegetic bodily cues. Pain itself has no upper bound, so its number does not appear in a player-facing cue. Painkillers mask felt pain without healing the injury.

## Text

A screen is not a narrator. Before writing or changing text a player sees in the shipped or playtest profile, keep only labels, values, characters speaking, events and button text. Everything else is narration: cut it when the player can already see it or will learn it by playing. A needed rule the player cannot observe, such as a threshold, multiplier or hidden cause, belongs in a hover or keyboard-focus detail on the thing it explains. During pointer-locked play, put that detail on a surface the player opens rather than an unhoverable HUD element.

Hover and focus details use one or two sentences of plain fact. No wordplay, contrasts such as “fewer X, more Y”, reassurance or “you should”. World-authored notes, books and signs are characters speaking; short first-person refusals and observations name the world or the character's state, not procedures.

The interface affords actions rather than writing procedures. Control labels come from bindings so rebinding cannot leave stale labels. Numbers stay available on surfaces the player opens rather than being pushed during play, keeping simulation facts accessible without undermining diegesis.

The labels and messages a screen draws are content, like the rest of the game's text, so a pack can reword or translate them without a code edit. Code names a key and validation rejects content that lacks it, so a missing line is an error rather than a silent default. A line marks each value code fills in as a `{slot}`, so a pack can reword or reorder around it; validation rejects a line that drops a slot or names one code never fills, and a slot holding a bound key is drawn as its key cap. See `packages/engine/src/core/schema/ui.ts`, `UiScreenTextSchema`, and `packages/presentation/src/ui/keyCap.ts`, `fillHint`.

Every number a player reads is formatted through one precision table, `packages/engine/src/core/numberText.ts`, whose kinds (`countText`, `decimalText` and the rest) own each value's precision, because accumulated simulation values carry float noise no line should show and precision belongs in one place, not in literals at call sites. Every text-slot boundary takes only formatted values — action text (`packages/engine/src/core/actionText.ts`, `fillText`), core messages and labels (`packages/engine/src/core/coreText.ts`, `coreMessage`), and hint lines (`packages/presentation/src/ui/keyCap.ts`, `fillHint`, whose slots take text, rendered templates and directives like the liquid-recovery receiver combo box, but no primitive) — so the compiler rejects a raw number reaching a line.

A placement refusal's words and ghost read one check's answer because each explains the half the other leaves open: colour locates the failing part, while the line explains why it fails. Presentation must not invent a second reach, support or room decision. An opened gap detail states a lower bound when the check has proved only that the gap is too wide; an exact distance would claim a measurement the check did not make. See `packages/engine/src/core/worldPlacement.ts`, `createWorldPlacement` and `tooLong`.

A beam is handled as one piece and set by sliding it across from where the character stands. Reaching the piece counts, not touching every cell; boxes and openings share that rule. Otherwise a beam intended to bridge a void would demand that its builder stand in the void. See `packages/engine/src/core/worldPlacement.ts`, `reachRefusal`.

## Action admission

A denied action must not remain active: it would offer keys that cannot help and hide that it was denied.
The action's owner consumes one engine admission answer at entry and on revalidation, ends on refusal and shows
that reason once. Prompt keys must describe commands the owner would accept, not a mode's unconditional list.
See `packages/engine/src/core/craftCommands.ts`, `CraftCommands.pickingAdmission`, and
`packages/presentation/src/presentation/placementPicking.ts`, `PlacementPicking`.

A reason the prompt already says is shown once. A notice of the same reason marks that line instead of adding a
second copy, as the same words twice read as two faults. A refused press is one such notice and keeps its sound; an
engine running dry at rest is another, and the mark sends the player's eye to the line when it matters. See
`packages/presentation/src/ui/playHud.ts`, `playPromptText`.

Picking has one exception: a confirm tap on a refused spot shows the reason and keeps picking. The tap was denied,
not the admitted pick, and another aim can answer it; ending picking would make a near miss cost a restart.
See `packages/presentation/src/presentation/play.ts`, `confirmPlacementPicking`.

Held items and construction share that picker so cancellation, revalidation and confirm refusal cannot grow different rules. Item placement has no turn command: its face fixes the orientation. The existing spatial ghost marks the contact, not a second HUD mode. Piece selection intersects the surviving boxes and live door panel, preserving nearer world obstructions; a broad piece bound cannot manufacture a supporting face. Terrain and piece surfaces compete separately because the combined collision raster would invent a cell face ahead of a shaped piece's real surface. See `packages/presentation/src/presentation/placementPicking.ts`, `PlacementSubject`; `packages/engine/src/game/facePlacement.ts`, `createFacePlacement`; and `packages/engine/src/core/facePicking.ts`, `pickFace`.

## Condition

Every solid block, placeable and fitted vehicle part has a condition. Air and water have none and show nothing, because nothing can damage them. A condition shows as its band's colour blip alone wherever it appears: the look-target line, the action hints, lists, slots, the repair review and a container's title in the inventory panes, top band included. The band word shows beside the blip only on the card of the item selected in the inventory, and nowhere else, not even in a tooltip. The blip is the compact cue that fits every surface; the word needs the room and focus of the selected item's card. Elsewhere the word is only the blip's accessible name.

An aimed vehicle part's line keeps the vehicle's name beside the part's, so the player knows which vehicle the part belongs to. A piece's condition comes from its own durability, a block's from its material's and a part's from its item's, so content gives every definition one and no piece needs its own code. See `packages/engine/src/core/blockEntities.ts`, `BlockEntities.conditionOf`; `packages/engine/src/core/blockDamage.ts`, `cellCondition`; and `packages/presentation/src/ui/playHud.ts`, `conditionedName`.

Each band's colour is content beside its word, so a pack that adds or retunes a band recolours every surface together. One render draws the blip, so no screen picks its own colours. See `packages/engine/src/core/schema/inventory.ts`, `InventoryTuningSchema`, and `packages/presentation/src/ui/conditionMark.ts`, `conditionMark`.

## Class 3: the character's voice

Short first-person refusals and observations name the world or the character's state, not keys or procedures. Their reason text follows the messages HUD option; the refusal sound remains a player-only presentation cue. See `packages/presentation/src/presentation/tierNotice.ts`, `TierNotice`.

## HUD

The HUD options and master toggle govern HUD-owned elements without changing individual settings. World, bodily and held-item cues, the compass display, inventory controls, the rest card and the GameMaster marker remain outside them; the marker's reason is in `docs/game-master-mode.md`, "Entry and presence". Interaction hints are hidden while a modal screen is open, because the screen owns input and a world hint over it is noise. See `packages/presentation/src/ui/hudOptions.ts`, `HudSettings`, and `hudVisibility`.

A bound key in a hint or label is drawn as a key cap, a small bordered capital, so the player reads it as a key to press rather than as a word. One shared render takes the live binding label, so a rebind redraws every cap and the look stays in the stylesheet. See `packages/presentation/src/ui/keyCap.ts`, `keyCap`, and `packages/presentation/src/ui/style.css`, ".keycap".

The interactible outline is an optional spatial HUD aid, separate from interaction hints. It compensates for objects whose appearance does not make their usable parts clear; it is not a substitute for diegetic affordances. Prefer making objects look interactible so players can discover actions without this crutch. The outline must not become a glowing substitute for seeing the object: it receives the scene's surface lighting, without emission or a minimum visibility floor. Its edge normals bisect the adjacent faces, so an edge cannot receive direct light when neither adjoining face faces the light. This keeps its yellow cue responsive to lamps and flashlights as well as the sky, rather than treating a sky-intensity estimate as surface brightness. See `packages/presentation/src/render/interactionMarker.ts`, `markInteractionTarget`, and `packages/presentation/src/render/furniture.ts`, `markerEdges`.

The action menu is meta presentation: neither held geometry nor furniture can express which of several valid operations a press will perform. Every in-game menu outside the Inventory UI is radial, so a choice never hands the pointer to a panel away from the view, and all of them work alike; the Inventory UI is a screen of its own, where the pointer is already free. Holding the press opens a ring around the crosshair, so the choice is made where the player already looks, while a tap keeps the ordinary action so the common case costs no step. When a lone action skips the ring, and when the hold belongs to something other than a menu, is in `CONTROLS.md`, "Action choices". One owner serves furniture, terrain cells, vehicle parts, items in the world and held items, so all choose alike, and each menu keeps fixed directions per action so a hand learns where an action lies. The ring's centre is transparent so the target stays visible, and releasing there cancels, so an open menu never forces a choice. The ring follows the interaction-hint visibility policy. A choice within a choice, such as which wound to treat, uses a child ring so it keeps the same input grammar. Its centre returns to the parent when the parent has alternatives, otherwise it cancels. Sole parents and sole children are shortcuts, not extra menus. A child ring owns input like any other menu, so it always shows. The emote ring always shows, even for one entry, because its key has no ordinary action behind the hold and, like a child ring, it owns input. Its entries the player cannot use now are greyed out rather than left off, because a mode's ring is entered on purpose; see `CONTROLS.md`, "Emotes". The Continue-or-Stop prompt an interruption raises is a two-entry ring from the same owner, for every long action that prompts, because it is a menu outside the Inventory UI and must choose like the rest; its two bound keys stay as accelerators, so a player who knows the answer need not pull. Which interruptions prompt and which stop the action outright is in `DESIGN.md`, "Long actions". See `packages/engine/src/game/actionMenu.ts`, `ActionMenu`; `packages/engine/src/game/heldActionPress.ts`, `HeldActionPress`; `packages/presentation/src/ui/actionRadial.ts`, `mountActionRadial`; and `packages/presentation/src/ui/rest.ts`, `interruptionPrompt`.

Craft status has no panel of its own. A running craft is progress in the handling HUD, like reading, forcing a door and treatment. A held paused craft is a "Continue" entry in the held action menu, with no progress shown. A dropped work item shows neither, because it may never be finished and its status must not follow the player; continuing it is an option on the item itself. A paused world job's Continue is on its piece's ring, because the piece holds the job (`DESIGN.md`, "World repair selection"). One shared panel family avoids the overlaps that unique panels cause, and new UI is not invented where an existing element serves. See `packages/presentation/src/ui/craftReadout.ts`, `runningCraftPresentation`, and `packages/engine/src/game/survival.ts`, `Survival.availableItemActions`.

The look-target line belongs in the bottom-left corner, leaving the crosshair clear for aiming. The quickbar has its own lower row, so wider hints do not overlap it. The handling HUD gauge and caption own the space below the crosshair. See `packages/presentation/src/ui/style.css`, "#bottom-hud".

The optional stats readout is a tuning surface for viewing felt pain and its components during play. It is a development-style meta readout, not a bodily cue; this exception keeps the scale available for tuning without putting an unbounded number in player-facing cues.

## Combat and feedback

Combat readiness is a stance, not a HUD mode. Firearms fire only while ready and not sprinting; an unready click does nothing and produces no refusal sound. Melee attacks require en-garde, and en-garde alone blocks, so guarding needs no extra key. Firearms Combat affects duck-walking; Melee Combat affects blocking. Hand activation follows actor roles without remapping physical slots. See `packages/engine/src/game/handUse.ts`, `fireHeldItem`; `packages/engine/src/game/commandRouter.ts`, `shouldPlayerBlock`; `packages/engine/src/game/bindingRegistry.ts`, `BindingRegistry`; and `packages/engine/src/game/primaryAction.ts`, `selectPrimaryAction`, for which held item owns the click.

Bleeding feedback names each region's tier when messages are enabled. A content tier marked for warning gets a warning; a quiet tier stays quiet. Refusal text follows the messages option, while the character's refusal sound remains available. Treatment progress belongs to the handling HUD; recipe reading progress belongs on the open page because it provides an endpoint even when HUD options are off.

## Development, playtest and errors

The hash `debug` key (`#{debug:true}`) selects a development profile whose tools and readouts may be instructional. Testers hand back metrics and replays through the menu, not the debug panel. The shipped profile has no debug tools and leaves HUD options enabled by default.

A tester looks for a task, so debug groups name tasks and headers show state, not keys. Live details start closed to leave the tasks in view, while frame rate remains visible for performance checks. See `src/debug/groups.ts`, `DEBUG_GROUPS`. Feedback from a keyboard export remains visible when its task group is collapsed so the command cannot appear to do nothing; see `src/debug/index.ts`, `panelTemplate`.

Debug controls share a row form so testers learn the tool's effect rather than a different interface for each tool. Explanations must follow the current target without moving or covering controls so a press lands where aimed and a stale explanation cannot imply the wrong effect. General keyboard help stays available while a row owns focus so unrelated shortcuts do not disappear. See `src/debug/rows.ts`, `debugRow` and `updateDebugDetail`.

Clock entries defer to the simulation's time range so the panel cannot offer an impossible clock value; see `packages/engine/src/core/clock.ts`, `parseTimeOfDay`.

A debug run neither saves nor loads a save unless the hash `save` key is also set, because debug runs are ephemeral tests where progress is not worth keeping, and a stale save would stop each run starting fresh. The title card says saves are off, through the same path as other unsaved sessions. See `packages/engine/src/game/config.ts`, `savingEnabledFromUrl`, and `packages/presentation/src/ui/saveController.ts`, `SaveController`.

A blocking runtime error halts play, releases pointer lock and prevents further saves. It offers the full error for copying and a local report download; nothing is sent automatically. Reports can contain world, browser and recent playtest data, so review them before public sharing. The error panel's text stays in code and the page, not content, because it must show when content itself fails to load. See `packages/presentation/src/ui/errorReport.ts`, `errorReportText`, and `packages/presentation/src/presentation/play.ts`, `stopPlayAfterError`.

Startup refusals and content errors that do not halt play land in one error log with one copy button, so a player can paste the whole message into a report. The log sits above the startup screen, because text behind an overlay cannot be selected. Every site logs through the one helper rather than writing the element. See `packages/presentation/src/ui/errorLog.ts`, `appendError`.

## Layout

The drawn cursor stays above ordinary panels while pointer lock is held; otherwise the player cannot see where menu actions land. The debug review map may cover it because opening that map releases gameplay input. A control clicked through the drawn cursor takes keyboard focus, and the main menu focuses its first control when it opens, so Enter and Space activate what the player just pointed at rather than the canvas. See `packages/presentation/src/ui/menuPointer.ts`, `mountMenuPointer`, and `packages/presentation/src/ui/focus.ts`, `firstFocusable`. A focused control owns the Enter or Space its native activation answers, ahead of any binding on that key, because not every control answers a bound activation key while every one answers its own; a key the control does not answer still reaches its binding. A text field keeps Space for typing and Enter finishes entry. See `packages/presentation/src/presentation/inputBindings.ts`, `KeyboardInput.install`. Controls share one look: blue marks keyboard place, amber marks a chosen value, and refusal keeps its own edge without hiding focus. This separates where the next key goes from what remains chosen after focus leaves, including under the drawn cursor where scripted focus need not count as focus-visible. Theme values are ordinary validated content so mods can restyle controls without code; a mod replaces the whole definition until shared field patches land in #1544. Code owns control kinds and state composition, while reading uses the same theme's light-surface focus role and startup errors remain usable without content. See `packages/engine/src/core/schema/ui.ts`, `UiTuningSchema`, `packages/presentation/src/ui/uiTokens.ts`, `applyUiTokens`, and `packages/presentation/src/ui/style.css`, ":root". In-game choices use the game's combo box rather than a native select, which would take focus and pause play. See `packages/presentation/src/ui/style.css`, ":root", and `packages/presentation/src/ui/comboBox.ts`, `comboBox`.

Keep the nearby inventory pane wide enough for a content-capped container; selected details yield before useful grids are squeezed. See [inventory-layout](docs/inventory-layout.md).

Repair starts from the chosen piece or damaged terrain cell's own world-work review, never from the Crafting list. Rubble clearing uses the same review. The Crafting tab's all-known view lists known world repair recipes read-only, so a player can see what they know. Refused starts stay focusable so keyboard users can read their reasons. Start is explicit because choosing a target is not consent to spend, and ends the screen so the player watches the target rather than working on the world from behind a screen. Cell work and taking a piece apart focus the review's Start, so the player confirms without hunting for the button. A piece's Continue focuses the strip's Continue and ends the screen for the same reason. See `DESIGN.md`, "World repair selection"; `packages/presentation/src/ui/inventoryScreen.ts`, `InventoryScreen.openWorldWork` and `InventoryScreen.openCellWork`; and `packages/presentation/src/ui/craftController.ts`, `mountCraftPanel`.

Crafting and world work share one rows pane, and in it each input group with alternatives is one row: the chosen alternative's found and needed amounts, with a note naming what is in use and how many other options the group has. Clicking a row, or entering it from the keyboard, lists that group's alternatives in a fixed side column of the rows pane, where the player picks one. A group with a single option is a plain row, and hover never switches the column. One row per group keeps the rows short, which answers BR's screen-space complaint about long crafting rows, and a fixed column overlays no other row. The column is part of the #1469 relayout, so crafting and world work have one owner for it and the world-work view builds no column of its own.

## Item pictures

The goal is for anyone to identify an item at a glance. A grid tile's still fills
its footprint while keeping its aspect, with the item name over it, so the item is
recognisable at its real size. A larger picture serves the selected item. Pictures
connect shape and fitted equipment to the object seen in hand or on the ground;
names still distinguish items that share a model, and text carries exact facts and
condition that geometry cannot show. Useful grids and their pointer access take
precedence over a larger illustration. See `packages/presentation/src/ui/inventoryScreen.ts`,
`itemTemplate` and `detailsTemplate`, and `docs/inventory-layout.md`,
"Clickable inventory layout".

Use runtime-cached stills derived from the item's own model and fitted parts.
Sharing the likeness avoids a second art obligation for new items and mods, while
runtime composition avoids baking every fitted combination. Stills avoid
continuous rendering competition with the moving world, at the cost of cold
picture generation and cache upkeep. Readiness and appearance changes must not
leave stale pictures. Wait for fitted geometry before caching a still: a partial
likeness would claim the item lacks equipment it owns. See
`packages/presentation/src/render/itemPictures.ts`, `ItemPictures`, `packages/presentation/src/render/itemLook.ts`, `itemLook`,
and `packages/presentation/src/render/models.ts`, `ModelLibrary`.

Keep still storage bounded: fitted combinations must not accumulate for the
whole session. Eviction may cost another cold render, but must preserve the
likeness when requested again. The play view owns picture resources so leaving
the page releases their GPU context without releasing shared model geometry.
Render-free play keeps text tiles rather than creating a second rendering path.
See `packages/presentation/src/render/itemPictures.ts`, `ItemPictures`, and `packages/presentation/src/render/playView.ts`,
`createPlayView`.

Keep browser pixel proof isolated from world rendering: a still needs a model,
not a continuously drawn world. This preserves graphics budget for the assertion
rather than unrelated gameplay frames; see `test/browser/inventory-scroll.mjs`.

Use neutral reference lighting so recognition remains stable in darkness and
pictures can be reused without following world-light changes. The picture is an
abstract reference, not a claim that the object is illuminated in the world. It
does not grant knowledge of hidden contents; the knowledge boundary in
`DESIGN.md`, "UI principles", still holds.

An item deliberately authored without a model keeps its text tile without a
picture. Uneven visual coverage is preferable to blocking new items and mods on
art or pretending a generic bundle is the item's likeness. This is distinct from
a declared model failing to load: errors must not be hidden as intentional
coverage, and temporary loading must not become a permanent absent picture.
See `packages/engine/src/core/schema/items.ts`, `ItemSchema`, and `packages/presentation/src/render/models.ts`, `ModelLibrary`.

Pictures and the read-only viewer depict stable instance snapshots, not handling
motion. They share the world's state presentation so inspection does not invent
another likeness. Battery level remains text-only: charge hidden inside a battery
is not visible knowledge. Fuel fill requires authored clear geometry; opaque
vessels grant no x-ray view. An ordinary item's wear tint follows material class so
metal, cloth and wood remain distinct substances; a vehicle part shows marks instead,
in its picture as in the world. Existing lit glow and firestarter flames remain
visible in the reference view, independent of the world's ambient light. See
`packages/presentation/src/render/itemLook.ts`, `itemLook`, `packages/presentation/src/render/itemStateLook.ts`,
`applyItemStateLook`, and `packages/presentation/src/render/itemPictures.ts`, `ItemPictures`.

State that geometry cannot express remains text; a misleading pose must be
corrected or omitted, not excused as static. A fitted magazine does not prove
loaded ammunition. The shared instance-look rule in `DESIGN.md`, "Piles and item models",
keeps pictures from implying fitted parts or handling state the owned item lacks.

## Pause and title card

Pausing is a short decision, so the card is not a document. Its first view holds what a
player stops for: going on, the save state, the keys and the settings. What needs the
running game but not a decision now sits on its own page behind a small link. Everything
else belongs to the site launcher, which one link reaches, because the installed game
starts in its own folder and would otherwise have no way there. The title is the same
card, so a player learns one.

The card must fit a small laptop window without scrolling, since a first view that scrolls
hides a choice.

A save that fails, or a world that cannot be used, stays on the first view with what
recovers it, never behind a link: the player must see it before choosing. One that arrives
while a page is open brings the card back to the first view. So does the warning that the
browser may delete saves, while that is true. Build ids and storage details are for
looking up, so they sit on the storage page. What an export or a storage request did is a
separate message, so it never replaces the save state. Replacing a saved world destroys
it, so replacement needs an explicit, confirmed choice that names its effect and the
world; an empty canvas click must never make it.

Escape on a page goes back one page, and on the first view does what it does in play, so
one key never drops two levels; an open choice list closes first. A click beside the card
neither starts nor resumes play while a page is open, because the player is reading, not
leaving.

Leaving through Launcher is leaving the page: it saves and asks exactly as closing the tab
does, with no path of its own to keep in step.

Credits are a page of the site, linked from the launcher: a full list has no place in a
paused game, and it is how CC BY asks to be credited. A published playtest has no
launcher, so each of its landing pages links the credits itself. See
`DESIGN.md`, "Assets and credits".

See `index.html`, "title-choice"; `packages/presentation/src/ui/menuPages.ts`,
`mountMenuPages`; `packages/presentation/src/ui/saveController.ts`, `SaveController`; and
`packages/presentation/src/ui/style.css`, "#overlay.startup-ready.saved-choice".
