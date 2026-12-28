---
read_if:
  - you change the test house, its garage, its fixture stock, its debug scenario mod or its review links
  - you change a test-house review start, its staging or its scenario dependencies
  - you change parking bays or where the test house places vehicles
  - you change the haven's rooms, landscape, lake crossing or south-facing view
  - you add a feature demonstration near the test-house spawn
  - you change the stance or movement comparison looks or their normal/debug boundary
  - you change the opt-in ragdoll sample's staging or normal/debug boundary
  - you change the liquid-service demonstration's normal-mode boundary or the authored liquid-recovery look
  - you benchmark the test house at a different block scale
  - you change house supply, powered furnishings or player power controls
  - you add a feature's test prop to the showroom, or change range grading, staging, stock or catalogue admission
  - you use or change the focus hash key
  - you change the terrain repair and rubble-clearing review fixtures
---

# Test house

## Content ownership

The test house is both an evaluation bed and a personal haven. Its layout belongs to
content so changing the place does not require changing game logic. Keep the authored
house in `mods/skelly.deadvox.scenario.test-house/templates-test-house.jsonnet`, `templates`, and the lot in
`mods/skelly.deadvox.scenario.test-house/layouts-test-house.jsonnet`, `layouts`. Keep evaluation staging in an
explicitly selected debug scenario mod rather than a runtime overlay: no scenario id
or debug check may select it in game logic. Range geometry must be authored templates
and building rows; catalogue furniture, rack items and garage stock must be hand-kept
content rather than runtime synthesis. See
`mods/skelly.deadvox.scenario.test-house.debug/layouts.jsonnet`, `layouts`, and
`mods/skelly.deadvox.scenario.test-house.debug/test-house-range.libsonnet`. The admission reason is in
`docs/test-house.md`, "Normal and debug additions".

The debug scenario mod depends on the test house's scenario mod, because it only stages
that scenario; its id extends the scenario's id. Its opt-in marker keeps it out of normal
play until a URL names it in `?mods=`, as a launcher link to the test house does when that
mod is ticked.
See `docs/pack-split.md`, "Debug mods".

The charging corner belongs to the same template and layout sources, rather than a
separate runtime look-piece overlay, so furniture, fixture loot and power share one
authored placement owner. It stands on the showroom deck beside the spawn, so charging
needs no walk. Changes to showroom staging must preserve that reach for the charger
and its service stock, so facing a feature prop does not put charging out of reach.
Site power reads finished authored placements independently of streaming; see
`packages/engine/src/core/sitePower.ts`, `placedPowerDevices`.

Keep fixture layouts marked as demos so their containers do not contribute world
loot supply. The demo flag is an economy boundary, not a save policy; see
`packages/engine/src/core/authoredSite.ts`, `AuthoredSite`.

## Haven and land

The home is a haven rather than another demonstration room: rooms hold domestic
furnishings, while the showroom and garage own evaluation props and stock.
Separate kitchen, bedroom and lounge spaces make that boundary legible. The south
window and roof terrace give the lounge and the outdoor sitting space the same open
view, rather than looking into a test yard. Warm powered light, plaster and timber
make the interior welcoming without turning it into a weathering demonstration.
See `mods/skelly.deadvox.scenario.test-house/templates-test-house.jsonnet`, `test_house_home`.

The land must feel like a real place to return to: rolling meadow leads south to a
lake and distant hills, with woodland on one side rather than trees closing every
sightline. The lake belongs beside the property, not around it; the home stands on
land, not an island. Its scale must read as a lake rather than a garden pond. Values
and placements belong to `mods/skelly.deadvox.scenario.test-house/layouts-test-house.jsonnet`, `layouts`;
water uses the shared mechanism in `DESIGN.md`, "Water". The woodland has no loot
placements, because it is the haven's backdrop, not another supply catalogue.

The lake is playable terrain, not a decorative barrier. Use the same crossing rules as
other sites; see `DESIGN.md`, "Water".
Evaluation staging must preserve the home's water surface: a fixture visit must not dry
the lake out. Keep range placement independent of landscape bounds so enlarging the view
cannot move supplies out of reach at startup.

Evaluation floors and their vegetation clearing need one placement owner so trees cannot
occupy a firing corridor or catalogue aisle, and a separate clearing cannot drift away
from its floor.

No mobs belong here: an unsafe garden would defeat the haven's purpose. Weathering
stays off because this is a cared-for home, not a ruin. These choices do not exempt
later additions from the normal/debug decision below.

## Normal and debug additions

The house must remain selectable without debug mode. Evaluation supplies must not become
ordinary play rewards: authored staging must require the debug scenario mod, not a debug
profile check in runtime. Every addition must explicitly decide whether it belongs in the
ordinary house or evaluation staging, and record its reason here. Re-evaluate that choice
whenever the house gains something; an earlier prop grants no blanket permission.

Ordinary furnishings, charging and liquid-service stock stay in normal mode because
they demonstrate ordinary interactions without a derived supply catalogue. Sharing the
house supply makes charging respond to the same blackout as other appliances, while
nearby portable equipment avoids debug inventory edits or travel. Liquid service shares
the charging corner so the player can compare portable light sources without privileged
setup. See `mods/skelly.deadvox.scenario.test-house/templates-test-house.jsonnet`, `test_house_showroom`.
The liquid-recovery look also belongs in normal mode: authored instance state lets
ordinary inventory choices be inspected without privileged setup. See
`mods/skelly.deadvox.scenario.test-house/layouts-test-house.jsonnet`, `liquidRecoveryStock`.
Garage evaluation stock requires explicit mod selection, and its saves require the same
admitted mod. A URL selects it through `?mods=` rather than inferring it from the scene or
debug profile. See `mods/skelly.deadvox.scenario.test-house.debug/layouts.jsonnet`, `layouts`.

The range exists only with the debug scenario mod because it is evaluation space, not
an ordinary play reward. The lane sits east of the hill so its foundation fits the normal
1 m limit, keeping one grading rule for every building row without changing the haven's
landscape. Its authored lot also keeps trees out of the firing corridor. See
`mods/skelly.deadvox.scenario.test-house.debug/layouts.jsonnet`, `layouts`, and
`mods/skelly.deadvox.scenario.test-house.debug/test-house-range.libsonnet`.

For the authored rack, accept a list edit per new gun, magazine, ammunition package or mod
item, and silent absence until listed. That maintenance cost is preferable to retaining
runtime compatibility synthesis or implying a completeness checker. Its fixed stock uses
ordinary authored spawning so admission and restoration share the same owner as other
fixture supplies. See `mods/skelly.deadvox.scenario.test-house.debug/test-house-rack.libsonnet` and `DESIGN.md`,
"Debug scenes".

Repair looks use the ordinary world-work review rather than a scenario-specific
preview: naming this scenario in runtime would put content identity back into game
logic. See `DESIGN.md`, "World repair selection".

The ragdoll sample requires explicit debug mod selection as well as debug tools because
staged deaths are evaluation fixtures, not residents of the haven. Its viewer stands
downrange of the authored rack so the sample stays out of domestic space. See
`src/debug/ragdollSweep.ts`, `stageRagdollSweep`; `packages/engine/src/game/ragdollConfig.ts`, `sweepFromUrl`;
and `src/config/ragdoll.jsonnet`, `sweep`.

The action-menu start requires explicit selection because its prepared player would
be a privileged head start in ordinary play. Keep it separate from other starts so
its mod selects one evaluation state without changing the site's default; see
`docs/url-mods.md`, "Start mod". Use the ordinary, passive showroom for this review:
hostile actors would interrupt held-item work and prevent comparisons beside the
furniture staging. See `mods/skelly.deadvox.scenario.test-house.action-menu/starts.content.ts`, `starts`,
and `mods/skelly.deadvox.scenario.test-house.action-menu/pack/manifest.content.ts`, `packManifest`.

The battery-slot look start is evaluation staging of the same kind: a flashlight and a spare battery in the pockets, so the item card's consumable slot is judged by loading and unloading it. See `mods/skelly.deadvox.scenario.test-house.battery-slot-look/starts.content.ts`.

The cell-repair look prepares a damaged wall within reach so the reviewer judges its crack and the ordinary interaction-to-review repair flow without setup. Damage and supplies belong to start content so tuning cannot leave a runtime fixture behind. See `mods/skelly.deadvox.scenario.test-house.cell-repair-look/layouts.jsonnet`, `test_house_repair_alcove`, and `mods/skelly.deadvox.scenario.test-house.cell-repair-look/starts.content.ts`, `blockDamage`.

The build-kit look start stages the construction kit already built, so a reviewer looks at finished pieces, opens them, checks the boarded door refuses to open, and takes them apart without building them first. Its door boarding is template content carried to the live piece, so the staging is checked as a property in `test/debugScenarioMod.test.ts`, not by eye. See `mods/skelly.deadvox.scenario.test-house.build-kit-look/layouts.jsonnet`, `test_house_build_kit`, and `mods/skelly.deadvox.scenario.test-house.build-kit-look/starts.content.ts`, `starts`.

The window-kit look stages the three window covers already fitted, beside bare glass, in one wall of a closed room with a lamp lit inside, for the same reason. Night and the spawn outside let one visit judge each cover's readability and which openings show the lamp; the room's door lets the reviewer open the curtain from its own face, behind the glass, to compare it against bare glass. Its covers are checked as a property in `test/debugScenarioMod.test.ts` like the build-kit look's boarding. See `mods/skelly.deadvox.scenario.test-house.window-kit-look/layouts.jsonnet`, `test_house_window_kit`, and `mods/skelly.deadvox.scenario.test-house.window-kit-look/starts.content.ts`, `starts`.

The rubble look combines rubble and a cracked wall so one visit compares both cell-work entries through the same review. Its authored heap keeps a supported rubble cell within clear sight and admitted reach; the property check in `test/debugScenarioMod.test.ts` allows the heap to move or change material without losing that guarantee. See `mods/skelly.deadvox.scenario.test-house.rubble-look/README.md` for the by-eye checks and `mods/skelly.deadvox.scenario.test-house.rubble-look/layouts.jsonnet`, `test_house_rubble_heap`, for the staging owner.

The lit-window look stages an unlit lamp behind one bare window with a shambler in the yard in line with both, and the player inside the room out of its sight, with a saw and the cover stock at their feet. Covers are timed work, so the lamp starts unlit: each check is a fresh load, a cover fitted, then the lamp lit. The staging and that sequence are proved on the look's own site in `packages/deadvox/test/windowCoverLight.test.ts`, `watched`: the bare window lures, covers do not, a curtain drawn open lures, and the player alone does not. The look is the by-eye check, with its steps in `packages/deadvox/mods/skelly.deadvox.scenario.test-house.lit-window-look/README.md`, "Check".

The support look start is staging for judging a support cascade by eye: its own free-standing post holds a beam run and a floor that reach out from its top, and the start puts a sledgehammer in hand, because breaking the post is the whole check and the debug build tool's destroy key is the fallback. The prop is template content, so it may move or change material; what must hold is checked as the start's own property in `test/debugScenarioMod.test.ts`: the start's first aim meets a post cell whose loss leaves both runs unheld. Its checks are in the mod's README. See `mods/skelly.deadvox.scenario.test-house.support-look/layouts.jsonnet`, `test_house_support_post`.

The torch-cut look start stages a wall-held joist run carrying a slab, with a fuelled torch in hand, because cutting the run's end cell and watching what it held fall is the whole check. Like the support look, its prop may move or change material; what must hold is checked as the start's own property in `test/debugScenarioMod.test.ts`: the start's first aim meets a cell the kit's torch cuts, whose loss leaves what it carries unheld. Its checks are in the mod's README. See `mods/skelly.deadvox.scenario.test-house.torch-cut-look/layouts.jsonnet`, `test_house_torch_cut`.

House power and its controls belong in normal mode: mixed generation and storage,
lighting, refrigeration demand and charging demonstrate ordinary home systems rather
than privileged test equipment. The generator switch saves fuel; the main breaker
makes a blackout test possible without pretending solar and storage stop with the
generator. See `mods/skelly.deadvox.scenario.test-house/templates-test-house.jsonnet`, `templates`, and
`docs/electricity.md`, "Wiring".

The showroom pavilion and its slot row belong in normal mode. A look request must work
in the profile BR plays without debug keys, and a slot holds ordinary furniture that a
player meets in the world anyway; the demo rule keeps its fixture stock out of world
supply. The catalogue floor must join the debug scenario mod so evaluation equipment
cannot turn the ordinary haven into a warehouse. Accept a hand edit per new furniture
piece and silent absence until listed. Focus follows admitted props in either profile
because it only chooses a fresh session's start; scenario identity must not choose its
reach. See `packages/engine/src/core/authoredSite.ts`, `AuthoredSite`.

The light look needs its own opt-in mod rather than a showroom slot, because judging interior
brightness takes a windowless room with powered fixtures, and the showroom stays unlit. Its room
stands beside the lot's open ground, so one visit compares fixture light with the light outside;
its one start row lets a link name the mod as its start. See
`mods/skelly.deadvox.scenario.test-house.light-look/layouts.jsonnet`, `test_house_light_look`, and
`mods/skelly.deadvox.scenario.test-house.light-look/starts.content.ts`, `starts`.

The destruction slot stays in normal mode because its tool, stock and breakable deck
exercise ordinary combat and furniture floor loss without privileged setup. See
`mods/skelly.deadvox.scenario.test-house/layouts-test-house.jsonnet`, `showroom`.

The build-mode block-strike shortcuts are debug-only: bypassing weapon swings is an
evaluation convenience, not a player ability. They use the session's ordinary terrain
strike so floor loss and supply admission remain real. The existing target HUD shows
stored damage because terrain damage has no rendered appearance; the direct editor
delete remains separate and does not test destruction. See `src/debug/build.ts`,
`BuildMode`, and `packages/engine/src/game/session.ts`, `strikeTerrainCell`.

Mixed supply lets the same home demonstrate both direct generation and stored energy;
a generator-only fixture would hide their independence. Electrical values belong to
content so balancing the haven does not change its mechanisms. See
`packages/mods/skelly.electric-power/electric-power-furniture.jsonnet`, `furniture`, and
`packages/mods/skelly.electric-power/power.jsonnet`, `powerDevices`.

## Stance timing look

The stance looks require explicit debug start selection: prepared skill levels and
a timing modifier are comparison tools, not ordinary rewards. The faster companion
feeds the same transition durations rather than replacing them, so the look can
expose modifier sampling without maintaining a second timing table. Shared authored
geometry keeps clearance comparisons independent of the selected timing. Closing
the hatch before asking to stand makes refusal observable without racing a fast
rise. A press during a switch must still be remembered, independently of clearance
refusal. The looks inherit baseline timings so clearance checks do not disguise
ordinary stance speed. See
`mods/skelly.deadvox.scenario.test-house.stance-look/layouts.jsonnet`, `layouts`;
`mods/skelly.deadvox.scenario.test-house.stance-look/starts.content.ts`, `starts`; and
`mods/skelly.deadvox.scenario.test-house.stance-fast-look/starts.content.ts`, `starts`.

## Movement comparison look

The movement comparison requires explicit debug start selection because its
prepared gear and paired actors exist to reveal effect ownership, not to reward
ordinary play. A fixture-only jump limit makes the reach comparison independent
of the baseline Athletics tuning. The actor pair uses separate owned attributes
rather than changing the observer, so faster player gear cannot explain a faster
actor. Keep the staged actors separated from the player's runway so they cannot
turn an obstacle check into combat setup. See
`mods/skelly.deadvox.scenario.test-house.movement-look/layouts.jsonnet`, `layouts`, and
`mods/skelly.deadvox.scenario.test-house.movement-look/starts.content.ts`, `starts`.

## Showroom

Keep feature looks in showroom slots at spawn, not in the home, garage or yard. Changing
those zones needs a design round so an evaluation prop does not repurpose the haven.
Retiring older slots keeps the display small enough to take in at a glance. The pavilion
stays unlit because light tests need dark
ground at night. See `mods/skelly.deadvox.scenario.test-house/templates-test-house.jsonnet`, `test_house_showroom`.

Keep the shelf reachable behind the player's starting point instead of crowding
their row. Its independent placement remains a showroom slot so fixture stock, focus,
house power and deck validation retain their existing owners rather than gaining a runtime
staging overlay. Content owns the placement; see
`mods/skelly.deadvox.scenario.test-house/layouts-test-house.jsonnet`, `showroom`; `packages/engine/src/core/schema/layouts.ts`,
`ShowroomSchema`; and `packages/engine/src/core/showroom.ts`, `slotProps` and `slotPlacement`.

The catalogue needs no per-feature slot because it exposes evaluation pieces rather than
staging a feature's supplies. It shows every loaded catalogue row, hand-kept content
that any mod may add, so unlisted furniture stays absent instead of being discovered
from the registry; `docs/pack-split.md`, "Debug mods", gives the reason rows are their
own section and which debug mod holds which rows. The test-house debug mod's layout override
hosts the floor but holds no row, so the floor shows only the rows of the debug mods
selected with it. For the full showroom, start at the test house, as the launcher's test
house site does, with them together:
`?mods=skelly.deadvox.scenario.test-house.debug,skelly.deadvox.scenario.debug,skelly.deadvox.scenario.gauntlet.debug,skelly.deadvox.scenario.playtest.debug,skelly.deadvox.scenario.tutorial.debug#{debug:true}`.
See `mods/skelly.deadvox.scenario.debug/catalogue.jsonnet`, `catalogueRows`, and
`packages/engine/src/core/showroom.ts`, `ShowroomCatalogue`.

Each row starts a new line, in load order, so each mod's pieces stay together; a short row
leaves a gap at its line's end. Keep the floor beyond the startup ring to avoid delaying
every fixture visit, and separate it from the haven to preserve the home's view. Empty
catalogue pieces must stay off the house grid so evaluation cannot change house supply.
Item and vehicle looks still belong to a slot or their owning zone.

## Focus

The hash `focus` key (`#{focus:<furniture>}`) starts a fresh session in front of a showroom prop of that type,
on the floor it stands on and facing it, so a look request can send BR straight to the
thing to look at. A slot wins over the catalogue, because a slot is that feature's own
staging. Unavailable focus must use the default spawn with a visible message rather than
silently, so a mistyped request or absent scenario mod is noticed. A restored session
ignores focus, as it ignores other
start overrides. See `packages/engine/src/game/config.ts`, `focus`, and `packages/engine/src/game/worldSetup.ts`,
`playerStartFromWorld`.

## Garage

The garage gathers vehicle and repair work so one visit can evaluate both. Keep work
space and drive-out routes clear rather than making the parked vehicle occupy every
bay. Bays and parked placements share a content owner so moving a bay moves what stands
in it. See `mods/skelly.deadvox.scenario.test-house/layouts-test-house.jsonnet`, `bays`.

The drivable six-wheel cargo truck stands in the open beside the garage, since it is too long for a bay, so every
test-house start can drive one without a fixture. See
`mods/skelly.deadvox.scenario.test-house/layouts-test-house.jsonnet`, `layouts`.

The vehicle finishes site is a separate fixture, so judging paint, glass and sky reflection
does not crowd the garage. Its opt-in start mod gives the site a start of its own because
a start mod must hold exactly one start row, which the amalgam look's mod already uses; open it with
`?start-mod=skelly.deadvox.scenario.test-house.finishes#{debug:true}`, since the start is a
debug-only fixture. See
`mods/skelly.deadvox.scenario.test-house.finishes/starts.content.ts`, `starts`.

The tracked fighting vehicle has its own fixture for the same reason, and stands in the open lot because it
is too long for a bay. Open it with
`?start-mod=skelly.deadvox.scenario.test-house.fighting-vehicle-look#{debug:true}`. See
`mods/skelly.deadvox.scenario.test-house.fighting-vehicle-look/layouts.jsonnet`, `layouts`.

The fire engine's stowed kit has its own fixture too, the engine parked in the same lot with every locker shutter up so
the hung tools are in view at spawn. Open it with
`?start-mod=skelly.deadvox.scenario.test-house.fire-engine-kit-look#{debug:true}`. See
`mods/skelly.deadvox.scenario.test-house.fire-engine-kit-look/layouts.jsonnet`, `layouts`.

The classic 4×4's spare wheel, stowed in the carrier on its load space's wall, has one as well: the 4×4 stands in the
same lot and the tester spawns behind it, facing the tailgate the spare is reached through, and the spare comes out by
hand and goes back. Open it with
`?start-mod=skelly.deadvox.scenario.test-house.classic-4x4-spare-look#{debug:true}`. See
`mods/skelly.deadvox.scenario.test-house.classic-4x4-spare-look/layouts.jsonnet`, `layouts`.

The vehicle covers, the military truck's spare and the fuel needle are judged together in one fixture, debug-only
because a wheel already off and tools at the feet would be a head start in ordinary play. Two 4×4s differ only in what
their tanks hold, so the needle is read at two levels without filling one. Its checks are in
`mods/skelly.deadvox.scenario.test-house.vehicle-covers-look/README.md`, "Check"; see
`mods/skelly.deadvox.scenario.test-house.vehicle-covers-look/layouts.jsonnet`, `layouts`.

The building and its ordinary furnishings stay in normal mode. Shared house power makes
its lighting part of the same home, and roof access must not cross a vehicle bay. See
`mods/skelly.deadvox.scenario.test-house/templates-test-house.jsonnet`, `test_house_garage_ladder`.

Evaluation stock is hand-kept `buildings[].fixedLoot` in the debug scenario mod, not
runtime synthesis. This keeps scenario identity and debug checks out of stock admission.
Accept an author edit for each new tool or changed recipe: an unlisted tool is silently
absent, and recipe changes do not replenish or rearrange the shelves. No completeness
checker is implied. See `mods/skelly.deadvox.scenario.test-house.debug/layouts.jsonnet`, `layouts`, and
`mods/skelly.deadvox.scenario.test-house.debug/test-house-garage.libsonnet`.

Repair targets and components must remain within reach of their stations. Their authored
conditions and contents belong with their container destinations, not a second runtime
placement owner. Ordinary authored spawning owns arrival and restoration. See
`packages/engine/src/core/schema/layouts.ts`, `FixedLootOverride`, and `packages/engine/src/core/authoredSite.ts`,
`AuthoredSite`.

Keep floor-standing service equipment visible by the bays rather than hiding it in a
shelf pocket. Hand placement of an item loot never rolls is allowed by `docs/content.md`.
See `mods/skelly.deadvox.scenario.test-house/templates-test-house.jsonnet`, `test_house_garage`.

## Benchmark scale

Authored sites use the template block scale; do not retain a code-built house as a
fallback for other scales. A mixed-scale benchmark plan runs on a generated site such as the
forest through its start mod, since an authored site requires the authored scale; the launcher picks
the forest for such a plan. See `src/bench/run.ts`, `benchStartConfig`, `site/deadvoxLink.js`, `startSite`,
and `packages/engine/src/core/authoredSite.ts`, `AuthoredSite`.
