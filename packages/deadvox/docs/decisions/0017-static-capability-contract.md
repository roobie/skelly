---
read_if:
  - you add, change or review a static capability, reachability, Holdout floor or source/sink lint rule
  - you change how `validate.ts` routes start, catalogue, opt-in or Holdout reachability diagnostics
  - you ask whether a false green or false red in content validation is a defect, an approved exclusion or an authoring policy
tags: [deadvox, adr, content, reachability, crafting]
---

# 17. Static capability contract

**Status:** accepted.

## Context

Content validation answers four distinct questions over starts, recipes, world stock, Holdout structural guarantees and
authored item sinks. Treating those questions as one heuristic search blurs the line between a proof that no legal play
can reach a capability and an authoring lint, and lets search cutoffs turn into ambiguous outcomes. A single explicit
contract separates each question's universe, soundness direction, player-facing wording, approved exclusions and review
rubric.

## Decision

The validator answers four separate contracts. Each has its own universe, direction and wording, so a proof of
impossibility and an authoring policy are never confused.

**Supply categories**

- **Category (i) — demonstrated recurring:** a named runtime channel repeats without limit inside the contract's
  universe.
- **Category (ii) — finite upper bound:** the world or operation model proves a finite maximum.
- **Category (iii) — no finite bound established:** neither of the above; treated as unlimited and never described as
  recurring.

### Contract A: start capability

- **Universe.** Every finite legal play of every world the selected start and site can generate, within the lifetime of
  the start's first controlled character. The play uses the start's pack closure, recipe scope, starting stock and
  starting skills. Legal means the runtime's own planning, refusal and completion rules accept each step. Replacing a
  dead character is outside the universe; see `packages/engine/src/game/session.ts`, `replaceControlledCharacter`, and
  `packages/engine/src/core/schema/starts.ts`, `ReentrySchema`.
- **Why one lifetime.** A start must be playable without dying to duplicate its kit or to switch to reentry skills and
  recipes. Personal and world starting kits are each granted once, so both are finite stock.
- **Predicate.** Let `C` be the capabilities some play in the universe achieves. The validator computes an
  over-approximation `A` with `A ⊇ C`. Absence from `A` proves that no legal play achieves the capability; membership
  in `A` proves only that no modelled necessary condition fails.
- **Existential alternatives.** A recipe with one obtainable alternative per component group passes, even if other
  alternatives are unobtainable.
- **Entry point and route.** `packages/engine/src/content.ts`, `checkStartReachability`, computes Contract A, and
  `packages/deadvox/src/cli/validate.ts`, `checkSingleStartCapability`, reports it for every start. A production start
  uses only its own site; other starts use the sites from `packages/deadvox/src/cli/validate.ts`, `demoStartSites`.

### Contract B: catalogue

- **Universe.** For production, the union of all production starts' sites, kits, recipes and peak starting skills, where
  production starts are those accepted by `packages/deadvox/src/cli/validate.ts`, `isProductionStart`. For opt-ins, for
  each non-production start, the recipes in its scope that no production start has, over that start's own sites. A
  selection with no starts, or with no production starts, gets no production catalogue check.
- **Diagnosed recipes and prerequisite operations are separate sets.** An opt-in run diagnoses only its extra recipes
  while keeping every recipe in that start's scope, including those shared with production, available as prerequisite
  operations. Otherwise an extra recipe could look dead only because a shared intermediate was excluded.
- **Predicate.** For each diagnosed recipe, every alternative in every component group, and every required quality,
  station, skill and unlock, has a source in the universe.
- **Meaning.** An authoring rule ("this authored option is dead"), not a claim that the recipe is impossible.
- **Entry point and route.** `packages/engine/src/content.ts`, `checkCatalogueReachability`, computes Contract B, and
  `packages/deadvox/src/cli/validate.ts`, `checkCatalogueLints`, reports every Contract B diagnostic. A debug override
  does not fail the catalogue for dead options that only the override causes, unless it changed the recipe or item
  concerned.

### Contract C: Holdout floor

- **Universe.** The authored structure of the Holdout production site, in every admitted structural variant.
- **Predicate.** Each floor requirement is met in every variant by a qualifying source of the same item type, or by a
  product-listed operation chain from guaranteed types.
- **Direction.** This check under-approximates sources so random loot never counts. If one variant has a hammer and
  another has a sledge, neither type is guaranteed; this is deliberately stricter than the capability it protects.
- **Limits.** Stock checks inside the floor use the same fractional balance model as Contract A. A shortfall proves the
  chain cannot be funded; a pass is a necessary condition rather than an execution schedule.
- **Zero-book** sits beside the floor and uses Contract A's logic over the full site. It starts with no recipes, no
  books and every skill at zero, then checks a mandatory product milestone list.
- **Entry point and route.** `packages/engine/src/content.ts`, `checkHoldoutStructuralFloor` and
  `checkHoldoutZeroBook`, compute Contract C; `packages/deadvox/src/cli/validate.ts`, `checkHoldoutInvariants`, reports
  it only for production starts.

### Contract D: source and sink lints

- **Universe.** The scope of the Contract A or B run whose closure it reads.
- **Predicate.** Every admitted source candidate takes part in at least one admitted operation. As a component, that
  alternative can supply its full quantity: needing two copies when only one can exist is not a sink. As a provider, a
  tool, station, housing host, vehicle mount or add-on host counts only if the runtime could use it for that operation.
  Burning solid fuel is such an operation when a reachable heat source takes the fuel and a reachable igniter can light
  it. It is an end use and produces nothing. See `packages/engine/src/core/reachability/operations.ts`,
  `buildFuelBurnOps`.
- **Meaning.** An authoring rule ("players can find this, but nothing reachable uses it"), not an impossibility proof.
- **Entry point and route.** `packages/engine/src/content.ts`, `checkSourceSinkLints`, computes Contract D;
  `packages/deadvox/src/cli/validate.ts`, `checkSingleStartCapability` and `checkCatalogueLints`, report it.

### Player-facing wording

- **Contract A:** "cannot be done from this start: …"
- **Contract B:** "authored alternative has no source: …"
- **Contract C:** "not guaranteed by the authored site: …"
- **Contract D:** "has no reachable use: …"
- **Internal:** "validator could not decide: …", never presented as a content fault.

### Approved exclusions

Contract A may stay green when the only obstacle is one of these:

1. **Joint feasibility across exclusive draws,** such as two items from alternatives of one loot roll.
2. **One plan for several goals.** Each goal is judged separately and may reuse starting stock.
3. **Order and integer packing,** including fractional batches after an operation has been admitted.
4. **Independently established enabling facts.** A goal funds its components, any same-type tool copy, its own book and
   its practice in one solve. Other tools, stations, services and items that modify practice are proven separately. A
   training or intermediate operation's own prerequisites, including acquiring the book that teaches it, are proven when
   that operation is admitted and are not charged again to a later goal's stock. This does not release a policy-retained
   item in Contract C's ablated floor rerun: every admission there, enabling ones included, must keep the retained item.
5. **Vessel packing,** fill order, overflow assignment, emptying to make room, and the fill history of one crafted
   donor. Consuming a filled vessel as a solid component is not excluded.
6. **Exact condition bins,** correlated condition rolls and finite tool-wear budgets.
7. **Vehicle and housing configuration histories:** exact wreck enumeration, cargo settling, refitting sequences
   (including restored site supports, restored filler-bearing parts, and non-conflicting multi-mount battery
   allocation), and joint housing restoration allocation (competing multi-slot reservations, cross-slot exchanges, and
   shared-spare competition across slots). Contract A still keeps finite removable stock, hand-lifting limits, actual
   integer battery energy, positive-charge checks, and unserviceable-host rejections; for housings, it still evaluates
   each seeded failure state separately, checks every requirement (including noncritical ones), accepts qualifying
   baseline parts directly, requires reachable service skills and qualities plus an attainable compatible replacement
   or repair route for each unmet slot, and rejects a single housing whose failed slot has no attainable replacement or
   repair route other than its own unfailed baseline.
8. **Energy over time:** run length, solar schedules, charge cycles, fuel shared by several machines, stopgap plans,
   and movable batteries transporting attainable stored energy charged on any available grid to another grid.
9. **Several tools sharing one energy cell,** or one tool using several cells in sequence.
10. **Spatial access:** walking routes, and keys locked behind their own doors. Placement access belongs to
    `packages/deadvox/test/authoredFixedLoot.test.ts`.
11. **Light burn and igniter cycle counts.**
12. **Supply category (iii).** This includes practice from waiting recovery, from repairs too small to be guaranteed to
    change stored condition, and from awards whose floating-point calculation or accumulation could overflow.

### Reviewer rubric

A review finding blocks only if it shows one of these:

1. **Unsound rule.** A Contract A rule rejects something the runtime allows. A synthetic counterexample blocks if it
   uses legal runtime actions, even when no shipped content exhibits it.
2. **Contract mismatch.** The code differs from a rule in this ADR.
3. **Missed claim.** A fault the contract claims to detect passes while the claim's stated precondition holds.
4. **Uncertain result shown as a verdict.** A numerical limit, validator arithmetic overflow or invalid certificate is
   reported as green or as a content fault, or a stale cache changes a result. (A possible overflow in the runtime's
   practice arithmetic is a known relaxation under exclusion 12, not a validator overflow.)
5. **Performance or test hygiene.** The ratified budget or a repository test rule is broken.

Every claimed detection states its precondition explicitly. A false green inside the approved exclusions is not a
finding; one outside the list requires a contract decision to either fix the rule or extend the list, never an automatic
solver expansion. Extra precision against an excluded false green requires owner approval; fixing an unsound rule does
not.
