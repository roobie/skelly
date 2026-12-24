---
read_if:
  - you change default loot tables, scenario loot tables or how a scenario enables them
  - you place loot on a roof or give one point a tier other than its building's
  - you tag items Hunting or Military, or change NVG tiers or placement
  - you write or change the dead-row or untabled-item loot checks
  - you extend a loot table from a mod, a setting or a scenario
  - you thin a place's loot or change a place's abundance
tags: [deadvox, loot, content, mods, validation]
---

# Loot plan rulings

Rulings on the loot work for the playtest scenarios and the default tables. Each states what
was ruled and why. How loot rolls and is checked is in `packages/engine/src/core/loot.ts`, `economyEligible`
and `admissionIssue`; the economy description is in `content.md`, "Loot economy descriptions".

## Default tables and how a scenario enables them

The default tables live in a bundled mod, so a scenario takes them by depending on it. The
rule: a scenario that wants the default tables depends on the mod and by that applies its
tables; a mod that does not want them does not depend on it. The dependency states the choice
and load checks it, so no automatic enabling rule and no opt-out list is needed. A scenario
that skips the defaults owns its tables.

A scenario changes a default table by deriving a new table from it, under the model in
`docs/decisions/0007-typed-field-patches.md`, "Decision". A derived table lists only what it
changes and still receives core rows added later, which a copy at compile time would lose.
Patching the base table stays available for a change meant to be shared by every place bound
to it.

## Rows

A table row has a stable id, so a patch addresses one row and the model covers every keyed
list, not loot only. Changing a row's weight, or any other field of the row, is a set at the
row's address. Removing a row by id is an override, because its outcome would otherwise depend
on order; the remover depends on the table's owner and declares the removal. Restating a table
to change one row is the defect the model removes.

## Roof places

A roof crate gets Tier2. A tier set on the anchor, and on a fixed-loot override of it, reaches
that point alone and leaves the building's other points at the building's tier. The anchor
carries it, beside its usage, because one tier on one point is the whole need. A region concept
or a full context per anchor is not built until a second need shows the first cannot state it.

A roof place rolls items that reach exactly Tier2. Items eligible only below Tier2 do not roll
there, so the roof's contents are the Tier2-reaching items and its odds are not tuned together
with the cabins'. The roof is not guaranteed to hold anything; it is a place that can.

## Night-vision goggles

Night-vision goggles are rare military kit, and rare military kit is kept to the places that are
hard to reach: listed for easier places too, they would turn up as ordinary military loot.

They keep a table row as random loot, and the gauntlet also places them by hand so that its run
does not depend on a roll. The placement is extra and does not stand in for the row.
Placed loot is admission-checked at its point, so that point has to admit the goggles itself.

## Checks

These are the rules for two checks that validation does not make until #2752 adds them. Until
then a missing or dead row can pass, so whoever changes a table or an item's economy has to look
for both.

**Untabled items.** An item with a non-empty economy needs a table row, whatever else names it: a
fixed-loot entry or a recipe output does not excuse the missing row, so that drift in an economy
tag is caught. An item that must never roll is marked `notLoot`, which gives it a clean exit. The
rule says nothing about places.

**Dead rows.** A dead row is a row of a table that no binding of the table admits, and it is to
fail validation. If the check comes to cost more than it gives, change it to a report. A place
refusing a row is ordinary filtering, such as a Tier2 scope in a Tier1 cabin, and never makes a
row dead. The scope is the union of the places in every playable bundled stack: a row is dead only
if no stack's place admits it. A row used by one scenario and unreached in another is therefore
not flagged, so scenarios need not skip or accept each other's default rows.

## Place abundance

A place's abundance thins its loot once, on the place, not on the tables it shares; the gate is
`packages/engine/src/core/loot.ts`, `keepsRoll`, applied by `selectLootParts`. Fixed and required
loot is exempt, and the places that carry a factor are listed in
`packages/deadvox/mods/skelly.deadvox.scenario.gauntlet.city/gauntlet.jsonnet`, `cityPlaces`.

Why it sits on the place:

- One gate in the context keeps the odds exact while other mods add rows. A nothing row's share
  would shift with the weights of the rows around it.
- The place is one fact. Copying a uniform cut into every table it stocks repeats that fact, and
  the copies drift.
- The factor multiplies whatever the tables yield, so a mod that thins a base table still leaves
  the place below it by the same share.
- The place already hands its usage and tier to every point, so one more field reaches them
  without touching the tables.

## Open

- **Patch-based table extension.** Starts when the engine patch merge of
  `docs/decisions/0007-typed-field-patches.md`, "Implementation ownership" lands.
