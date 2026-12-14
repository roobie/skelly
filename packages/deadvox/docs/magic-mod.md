---
read_if:
  - you're planning the magic mod inspired by Cataclysm's Magiclysm, or the engine work it needs
  - you're planning the high-fantasy product the magic mod is a big piece of
  - you're writing a compatibility mod that brings the magic mod into another product, such as Deadvox
  - you're building shared character attributes, content-declared modifiers, timed effects, resource pools or traits
  - you extend authored starts with traits or other character-state owners
  - you generalize skill capability providers into a composable effect resolver
  - you're deciding what a character attribute governs, or whether a new one is needed
  - you're choosing an attribute's scale, an effect's shape, or a contest's difficulty in content
  - you're scheduling the slices that bring skills onto the resolver and attributes into play
  - you're choosing which engine verbs or content kinds the mod rules work adds first
  - you're changing how a cast is held, committed, paid, saved or replayed
  - you're authoring spell content, the with-magic scenario's grants or a spell's look fixtures
  - you're extending declared damage kinds or opening item capabilities, long jobs or creature abilities for mods
  - you add magic-owned equipment slots or change their shared body dependency
---

# Magic mod: working draft

This is a working draft of the engine gaps for a magic mod whose big inspiration is
Magiclysm, the magic mod for Cataclysm: Dark Days Ahead. The mod is not Magiclysm and does
not take its name; "the magic mod" is this draft's working name. Each gap names the closed
mechanism to open; the order says which gap unblocks which. Each section shrinks to its
reason and code cues as its gap closes, and the draft goes once every gap has its own doc
or ADR.

## Why a mod, and which products use it

Products are content stacks on one engine and mod framework, and Deadvox is one of them
(#1532). The magic mod is a big piece of a high-fantasy product, a game of its own with a
Morrowind-like feel, made of content alone; "the fantasy product" is its working name, and
its name is open. The mod is not tied to that product: a mod can serve several products,
and using it in a product it was not written for goes through compatibility mods under the
pack rules: declared dependencies, and clashes that fail closed unless a compatibility mod
resolves them. Content alone means no product-specific code: what the mod lacks is engine
work, which the gaps below scope.

Magic is outside Deadvox's tone (`DESIGN.md`, "Tone"), so the Deadvox product never ships
it. Magic reaches Deadvox in three pieces:

- **The magic mod,** product-neutral, so it stays reusable for the fantasy product.
- **A compatibility mod** carrying the Deadvox wiring: loot tables, spawns, sites, recipe
  links, and the clashes the pack rules flag.
- **A Deadvox scenario,** a start mod such as `deadvox-with-magic`, which turns both on.
  Playtesting runs through it.

Together they are fully compatible with Deadvox and synergistic with it, because the mod's
effects act on the same attribute values Deadvox's own conditions use: both depend on one
shared attribute pack (`docs/magic-mod.md`, "1. Attributes and content-declared modifiers").

Magiclysm has the same shape as Mind Over Matter, the target set by
`docs/decisions/0004-content-language.md`, "Mod rules": powers, a resource that pays for
them, exclusive schools, and scaling with practice. Closing the magic mod's gaps therefore
mostly closes the gaps that ADR already commits to, and the mod is a second, concrete
consumer for the vocabulary #313 settles.

The target follows the ADR: a mod of Magiclysm's kind, in the engine's own vocabulary, with
no Magiclysm file loading unchanged and none of its names carried over. Mechanism names in
this draft use general roles (actors, creatures), not one product's words; code cues name
symbols as they are, and the leaks those names show belong to #1532.

## What the magic mod needs

The parts it takes from Magiclysm's design, in engine terms:

- **Schools:** mutually exclusive traits that grant a starting spell and shape what the
  character learns.
- **Spells:** content entries that each select one engine effect and set its damage, range,
  area, duration and cost, with per-level scaling. Casting practices the spell.
- **Mana:** a pool whose size and recovery follow an attribute.
- **Spellbooks:** readables that teach spells.
- **Enchantments:** items that carry modifiers under a condition such as worn or wielded.
- **Elemental damage:** fire, cold and electric hits, with resistances per kind.
- **Creatures and places:** new monster types, some with abilities, and new sites.
- **Allies:** summoned or raised creatures that fight for the player character.

## Gaps, in dependency order

### 1. Attributes and content-declared modifiers

Attributes, skills and item modifiers feed the one resolver, and characters and creature
bodies hold and save their attributes. Traits (gap 4) and timed effects (gap 2) join them
as modifier sources in #1790. See `packages/engine/src/core/modifiers.ts`, `resolve`;
`packages/engine/src/core/attributes.ts`, `innateAttributes`; and
`packages/engine/src/core/inventory.ts`, `Inventory.itemModifiers`.

The design it rests on:

- **Attributes as content in a shared pack.** The attribute set lives in
  `skelly.attributes`, which Deadvox and the magic mod both depend on. If each product
  owned its own strength, a compatibility mod would have to translate one into the other,
  the opposite of synergy. An attribute is a content entry that feeds the effects that
  name it; no mechanism reads an attribute directly, so a product or mod adds an attribute
  without an engine change. A stack without the pack reads every attribute as average, so
  shared content may name attributes a stack leaves out.
- **Attributes as modified values:** an attribute has a base value plus modifiers, so an
  item or a condition can raise or lower it. This is what an enchantment's "+10 strength
  while worn" needs.
- **Modifier sources as content:** items under a condition, traits and timed effects,
  each attributed to its source so removing the source removes its modifiers.
- **One resolver for skills and attributes:** skills and attributes feed effects through
  the same resolver as modifiers, each in its own step, so a new consumer has one path
  (`docs/magic-mod.md`, "Skills and the resolver").
- **Vocabulary growth with mechanisms:** the effect list stays engine vocabulary
  (`PILLARS.md`, "Content forward compatibility"), so each later gap adds the entries its
  mechanism reads.
- **Sources on view:** the debug readout lists each attribute and each effect as it last
  resolved, with every source that moved it, so a tester sees why a number is what it is
  without reading content. See `packages/presentation/src/ui/playReadout.ts`,
  `effectsReadout`.

#### Attribute vocabulary

Each attribute owns one aptitude, with a boundary sharp enough that two attributes never
compete for the same effect:

- **Strength:** force. Melee damage, impulse and bashing, throw range, recoil, and moving furniture
  as a contest against its mass.
- **Dexterity:** the hands. Handling time (`DESIGN.md`, "Handling time"), reloading,
  applying treatment, crafting and prying speed.
- **Agility:** the whole body. Movement and sprint speed, ladders and climbing, stance
  changes, melee recovery.
- **Intellect:** learning. Practice gain, reading as a contest against a text's complexity,
  and the mana pool in the magic mod.
- **Perception:** noticing. The player's own eyes do the seeing in first person, so
  perception needs effects the game owns: hearing range and direction precision, telling
  creature types apart at a distance, and revealing hidden things such as traps and concealed
  caches by highlighting them once the character notices them, as a contest against a
  concealment value in content. Perception also gates traits that depend on keen senses.
  Without these it is a dump attribute.
- **Grit:** resolve. How much a condition impairs the character, never the condition
  itself: grit keeps a bleeding or exhausted character working, but does not clot blood or
  shorten sleep debt. Its effects are the pain knockout threshold, as a contest against
  pain, the point at which shock impairs, how hard fatigue and hunger tiers bite, the
  winded threshold, the cost of adverse surroundings, and concentration under stress
  (holding breath, steadiness while hurt, casting failure in pain).

Endurance is not an attribute. It is a group of effects (stamina maximum and recovery,
fatigue gain, the winded threshold) that strength and agility feed as the body's
adaptation, and grit feeds as the mental state that keeps a body going.

Physiology is not an attribute either. Bleeding closure, blood recovery and infection
resistance belong to traits (gap 4) and to the character's state, such as nutrition and
rest, because they are not aptitudes a person has or trains. This keeps any attribute from
being only more health.

Excluded: charisma, which waits for NPCs or factions (gap 8); and luck, because the engine
owns seeded randomness and luck works against skill.

#### Attribute scale

An attribute value is proportional potential: 100 is an ordinary adult, 200 is twice that
and 50 half, with no breakpoints. Every point is then worth the same share everywhere on
the scale, where a tabletop scale makes one point near its top a world of change. The
average is 100 rather than 10 because on a ratio scale one step is worth 1/value: at 100 a
step is about a percent and stays small even at half the average, so a small condition
nudges rather than jumps.

An attribute modifier is flat or multiplying, and content picks per source: a flat bonus
helps a weak character more in relative terms, while a multiplying one helps everyone by
the same share.

The engine owns a floor for low values. Time effects scale as 100/value, so without a
floor an action would run forever as the value nears zero.

#### Effect shapes

Each effect an attribute feeds declares its shape in content:

- **Rate or capacity:** base × (attribute / 100)^k. The exponent k is one, so doubling an
  attribute doubles what it drives, and lower only where the effect is sublinear, as
  sprint speed is and a blade's or point's damage is, since an edge leans less on the
  arm behind it.
- **Contest:** content gives the thing acted on a difficulty on the attribute's scale, and
  a content curve over attribute / difficulty sets the outcome: intellect against a text's
  complexity, perception against concealment, strength against furniture mass, grit
  against pain. Only an effect whose mechanism names a difficulty takes a contest, so a
  curve with nothing to compare against fails at load, not in the middle of an action.

Contests stand where attribute gates would. A threshold gate is a cliff, while in a ratio
contest doubling the attribute equals halving the difficulty, so even an attribute with no
physical unit, such as intellect, stays linear in what it does in the game. A hard gate is
a contest whose curve content makes deliberately steep.

#### How attributes are set

An attribute's effective value has three layers:

- **Innate:** each character and creature body holds and saves its own, and an attribute
  nothing sets sits at the scale's average. A character's innate values change only
  through the character's validated writes: the start state (gap 4) uses them, and so
  does the debug panel. Effects therefore resolve one value, with no override layer to
  keep in step, and a save keeps whatever was written. Character creation screens wait
  for mod UI (gap 9), so point-buy and other choices arrive as start-state content with
  no screen of their own in Deadvox. See `packages/engine/src/core/character.ts`,
  `Character`, and `packages/engine/src/core/attributes.ts`, `innateAttributes`.
- **Conditioned:** slow change from how the character lives, held in character state and
  saved. Strength, agility and, more slowly, dexterity train and atrophy. Grit trains and
  never falls, because hardship stays with a person. Intellect and perception have no
  conditioned layer: knowledge lives in skills, and fixed values keep them the character's
  identity and stable trait gates.
- **Current:** modifiers from conditions and items, such as pain lowering dexterity
  (gap 2) or a ring raising strength while worn.

Effects read the effective value through their declared shape. Attributes never saturate,
so stacked bonuses stay proportional; saturation lives only in skill curves and the
training soft cap.

Training comes from bodily load over sim time, not from actions. A skill is technique and
grows from successful actions; an attribute is capacity and grows from sustained exertion
that the needs and stamina sim already measures. One swing practises melee, but only
sustained heavy work moves strength. Tying training to load rather than action events
denies repeat-an-action grinding, and spending it only while the body is fed and rested
keeps it integrated over sim time as needs are, so time compression and replay stay
deterministic; see `packages/engine/src/core/needs.ts`, `stepNeeds`. Diminishing returns and a soft cap
relative to the innate value keep training from overriding who the character is.

Atrophy follows starvation and long injury, not merely a lack of training, and it has
hysteresis: the character keeps its peak conditioned value, and regaining ground below
that peak is faster than first reaching it, as a once strong body regains lost strength
quickly. The peak is therefore character state too.

Content owns training and atrophy rates, the regain speed below the peak, caps, defaults,
and which exertion trains which attribute. Code owns the exertion kinds the sim can
measure and the training integrator.

#### Skills and the resolver

Skill effects fold into the resolver; skills stay the owner of progression: practice,
levels, recipe unlocks and training activities. Mechanism capabilities select providers
without fixing their ids; see `packages/engine/src/core/capabilities.ts`, `claimed`. The resolver must
also decouple effects from their provider's tuning shape so content can combine
contributors instead of requiring one predefined skill block. Content naming the skill
driving an interaction remains valid; see `packages/engine/src/core/prying.ts`, `pryPlan`. The fold
generalizes that relationship rather than restoring fixed skill ids.

Each modified effect resolves in one pipeline:

1. **Base:** the mechanism's content value.
2. **Attributes:** each attribute the effect names scales it as a ratio, through the
   effect's shape (`docs/magic-mod.md`, "Effect shapes"). Attributes multiply and never add
   into a skill level, because a sum fed through a saturating curve would break twice the
   value being twice the potential.
3. **Skills:** each skill the effect names contributes as technique, through the effect's
   own content curve. The curve saturates, so practice has a ceiling.
4. **Modifiers:** items, traits and timed effects multiply and add on top, in factor space,
   so they can carry a character past the skill ceiling. That is the room an enchanted
   item or a superhuman trait needs.

A modifier targets an attribute or an effect. One on an attribute moves the attribute's
value and so acts in step 2 through the ratio; one on an effect acts in step 4.

The engine owns each effect's true bounds, such as a duration staying positive; content
cannot lift them (`PILLARS.md`, "Content forward compatibility"). A curve sits at the
effect's content site, keyed by the role of the skill feeding it, not on the skill, so a mod
can feed an existing effect from a new skill, as a spellcraft skill feeds casting failure, or
an existing skill into a new effect, without editing the other's content. One curve form
covers every tuned shape (a saturating factor, interpolation from skill zero to expert, a
minimum plus a range) because each is a factor on a base that runs from one at skill zero to
an expert value. The engine knows which way each effect gets better and refuses a curve that
turns practice against it, so more skill never slows an action or worsens an outcome. A role
no skill provides feeds nothing, so the base stays the skill-zero value. See
`packages/engine/src/core/modifiers.ts`, `SkillCurve` and `skillFactor`; and
`packages/engine/src/core/schema/skillFeeds.ts`, `skillFeeds`.

Practice runs through the same resolver: practice gain is a modified effect, which is
intellect's main consumer outside magic. Each training activity names the skill it trains in
content, so no award names a skill in code.

Progression thresholds are content too: the level range, the practice a legendary level
needs, whether the legendary level has effects or is vanity, and the default training
ceiling. Code keeps the mechanism, that levels are whole numbers, practice only
accumulates and a ceiling stops it, and checks saved levels against content. See
`packages/engine/src/core/character.ts`, `Character.awardPractice` and `skillEffectLevel`.

Tests assert properties such as more skill or a higher attribute never slowing an action
and the bounds holding, not tuned numbers, so a curve or exponent can be retuned freely; see
`packages/engine/test/skillCurves.test.ts` and `packages/engine/test/attributes.test.ts`.

#### Slices

Gap 1 lands in three slices, in order:

1. **Skills onto the one resolver:** skill effects resolve as modified effects with
   content curves before attributes land, so no consumer gains a second input path only to
   lose it. See `packages/engine/src/core/modifiers.ts`, `modified`.
2. **Attributes go live:** the first effects are strength into melee damage and impact and
   into moving furniture as a contest against mass (`DESIGN.md`, "Moving furniture"),
   dexterity into handling time, grit into the pain knockout threshold, and intellect into
   practice gain, because each already had a mechanism to read it and together they
   exercise both shapes and the floor on time effects. Grit against pain resolves as a
   capacity on the knockout threshold: raising the threshold by grit's ratio is the same
   contest as dividing the pain by it, and it keeps felt pain one value the body owns.
3. **The three-piece skeleton:** the magic pack, the Deadvox compatibility pack and the
   with-magic scenario, with look fixtures for a melee check and a lift check. It precedes
   the other gaps because it proves the pack rules every compatibility pack needs, and a
   pack rule is cheapest to change before mods rely on it. A loot row is the smallest
   patch a compatibility pack needs, so loot rows are the first list that patches reach
   (`docs/magic-mod.md`, "Field patches in two cuts"). See `packages/mods/skelly.magic/magic-items.jsonnet`,
   `packages/deadvox/mods/skelly.deadvox.magic/loot.jsonnet`, and the lift and melee look
   fixtures that `packages/deadvox/test/magicPack.test.ts` exercises.
   The ring is worn on the finger slot, so it doesn't exclude gloves. The magic pack owns
   that slot and depends on the shared body's frames, so the body never depends on magic;
   see `docs/wear-slots.md`, "Content-owned wear slots".

Training and atrophy, perception's reveal, which needs concealment content, attribute UI
and character creation (gap 9), and the stacking order across mods (#313) come after these
slices.

### 2. Timed status effects

The magic mod's buffs, debuffs and enchantment procs need a generic effect: the modifier
carrier with a lifetime. Each lasting condition has its own owner, so nothing else can
apply one. Analgesic doses already have most of an effect's shape (an onset, peak and fade
envelope, stacking groups under a cap, aging that prunes spent doses, and presentation that
follows strength); see `packages/engine/src/core/pain.ts`, `analgesia`, `ageDoses` and `drugVignette`.

#### Effects and conditions

An effect happens to an actor and has a lifetime of its own: a painkiller, a burn, haste,
an enchantment's proc, a curse. A condition is what the body computes from its own state:
bleeding per wound, the pain level, hunger and fatigue tiers. Conditions stay with their
owners because they are physiology, but their consequences are modifiers of the same kind
an effect carries, so pain's aim penalty and a curse's aim penalty are one thing. Pain's
fixed consequences become such modifiers; see `packages/engine/src/core/pain.ts`, `painEffects`.

#### Impairment and grit

Modifiers emitted by conditions, and effect modifiers that content tags as impairment,
form the impairment layer. Grit feeds one modified effect that pulls impairment modifiers
toward no change, so it softens how much pain hampers aim without touching the pain, and
leaves poison damage or an untagged curse alone. This is the mechanism behind grit's rule
in `docs/magic-mod.md`, "Attribute vocabulary".

#### What an effect carries

- **Lifetime:** a fixed duration, an envelope like an analgesic's, or open-ended until
  removed. Each effect names the clock its lifetime and rates run on, Game or Sim, as every
  temporal field does (`DESIGN.md`, "Clocks and units"): drugs and illness follow the
  calendar, while a stun or a fight-long haste must keep its felt length under compression.
- **Stacking:** content selects one mechanism: refresh the duration, add intensity up to a
  maximum, or independent instances under a group cap as analgesics stack.
- **Modifiers** scaled by the effect's current strength, including modifiers on attributes.
- **Damage over time** as an exposure source; see `packages/engine/src/core/damageExposure.ts`,
  `DamageExposures`.
- **Rules the existing owners hard-code,** as content selections: refusing time
  compression, as heavy bleeding does, and interrupting long actions, as a critical need
  does; see `packages/engine/src/core/needs.ts`, `CriticalRule`.
- **Removal groups,** so a cure or a dispel names a group rather than an effect id.
- **Body cues** for presentation (`INTERFACE.md`, "Diegesis and development"); a list of
  effects is at most a toggleable meta element.

Effects are applied by used items, landed creature moves, spells, rules (#313) and another
effect's expiry, which chains poison into weakness. Rolls happen at application and the
engine draws them (`docs/decisions/0004-content-language.md`, "Mod rules").

#### State and actors

Each actor saves its active instances (effect, source, age, intensity), pruned when spent.
Aging is closed-form, so compressed and ticked time agree, as `packages/engine/src/core/pain.ts`,
`fadeAcute`, and `DamageExposures` already do. Effects are actor-generic from the start:
spells put fire, slowness and stuns on creatures, and a creature with no effects costs
nothing. Creature stagger can later move onto effects; see `packages/engine/src/core/actorState.ts`, `staggerSimSeconds`.

Analgesics are the first consumer: the mechanism must express painkillers before magic
relies on it.

### 3. Resource pools

Body bindings and explicit start grants share one actor resource store. Loading a pool
alone grants nothing, so a body resource does not give a nonmagic character an empty mana
meter. Start initialization follows attributes, skills and equipment because a full grant
must use the actor's resolved capacity. See `packages/engine/src/core/startState.ts`,
`applyStartState`, and `packages/engine/src/core/resourcePools.ts`, `ResourcePools`.
Inventory change detection serializes only its declared view data, not the owner: the
resource graph refers back to its actor. See `packages/presentation/src/ui/inventoryScreen.ts`, `update`.

Recovery content names its clock. Stamina keeps Sim time so clock-ratio changes do not
alter recovery relative to exertion; mana uses Game time because it returns over the
character's day. Both use the same arithmetic and modifier resolver, so later skill and
condition feeds do not need a second implementation. Condition feeds belong to their
consumer, not the global item modifiers: being worn must not also penalize unrelated
learning or mana. See `packages/engine/src/core/schema/pools.ts`, `PoolSchema`, and
`packages/engine/src/core/modifiers.ts`, `resolve`.

Hunger, thirst, fatigue and blood stay with their condition owners
(`docs/magic-mod.md`, "Effects and conditions"); battery charge stays on items. The body's
winded threshold is a share of resolved capacity, keeping run, block and held-breath
admission proportional as capacity changes. Costs remain absolute. A zero capacity
disables sprint and displays an empty share rather than a nonfinite ratio. See
`packages/engine/src/core/body.ts`, `exertion`, `windedBelow` and `canExert`.

#### Spending

A cast's pool cost uses the checked expression context at the pre-award ability level,
so pricing and the effect agree even when the cast earns a level. An unaffordable spend
refuses without changing state; the gameplay commit, not successful rule evaluation,
owns payment. See `packages/engine/src/core/abilities.ts`, `resolveAbilityCost`, and
`packages/engine/src/game/castCommit.ts`, `commitCast`.

#### State

A pool saves amount and remaining depletion delay, not a derived maximum. Excess drains
gradually after a maximum falls, so changing aptitude neither destroys saved effort nor
turns it into exertion. Loading never grants or refills resources, and a missing required
body resource is invalid. Active exertion pauses its own refill and delay without
suppressing other pools. See `packages/engine/src/core/resourcePools.ts`, `recover` and
`restore`, and `packages/engine/src/game/session.ts`, `createSession`.

#### Remaining composition

Creature resources need an actor-owned store and snapshot owner, not the player's grants
or a human Character assigned to every creature. Overdraw and additional emptying
consequences require an explicit policy before becoming pool mechanics. Climbing remains
free: a climbing cost and exhaustion response require a maintainer decision rather than
being inferred from exertion's other consumers.

Body-resource costs must remain with `packages/engine/src/core/body.ts`, `Body`, so blood
spent on a ritual retains ordinary shock, bleeding and recovery. Exertion-based attribute
training belongs to the conditioned layer (`docs/magic-mod.md`, "How attributes are set"),
not to ability practice. Bodily mana cues remain a content/presentation decision before
adding a dedicated bar (`INTERFACE.md`, "Diegesis and development").

### 4. Traits and start state

Normal start kits, known abilities and pools are content; see
`packages/engine/src/core/startState.ts`, `applyStartState`, and
`docs/url-mods.md`, "Start state in mods". Traits still need a content mechanism because
schools grant them at the start and mutation changes them during play. Deadvox's mutation
pressure spreads outward from its labs (`DESIGN.md`, "Points of interest"), so that
mechanism has a consumer outside magic and need not wait for it.

#### What a trait carries

- **Modifiers:** a trait is the main long-lived modifier source, such as a fast healer, a
  clotting disorder or a school's affinity.
- **Grants:** pools, abilities and effects. A school grants the mana pool, so a character
  without magic carries no empty pool.
- **Requirements:** attribute and skill levels, and other traits held or not held, so
  perception gates sense traits and intellect can gate a school through one mechanism.
- **Exclusive groups:** schools are one group, and a body is not both a fast and a slow
  healer.
- **Lines:** a trait can replace the one before it, which gives mutation chains and
  attunements in the manner of Magiclysm's, which need levels in two schools.
- **Body cues:** a mutation shows on the body before any list names it.

#### Gaining and losing traits

Each route is a trigger, and every gain rechecks requirements, exclusive groups and lines:

- **Start state:** grants traits once.
- **Earned:** requirements met and a trigger fired, such as reading a text, a ritual or a
  skill level. Content selects per trait whether it arrives when the trigger fires or is
  offered as a choice; a choice needs UI, so it waits for mod UI (gap 9) as creation
  screens do.
- **Mutation:** exposure accumulates as a condition the body owns, rising near lab sites
  and falling slowly. Crossing a threshold draws a gain by weight from a trait category,
  respecting lines and exclusive groups; the engine draws the roll at the threshold.

Requirements are checked at gain against innate plus conditioned values, never current
ones, so a drink or pain never makes a held trait lapse. A held trait stays held until a
cure removes it, a line replaces it, or an effect suppresses it for the effect's lifetime
without removing it, as a dispel or a serum does.

Each held trait is saved with its source and when it was gained, so a removal knows what
it undoes and a save shows how the character came to be. Known traits show on the skills
tab (`packages/presentation/src/ui/inventoryTabs.ts`); a mutation surfaces through the body first, so it is
noticed before it is named.

### 5. Mod infrastructure

The magic mod adds content to whichever product it serves (spellbooks in loot, schools in
the start flow): through its own packs in the fantasy product, and through a compatibility
mod in a product it was not written for, such as Deadvox. Most of the mod is new entries,
which need only the content kinds of the other gaps. Gap 4 already removed one patch: a
school grants the mana pool, so no player entry is patched.

#### Packaging

The magic mod and the fantasy product ship first as bundled packs in the repository, as
Cataclysm ships Magiclysm. That keeps folder and URL mods, browser Jsonnet and the mod
authoring tool (`docs/decisions/0008-mod-authoring-tool.md`) off the critical path.
A bundled pack is a directory with its own manifest, and a pack that ships assets has its
own asset manifest, which validation checks as it checks the base pack's
(`packages/engine/src/core/assets.ts`, `validateManifest`; `src/cli/validate.ts`, `validate`).
The magic pack ships no assets: its items take models from the arcana release, which
consumes the magic pack's items (`packages/mods/skelly.arcana/models-arcana.content.ts`). A new
pack has no release namespace of its own, and a shared release keeps the model in one place.

#### Pack requirements

A pack declares the packs it requires, and admission refuses a stack that lacks one
(`docs/pack-split.md`, "Layers"; `packages/engine/src/core/packAdmission.ts`, `admitPacks` and
`checkPatches`).
A compatibility pack requires both the magic pack and the product it brings it into, which
is what lets it settle their clashes. The same requirement bounds patches: a pack may patch
only an entry that it or a pack it requires sets, so a patch can't reach into a pack that
merely happens to be loaded. Any setter in its requirements is enough, not only the winning
one, because a later pack that redefines the entry has already declared that override, and
an addition commutes with it.

#### Field patches in two cuts

`docs/decisions/0007-typed-field-patches.md`, "Decision" lands in two cuts:

1. **Commuting additions:** spellbooks into loot tables, sites into map pools
   (`packages/engine/src/core/schema/layouts.ts`, `MapPoolSchema`), schools into start options.
   Each needs element ids and a patch variant; see `packages/engine/src/core/schema/patches.ts`,
   `PatchSchema`. Pool choices and start options get theirs in #1796. A start's kit,
   ability and pool rows have theirs, so a compatibility mod can grant spells and their
   pool to another pack's start; see `docs/url-mods.md`, "Start state in mods".
2. **Overrides, removal and derive:** a compatibility mod overrides only where the two
   packs genuinely clash, such as a creature's weakness to fire, and its dependency on
   both is what allows it (`docs/decisions/0007-typed-field-patches.md`, "Conflicts").

The first cut serves the mod in its own product and most of a compatibility mod.

#### Rules

Rules use the typed envelope in `docs/decisions/0004-content-language.md`, "Mod rules".
Cast-rule admission and pure request resolution live in `packages/engine/src/core/castRules.ts`,
`castRuleIssues` and `resolveCastRule`; extending the event and effect vocabulary remains
part of #313. The mod needs:

- **Procs:** a hit landing has a chance to apply an effect, through an engine event and a
  random thunk.
- **Conditions beyond worn or wielded,** such as night or standing in water: a predicate
  the mod's timer checks, never a per-tick check.
- **Rituals** as sequences of chained rules.
- **Spells,** as gap 6 sets out.

The engine events it needs: an ability cast; a hit landed and taken; a kill; an effect
applied and expired; a pool emptied; a trait gained and lost; a skill level reached; and
an item worn, removed, wielded and dropped.

Modifiers stack and never set a value: they multiply and add, both commute, so every
mod's modifiers apply and load order cannot change the result. That is this draft's
position on how several mods' modifiers stack, which ADR 0004 leaves open in #313.

#### Mod state

The mod needs little mod state, at most ritual flags. Mod state excludes lists and
free-form records so its size and save shape are checkable at load, a CEL rule never
traverses a list the profile cannot bound, and no two rules dispute an element's order.
A bounded map keyed by content id, open in #313, keeps those properties because its keys
bound its size; per-altar ritual progress would need it.

Scenario calendar rules remain separate from actor cast dispatch because their owner
advances world schedules, not individual actions; see `packages/engine/src/core/eventRules.ts`,
`advanceEventRules`. A valid cast request becomes a paid, scheduled spell only through the
casting owner's commit (`docs/magic-mod.md`, "Casting").

### 6. Spells: abilities with an effect dispatch

A spell is an ability entry plus a rule body. The ability carries cost, the pool it draws
on, cast time and targeting; the body is a rule triggered by the cast, whose effects are
engine verbs. Magiclysm's spell effect types, which the mod follows, are what ADR 0004
calls engine verbs, and per-level scaling, such as damage rising by a step per level, is
an effect argument, so spells are the first heavy consumer of #313's rule format rather
than a parallel system.

Which abilities an actor knows, each with its level and practice, is engine state like
skills, because engine mechanisms read it: cast dispatch, the quickbar, trait grants
(gap 4), practice and the spell list. Mod state is for a mod's own rule bookkeeping that
no mechanism reads.

An ability levels on its own progression, capped per ability, because a spell's power
curve is the spell author's and not the skill ladder's. Its practice gain still resolves
through the effect skills use, so whatever speeds learning speeds both. See
`packages/engine/src/core/character.ts`, `awardAbilityPractice`.

#### The first spell

The magic missile's ability and cast rule share one source with the levels its look
fixtures cast at, so retuning the curve moves the fixtures with it; see
`packages/mods/skelly.magic/magic-missile.libsonnet`, `levels`. Its missiles deal an
existing declared physical kind until #1532 settles which targets an elemental kind
applies to (`docs/magic-mod.md`, "7. Open damage kinds"). The focus that casts it is an
ordinary item whose casting capability names the ability, so a mod makes any item a focus
without an engine change; see `packages/engine/src/core/schema/items.ts`, `casting`.

#### Casting

A cast is retained: the focus stays in its hand from press to release, so a cast takes no
part in the throw transfer and needs neither a landing spot nor a thrown item's checks. See
`packages/engine/src/game/castCharge.ts`, `CastCharge`. The chosen hand's casting capability
also wins in throwing stance, so selecting a focus never silently throws it or borrows
another hand. Noncasting items keep the ordinary throw transfer; see
`packages/engine/src/game/commandRouter.ts`, `sessionControls`.

Preparation is transient and unpaid, so it is not saved: losing it on load costs nothing,
and a load never pays for or flies a cast nobody released. A release records the attempt
and commits it at the next player tick through the one session commit that a replay also
uses, so a replayed cast lands on the same tick and pays exactly once. See
`packages/engine/src/game/session.ts`, `releaseCast`, and
`packages/engine/src/game/replayCommands.ts`, `castCommitPayload`.

The world moves between release and commit, so the commit checks everything again,
including whether the character can still act. A queued release cannot outlive that
permission. The fixed refusal order keeps replay consistent with live play, and a refusal
changes nothing. See `packages/engine/src/game/castCommit.ts`, `commitCast` and `CastRefusal`.

- **Pre-award scaling:** the cast's cost and volleys resolve at the level it had before
  the practice it earns, so a levelling cast is priced and flown at one level.
- **Single payment:** an accepted cast pays its cost and earns its practice once, however
  many volleys and shots its rule makes, so content can split a spell into several effects
  without multiplying its price.
- **Fizzle:** a rule whose condition yields no volley refuses the cast and charges nothing,
  so a condition the player cannot see never becomes a hidden cost.

A paid volley and its shots in flight are saved actor-system state, because the cast was
paid for and a load must neither refund nor repeat it; for the same reason a volley keeps
launching after its focus leaves the hand. A shot's travel each step ends at the edge of
the active actor zone, so an authored range never makes work where nothing is simulated.
Each shot carries the damage kind its rule names, so an elemental school needs no new
code once #1532 settles which targets a kind applies to. See
`packages/engine/src/core/castVolleys.ts`, `advanceCastProjectile`, and
`packages/engine/src/core/actorSystem.ts`, `scheduleCastVolleys`.

#### The with-magic scenario

The scenario hands the Deadvox default start the focus, the spell and its mana through a
starts patch rather than a start of its own, so the run still begins where the product's
default start puts it and a later change to that start reaches magic runs too. Without the
scenario the magic packs grant nothing, because a character holds a pool or ability only
when its start grants one. The scenario and the missile looks share one set of grant rows,
so a look casts with the gear a player starts with; see
`packages/deadvox/mods/skelly.deadvox.scenario.with-magic/magic-grants.libsonnet`, `grants`.
The low and high looks differ only in the spell's level, so the volleys they show compare
directly; see `packages/deadvox/mods/skelly.deadvox.scenario.with-magic/missile-look.libsonnet`, `look`.
The point-blank look puts a target nearer than a missile flies in one actor step, so it
shows a missile that strikes in the step it launches; see the same file, `pointBlank`.
Open them with `?start-mod=skelly.deadvox.scenario.with-magic.missile-low#{debug:true}`,
`?start-mod=skelly.deadvox.scenario.with-magic.missile-high#{debug:true}` and
`?start-mod=skelly.deadvox.scenario.with-magic.missile-point-blank#{debug:true}`, since their
starts are debug-only fixtures.

Parts to reuse:

- **Blast falloff and sight:** `packages/engine/src/core/explosive.ts`, `blastShare` and `inSight`.
- **Arcing projectile:** `packages/engine/src/core/acidGlob.ts`, `advanceAcidGlob`.
- **Block changes for earthshaping:** `packages/engine/src/core/world.ts`, `World.setBlock`.
- **Retained item use:** `packages/engine/src/game/primaryAction.ts`, `CAPABILITY_DISPATCH`, and
  `packages/engine/src/game/castCharge.ts`, `CastCharge`, keep casting distinct from throw force.
- **Cast progress:** `packages/presentation/src/ui/hud.ts`, `renderHandling`.

Closed lists to open:
- **Puddles and blasts:** puddles are typed to the spit ability and blasts to explosives;
  see `packages/engine/src/core/actorSystem.ts`, `ActorSystem.detonate`. A spell that
  leaves either needs an effect payload and a damage kind per blast.
- **Book outcomes:** reading only teaches recipes; see `packages/engine/src/core/bookReading.ts`.
- **Quickbar:** it binds items only; see `packages/engine/src/game/quickbar.ts`.

### 7. Open damage kinds

Elemental schools need new damage identities without new code enumerations.
Declarations and class admission belong to `packages/engine/src/core/schema/damageKinds.ts`,
`DamageKindSchema`, and `packages/engine/src/core/damageContent.ts`, `checkDamageKinds`. Actor
resistance is keyed by kind and region; see `packages/engine/src/core/actorSystem.ts`, `damageToActor`.
Naming an elemental kind is not enough to make every target support it. #1532 must
settle target applicability before extending body or terrain response domains; see
`docs/pack-split.md`, "Hard cases".

The magic mod still needs composable response ownership: adding a kind should not
require competing mods to replace one another's body tables. The effect resolver
should supply that composition rather than introducing a second injury system;
see `docs/magic-mod.md`, "Skills and the resolver". One hit retains one kind, while
an enchantment's proc applies a separate effect. Keeping those operations separate
preserves wound ownership and lets a weapon's physical strike coexist with burning.

Kind-selected actor effects, cause wording, sounds, decals and body cues need their
own content owners before magic uses them. Presentation follows `INTERFACE.md`,
"Text". Ignition, freezing and conduction remain engine work outside this draft:
a declared name cannot manufacture an unsupported world reaction.

### 8. Creature abilities, factions and allies

Creature stats are content, but abilities and body models are closed code lists, and the
AI targets only the player character; see `packages/engine/src/core/schema/actors.ts`, `ACTOR_ABILITIES`;
`packages/engine/src/core/actorModels.ts`, `BODY_PLANS`; and `packages/engine/src/core/actorState.ts`, `AgentMode`.
Summons and raised dead need factions and target choice, the deepest change here, so it
comes last.

### 9. UI and world presentation

- **Spell list:** the inventory tabs are a closed list; see `packages/presentation/src/ui/inventoryTabs.ts`.
- **Mana readout:** the existing optional meta stats readout includes only the character's
  held pools, so nonmagic characters gain no empty meter; see
  `packages/presentation/src/ui/playHud.ts`, `playNeedsText`. A dedicated mana bar still
  depends on settling bodily cues under `INTERFACE.md`, "Diegesis and development".
- **Transient light:** a cast shot's glow, trail and impact flash are presentation only:
  they borrow the light pool's free item slots as the acid sac's glow does, so they cost no
  extra shader lights and leave saves and replays untouched, but light nothing the
  simulation sees. See `packages/presentation/src/render/castShots.ts`, `CastShots`. The
  flash draws from the end the simulation reports for each shot, not from a shot leaving
  the shots in flight, because a shot that strikes or runs out in the step it launches
  never joins them; the report is an unsaved per-step hook, so it changes no save or
  replay. See `packages/engine/src/core/castVolleys.ts`, `CastShotEnd`. A light
  spell that lets actors or the player see needs a world light source that is not an item
  or a fixture; see `packages/engine/src/core/illumination.ts`, `IlluminationScene`.
- **Mod UI by content:** mods bring screens and widgets through content alone, with no
  engine change, so a start flow, a spell list or a mana readout is mod content rather
  than a closed code list. `docs/decisions/0004-content-language.md`, "Mod rules", defers
  mod UI to a spike once #313 settles the expression language.

## Order

Attributes, condition/effect composition, pools and traits serve Deadvox as well as magic,
so their shared owners must not become spell-specific mechanisms. The first aimed spell
uses the checked cast-rule vocabulary and additive start grants; broader spell effects
still depend on the #313 vocabulary and the remaining field-patch composition. Damage-kind
target applicability waits on #1532 rather than following merely from a new name. Allies
come last because they require target and faction ownership beyond a player-cast effect.
