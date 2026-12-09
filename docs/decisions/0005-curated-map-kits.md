---
read_if:
  - you author map pieces, assemblies or intended site routes
  - you change template ownership, circulation, descent lids or deterministic selection
  - you author road gates, road profiles or a piece's road route
  - you author or change owner-scoped building condition
---

# 5. Curated spaces with exclusive ownership

## Context

A correctly authored facade can become incorrect when a floor slab or excavation
silently wins a later write. Generated partitions also hide the intended inhabited space
behind construction rules. More complicated write precedence does not repair either
boundary.

## Decision

Author structures and negative space as finite curated pieces. Noise remains appropriate
for terrain. Jsonnet is source, never a generated artifact. Constructors may compose
references but must not synthesize architecture. The repository-wide rule belongs in
`docs/jsonnet.md`, "Curated map features".

Pieces own literal geometry, role palettes, anchors and typed connection contracts.
Assemblies delegate named spatial slots, select contract-equivalent alternatives and name
curated transition pieces for joins. Site recipes own placement and intended routes.
Keep arrangements fixed rather than introducing general grammars or search. The one
exception is a pool quota (`atLeast`): when a fill ends short, it retries the site forcing
every short row, plus those forced before, into the earliest slots where they fit. It stops
when the quotas are met or a retry would force no new row, so there is at most one retry per
quota row, and it aborts naming the pool, the choice and the site if a quota is still unmet.
The retry is bounded and loud so a plan stays a deterministic function of its seed and a
content error cannot hide.
See `packages/deadvox/docs/content.md`, "Curated kits".

Every cell is unclaimed, owned solid or owned air. Air excavates; unclaimed cells leave
terrain alone. Children stay inside their delegated slots. Siblings never overwrite each
other, even when their materials agree. Collision diagnostics identify both owners and the
cell. Stairs and excavation use the same authority rather than a privileged post-pass.
Reserved cells are owned air that body proofs may rely on; other owned air only
excavates. An ownership layer must agree with the literal blocks and with every delegated
child's footprint so a mark cannot promise space that a child fills. See
`packages/engine/src/core/templateOwnership.ts`, `compileOwnership`.

Reserve walking volume, support and connector mouths before attaching rooms or clutter.
Role palettes separate structural meaning from material choice: interior flooring must
not silently become shell treatment. Final supported body traversal, including furnished
return routes, establishes reachability rather than graph connectivity alone.

A road gate is a walk port whose `type` names a road profile, and the profile is the one
width and surface authority: the gate's aperture must span exactly the profile's width, so
a gate cannot claim a road wider or narrower than the one drawn through it, and the track
laid on the profile carries its surface block. A profile holds no road class because a
track has only a width and a surface and nothing reads a class. A piece's road
passage is authored as its `route` from one walk gate's mouth to another, so the drawn
track follows the authored path rather than inferring a line from pavement blocks. See
`packages/engine/src/core/schema/templates.ts`, `RoadProfileSchema` and `MapPieceSchema`,
and `packages/engine/src/core/mapKit.ts`, `portIssues` and `pieceRouteIssues`.

Resolve choices from sorted candidates with random streams keyed by world seed, site
identity and slot path before requesting any chunks. Determinism means equal inputs,
not unchanged worlds after content edits. Overrides by later packs require consumer
revalidation; field patches follow `docs/decisions/0007-typed-field-patches.md`,
"Decision", and live updates remain deferred.

Extend the existing template compiler and city plan rather than creating another stamping
engine. Compiled ownership and provenance travel with the geometry so diagnostics can
explain both claimed solids and reserved voids. See `packages/engine/src/core/templates.ts`,
`compileTemplate` and `stampPlacement`, and `packages/engine/src/core/cityPlan.ts`, `buildCityPlan`.

## Condition ownership

Condition belongs to the nearest declaring piece or assembly, not the outermost
building. An undeclared child inherits its enclosing owner's policy; a child's explicit
policy replaces that policy in full, including the pane threshold. This lets a compound
weather its buildings independently without copying their geometry. Ownership follows
the compiled cells through nesting and rotation, so adjacent owners cannot lend each
other wear. See `packages/engine/src/core/templates.ts`, `composeAssemblyVoxels`, and
`packages/engine/src/core/conditionDistribution.ts`, `conditionAt`.

Condition removes no blocks and changes no housing parts: a worn solid remains standing
and repairable, while authored breaches remain literal geometry. Baseline block damage stays
derived rather than saved, so merely visiting a building cannot grow the changed-cell
ledger. Player repairs override that baseline; windows retain their frame and pane save
owner. See `packages/engine/src/core/templateDamage.ts`, `templateDamageSource`, and
`packages/engine/src/core/site.ts`, `furnitureSpawns`.

## City storey boundaries

A stair wedge and its reserved air own the opening through the next floor. The room and
floor pieces leave that strip unclaimed; they cannot repaint the stair or its headroom.
Sharing literal storey pieces keeps repeated facades consistent without turning floor
count into a geometry generator. See `tools/jsonnet/lib/gauntlet-city-kits.libsonnet`,
`lowerSlots`, `lowerFloorClaims` and `middleFloorClaims`.

Furnishing choices preserve the circulation contract but can still add obstacles and
loot outside it. Reachability witnesses must use the final furnished assembly in both
directions; material ownership alone does not establish a usable flight.

## Lab room boundaries

A level's shell reserves its openings and walking air separately from equipment bays,
which it leaves unclaimed, so equipment in a bay cannot change the level's supported
routes or borrow space from a connector. An opening's clearance should enclose the
walking body, not adjacent equipment: declaring an unnecessarily deep opening would turn
a valid bay into a circulation conflict. See
`packages/deadvox/mods/skelly.deadvox.scenario.gauntlet.city/gauntlet-lab-level.libsonnet`, `claims`.

A descent shaft owns its ladder column, body clearance and opening through the upper
floor. The receiving level leaves the shaft volume unclaimed; the departing level leaves
its floor opening unclaimed. Furnishing beside the column still needs a final climb
certificate: exclusive ownership prevents overlapping writes, not a body obstruction in
an adjacent cell. See `packages/deadvox/mods/skelly.deadvox.scenario.gauntlet.city/gauntlet-lab-descents.libsonnet`,
`shaft`, and `packages/deadvox/test/scenarioCertificate.test.ts`,
"rejects a shaft-neighbor obstruction in the final furnished production lab".

Each lab level is authored whole from one plan through the shared level builder, so its
rooms, equipment bays and openings stay one design rather than substitutable kits.
Equipment bays belong to their room, while descent shafts and stairs belong to the
connectors between levels. Closed descent lids support both side cells of the opening,
so crossing an upper room cannot silently become a drop route. Opening the lid
deliberately admits the climb. See `packages/deadvox/mods/skelly.deadvox.scenario.gauntlet.city/gauntlet-lab-level.libsonnet`,
`build`, and `packages/deadvox/mods/skelly.deadvox.scenario.gauntlet.city/gauntlet-lab.libsonnet`, `mapAssemblies`.

The service facade and underground campus share one owned assembly rather than a second
copy of the lab geometry. Portal anchors address finished furniture positions, not source
palette characters, because markers belong to individual pieces. The final city-site
witness walks closed descent lids, opens them, descends and returns through ordinary
session commands. See `packages/deadvox/mods/skelly.deadvox.scenario.gauntlet.city/gauntlet-service.libsonnet`,
`mapAssemblies`, `packages/engine/src/core/scenarioPortal.ts`, `portalPieces`, and
`packages/deadvox/test/fixtures/scenarioCertificate.ts`, `traverseScenario`.

## Consequences

Curated kits cost authoring and seam review effort, but substitutions remain understandable
and composition defects fail at their source. Visual quality and interesting play still
need operator judgment; ownership and reachability cannot establish them.

Issue #712 owns the first city and lab migrations and their debug witnesses. Unrelated
map migrations remain outside that slice. Do not treat a literal transcription of an
entire generated lab, or renamed partition helpers, as a reusable curated kit.
