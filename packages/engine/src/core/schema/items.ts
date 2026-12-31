import { MaterialSchema } from '@skelly/thing-core/materials';
import { ModelPointSchema } from '@skelly/thing-core/schema';
import {
  array,
  check,
  finite,
  gtValue,
  type InferOutput,
  integer,
  literal,
  maxLength,
  maxValue,
  minLength,
  minValue,
  nonEmpty,
  nullable,
  number,
  optional,
  picklist,
  pipe,
  record,
  safeInteger,
  strictObject,
  string,
  tuple,
  union,
  variant,
  boolean as vBoolean,
} from 'valibot';
import { BLAST_MATERIAL_TARGETS } from '../blastSelection.ts';
import { BODY_REGIONS } from '../body.ts';
import { MELEE_MOTIONS } from '../meleeMotion.ts';
import { MELEE_PROFILES } from '../meleePose.ts';
import { MODIFIED_EFFECT_NAMES } from '../modifiers.ts';
import { POWER_UNITS } from '../powerContent.ts';
import { hasReadableWords, isReadablePlainText, READABLE_TEXT_LIMIT, READABLE_TITLE_LIMIT } from '../readable.ts';
import { SKILL_LEVEL_MAX, SKILL_LEVEL_MIN } from '../skillLevels.ts';
import { capabilityField, capabilitySelection } from './capability.ts';
import {
  CalibreId,
  Color,
  Count,
  FirearmsSkillZeroHandlingSchema,
  Fraction,
  GameMinutes,
  GamePerHour,
  Id,
  Name,
  NonNegative,
  Positive,
  PositiveGameHours,
  PositiveGameMinutes,
  PositiveRealSeconds,
  PositiveSimSeconds,
  QualityLevel,
  range,
  SimSeconds,
  SkillLevel,
} from './primitives.ts';
import { slotted } from './ui.ts';
import { EngineVoiceSchema, TyreVoiceSchema } from './vehicleVoices.ts';

// ---- items ----

const FiniteMetres = pipe(number(), finite());

const ITEM_CATEGORIES = [
  'food',
  'drink',
  'medical',
  'tool',
  'weapon',
  'clothing',
  'bag',
  'light',
  'battery',
  'ammo',
  'material',
  'book',
  'note',
  'misc',
] as const;

/** What a fitted vehicle part provides; the game supports these, so content naming another is refused. */
const VEHICLE_CAPABILITIES = [
  /** A part that turns the wheel it carries, or one resting on it. */
  'steered',
  /** What the driver steers by; the driver's seat is the one nearest it. */
  'steering_control',
  /** The clutch pedal; its model moves from rest to pressed as the clutch opens. */
  'clutch_control',
  /** The brake pedal; its model moves from rest to pressed as the driver brakes. */
  'brake_control',
  /** The accelerator; its model moves from rest to pressed as the throttle opens. */
  'throttle_control',
  /** Gears or divides the engine's drive on its way to the wheels; it drives none itself. */
  'transmission',
  /** Carries the drive from one part to the next. */
  'shaft',
  /** The driven wheel a track runs round. */
  'sprocket',
  /** A car's sprung leg that carries one wheel. */
  'strut',
  /** A beam that carries the wheels of one end. */
  'axle',
  /** A part of a wheel's brake. */
  'brake',
  /** A link, spring, arm or steering linkage of the suspension. */
  'suspension',
  /** Makes the drive: an engine. */
  'power',
  /** What bolts onto an engine and comes off it, such as an alternator or a radiator hose. */
  'engine_accessory',
  /** A section of the run that carries an engine's fumes away. */
  'exhaust',
  'fuel',
  'battery',
  /** A lid over the engine bay, which may hide what lies under it. */
  'bonnet',
  'storage',
  'seat',
  /** A door or hatch a player gets in through. */
  'entry',
  'light',
  'glazing',
  'protection',
  /** Frame, tray or mount that other fittings rest on. */
  'structure',
  /** A road wheel, the part a vehicle rolls on. */
  'wheel',
  /** A band of links round the fittings it rests on; a vehicle on two of them steers by running them at different speeds. */
  'track',
  /** Raises heavy loads; the part names its rated load. */
  'lift',
  /** Braces a lifting vehicle against the ground; a vehicle that lifts needs one. */
  'stabiliser',
  /** A floor a cargo space can rest on (`src/core/cargoSpace.ts`, `placementRegion`). */
  'load_floor',
] as const;

export type VehicleCapability = (typeof VEHICLE_CAPABILITIES)[number];

/**
 * What every vehicle part of a kind asks, whatever vehicle carries it: a whole build's part of a kind has its work
 * written, and none heavier than a person handles by hand moves in a part job.
 */
export const VehiclePartKindSchema = strictObject({
  id: Id,
  /** The parts this row speaks for; the one row without it speaks for every part no other row names. */
  capability: optional(picklist(VEHICLE_CAPABILITIES)),
  /** The heaviest of them one person handles by hand. */
  handKilograms: Positive,
});

/**
 * What an abandoned vehicle is missing and how what is left has fared, for vehicles parked in this state. A group of
 * parts is named by the word its items give themselves, else by a capability they have; a part in no group named here
 * stays on. See `packages/deadvox/docs/vehicles.md`, "Wrecks".
 */
export const VehicleStateSchema = strictObject({
  id: Id,
  /** How far one vehicle's luck moves all its chances, from none to as far as each can go without its mean moving. */
  severitySwing: Fraction,
  groups: record(
    Id,
    strictObject({
      /** The chance a part of the group is gone. */
      gone: Fraction,
      /** The group goes or stays as one, as a set of wheels does. */
      together: optional(literal(true)),
      /** The chance a part left that opens stands open. */
      standsOpen: optional(Fraction),
      /** With a part of any of these groups gone, a part of this one left that opens stands open. */
      openWhenGone: optional(array(Id)),
    }),
  ),
  /** Of these groups at least one part is gone from every vehicle in this state. */
  mustTake: pipe(array(Id), minLength(1)),
  /** The condition of the parts left, a share of new. */
  condition: strictObject({ mean: Fraction, spread: Fraction }),
  /** Of the parts left, the share badly damaged instead, and their condition. */
  damaged: strictObject({ share: Fraction, mean: Fraction, spread: Fraction }),
  /** The share of tanks left dry, and the most a tank that is not holds, as a share of it. */
  fuel: strictObject({ dry: Fraction, most: Fraction }),
  /** The share of batteries left flat, and the most one that is not holds, as a share of its capacity. */
  battery: strictObject({ flat: Fraction, most: Fraction }),
  /** The chance that each thing the factory stows is still there. */
  kit: Fraction,
});

export type VehicleStateDef = InferOutput<typeof VehicleStateSchema>;

/** A named interface between a part and the places that take it. */
export const VehicleMountSchema = strictObject({
  id: Id,
  /** What a refusal calls it. */
  name: Name,
  /** What every part of this mount does. */
  capability: picklist(VEHICLE_CAPABILITIES),
});

export type WearSlot = string;

export const Cells = pipe(Count, minValue(1, 'must be at least 1'));

/** Width and height in inventory cells. */
const Area = tuple([Cells, Cells]);

const PocketSchema = pipe(
  strictObject({
    name: optional(Name),
    layout: optional(picklist(['grid', 'pile'])),
    grid: optional(Area),
    /**
     * The stowage slot of the owner's model this pocket is (`packages/skelly-assets/docs/decisions/0017-stowage-slots.md`):
     * it seats one item, by a word the slot accepts. Its id is a save contract.
     */
    slot: optional(Id),
    /** Sim seconds to take an item out or put one in, before the per-cell part. */
    handlingSimSeconds: SimSeconds,
  }),
  check(
    (pocket) => (pocket.layout === 'pile' ? pocket.grid === undefined : pocket.grid !== undefined),
    'a grid pocket needs a grid; a pile pocket has no grid',
  ),
);

export const ContainerSchema = strictObject({
  takeSound: optional(Id),
  /** Only these item types may be put in any pocket; absent accepts every type. */
  accepts: optional(pipe(array(Id), nonEmpty('needs at least one accepted item'))),
  pockets: pipe(array(PocketSchema), nonEmpty('needs at least one pocket')),
  maxCount: optional(Count),
  maxMassGrams: optional(Positive),
  maxVolumeCm3: optional(Positive),
  /** Stockpiling saves space without making a material stack carryable as one item. */
  stockpile: optional(literal(true)),
  /** Why its pockets need more than the inventory width tuning allows. */
  wideReason: optional(pipe(string(), nonEmpty('must not be empty'))),
});

/** What makes a container a holder: it admits contents by their `form` (`packages/deadvox/DESIGN.md`, "The item model"). */
const HolderSchema = strictObject({
  forms: pipe(array(Id), nonEmpty('needs at least one form')),
  /** Holds one content type at a time. */
  oneKind: optional(literal(true)),
  /** Takes nothing in once spawned, as a pressed-out blister card. */
  refill: optional(literal(false)),
});

/** A kind of solid contents (tablet, powder), which holders admit by; a holder's refusal names it. */
export const FormSchema = strictObject({
  id: Id,
  name: Name,
  /** How much a holder holds, in this form's unit, as its details line shows it. */
  countLine: slotted(['count']),
});

/**
 * How a kind of gear sits in water: dense gear drags a swimmer down, light or sealed gear holds them up, whatever the
 * total weight. An item names its class, or takes the one claiming its category; one neither covers swims as neutral.
 */
export const BuoyancyClassSchema = strictObject({
  id: Id,
  /** Net lift in water per gram carried: positive floats, negative sinks; -1 would be infinitely dense. */
  liftPerGram: pipe(number(), finite(), gtValue(-1)),
  categories: optional(array(picklist(ITEM_CATEGORIES))),
});

const WearableSchema = pipe(
  strictObject({
    slot: Id,
    figureFit: optional(Id),
    viewModel: optional(
      strictObject({
        model: Id,
        tint: Fraction,
        darkening: Fraction,
      }),
    ),
    /** 0–100: how much it slows and hampers you. */
    encumbrance: pipe(NonNegative, maxValue(100, 'must be 0 to 100')),
    warmth: optional(pipe(NonNegative, maxValue(100, 'must be 0 to 100'))),
    wearPerDamage: optional(NonNegative),
    sharpGroundProtection: optional(Fraction),
    protects: optional(record(Id, pipe(NonNegative, maxValue(1)))),
    /** Damage kinds that neither reach the wearer through it nor wear it (`packages/deadvox/DESIGN.md`, "Worn coverage"). */
    imperviousTo: optional(
      pipe(
        array(Id),
        check((kinds) => new Set(kinds).size === kinds.length, 'impervious damage kinds must be unique'),
      ),
    ),
  }),
  check(
    (wearable) => !(wearable.imperviousTo ?? []).some((kind) => wearable.protects?.[kind] !== undefined),
    'protected damage kinds must not also be impervious',
  ),
);

const FoodSchema = pipe(
  strictObject({
    /** Kilocalories. */
    calories: NonNegative,
    /** Millilitres of water it gives. */
    water: NonNegative,
    /** Sim seconds to eat or drink one. */
    consumeSimSeconds: PositiveSimSeconds,
    /** Game hours until it spoils; absent means it keeps. */
    rotsAfterGameHours: optional(PositiveGameHours),
    /** Share of `rotsAfterGameHours` after which it reads as going off; required for food that spoils. */
    goingOffFraction: optional(pipe(Positive, maxValue(1, 'must be at most 1'))),
    /** Health lost to eating it once rotten; required for food that spoils. */
    poisonHealth: optional(Positive),
  }),
  check(
    (food) =>
      food.rotsAfterGameHours === undefined
        ? food.goingOffFraction === undefined && food.poisonHealth === undefined
        : food.goingOffFraction !== undefined && food.poisonHealth !== undefined,
    'food that spoils needs goingOffFraction and poisonHealth, and food that keeps has neither',
  ),
);

/** The blow a tool lands on a terrain cell each strike of a cut; the cell's resistance decides whether it cuts. */
const ToolCutSchema = strictObject({
  strength: Positive,
  damageKind: Id,
  strikeIntervalSimSeconds: PositiveSimSeconds,
  /** Plays on each strike; it must alert hearing. */
  strikeSound: Id,
});

const ToolSchema = strictObject({
  /** Quality levels, such as { "prying": 2 }. */
  qualities: record(Id, QualityLevel),
  cut: optional(ToolCutSchema),
});

/**
 * The slot takes one swappable consumable component the device draws down, a light while lit and a tool while working.
 * It names no kind of consumable, so a worn part can be one as a battery or a gas cartridge is.
 */
const ConsumableSlotSchema = pipe(
  strictObject({
    /** The consumable item types that fit. */
    accepts: pipe(array(Id), nonEmpty('needs at least one accepted consumable')),
    /** The consumable a new device comes with fitted; absent, a new one comes empty. */
    comesWith: optional(Id),
    swapSimSeconds: PositiveSimSeconds,
    /** Fill drawn per Game hour of drawing, in the consumable's own units. */
    drainPerGameHour: GamePerHour,
  }),
  check(
    (slot) => slot.comesWith === undefined || slot.accepts.includes(slot.comesWith),
    'the consumable it comes with must be one it accepts',
  ),
);

/** What a device's consumable slot draws down. */
const ConsumableSchema = strictObject({
  /** Fill when full, in the units its device's `drainPerGameHour` and a forcing method's `fuel` spend. */
  capacity: Positive,
  rechargeable: optional(strictObject({ microjoulesPerCharge: pipe(number(), safeInteger(), minValue(1)) })),
});

/** Holding the attack past the wind-up builds a stronger strike. Doc: `packages/deadvox/docs/charged-attacks.md`. */
const MeleeChargeSchema = strictObject({
  /** Sim seconds of holding that reach the full charge; holding longer adds nothing. */
  fullSimSeconds: PositiveSimSeconds,
  /** Shapes the build-up: the charge level is the held share of `fullSimSeconds` raised to this power. */
  curveExponent: Positive,
  /** Damage multiplier at the full charge; a partial charge scales linearly towards it. */
  damageMultiplier: Positive,
  /** Impulse multiplier at the full charge; a partial charge scales linearly towards it. */
  impulseMultiplier: Positive,
  /** Extra stamina a full charge costs on release, scaled by the charge level. */
  stamina: NonNegative,
});

export type MeleeCharge = InferOutput<typeof MeleeChargeSchema>;

const WeaponSchema = strictObject({
  melee: strictObject({
    motion: picklist(MELEE_MOTIONS),
    damage: Positive,
    /** Metres beyond the player's hand; the arm's reach is added when swinging. */
    reach: Positive,
    /** Sim seconds between swings. */
    cooldownSimSeconds: PositiveSimSeconds,
    stamina: NonNegative,
    /** Share of the cooldown a swing winds up before contact, capped by `windupCapSimSeconds`. */
    contactFraction: Fraction,
    /** The longest wind-up before contact, in sim seconds. */
    windupCapSimSeconds: PositiveSimSeconds,
    /** Impulse delivered by a melee hit, in N·s; it is also the strike's strength against a door. */
    impulse: NonNegative,
    /** Condition lost when this weapon lands a melee hit. */
    wearPerHit: optional(Fraction),
    /** Overrides the weapon class's per-hit damage spread. */
    damageVariance: optional(Fraction),
    /** Overrides the weapon class's head-hit damage multiplier. */
    headDamageMultiplier: optional(Positive),
    /** Overrides the weapon class's limb-hit damage multiplier. */
    limbDamageMultiplier: optional(Positive),
    /** Overrides the weapon class's swing-speed multiplier. */
    speedMultiplier: optional(Positive),
    swingSound: Id,
    hitSound: Id,
    /** Played over the hit, such as a metal ring for a metal weapon. */
    hitLayerSound: optional(Id),
    type: Id,
    charge: optional(MeleeChargeSchema),
  }),
});

/** The bare-handed attack, which no item supplies. */
const UnarmedAttackSchema = strictObject({
  swingSound: Id,
  hitSound: Id,
  motion: picklist(MELEE_MOTIONS),
  /** Metres beyond the player's hand; the arm's reach is added when swinging. */
  reach: Positive,
  /** Sim seconds between swings. */
  cooldownSimSeconds: PositiveSimSeconds,
  stamina: NonNegative,
  contactFraction: Fraction,
  windupCapSimSeconds: PositiveSimSeconds,
});

/** The natural weapon a body strikes with: the damage, its kind and the impulse of one blow. */
const MeleeBodySchema = strictObject({ damageKind: Id, damage: Positive, impulse: NonNegative });

const hasSwingFields = (meleeClass: {
  readonly damageVariance?: number | undefined;
  readonly headDamageMultiplier?: number | undefined;
  readonly limbDamageMultiplier?: number | undefined;
  readonly speedMultiplier?: number | undefined;
}): boolean =>
  meleeClass.damageVariance !== undefined ||
  meleeClass.headDamageMultiplier !== undefined ||
  meleeClass.limbDamageMultiplier !== undefined ||
  meleeClass.speedMultiplier !== undefined;

/**
 * A class with a pose is swung by a held weapon or the fists, and carries the four swing fields a swing reads. A
 * body-only class, which an actor's moves and bashes name, has a body and none of them: nothing reads them there.
 */
export const MeleeClassSchema = pipe(
  strictObject({
    id: Id,
    capability: capabilityField('meleeClasses'),
    /** The swing a held weapon of this class draws; a body-only class is struck by no held weapon and has none. */
    pose: optional(picklist(MELEE_PROFILES)),
    /** Fractional spread applied symmetrically around base weapon damage; swung classes only. */
    damageVariance: optional(Fraction),
    /** Swung classes only. */
    headDamageMultiplier: optional(Positive),
    /** Swung classes only. */
    limbDamageMultiplier: optional(Positive),
    /** Multiplies swing speed; cooldown is divided by this value. Swung classes only. */
    speedMultiplier: optional(Positive),
    /** No weapon item supplies the unarmed attack. */
    unarmed: optional(UnarmedAttackSchema),
    /** The strike of a body part rather than a held weapon; an actor's moves name it, and the player's fists carry it. */
    body: optional(MeleeBodySchema),
  }),
  check(
    (meleeClass) => (meleeClass.capability === 'unarmed') === (meleeClass.pose === 'fists'),
    'only the unarmed class selects the fists pose',
  ),
  check(
    (meleeClass) => (meleeClass.capability === 'unarmed') === (meleeClass.unarmed !== undefined),
    'the unarmed capability requires an unarmed attack, and only its claimant may carry one',
  ),
  check(
    (meleeClass) => meleeClass.capability !== 'unarmed' || meleeClass.body !== undefined,
    'the unarmed class needs a body strike for its damage',
  ),
  check(
    (meleeClass) =>
      (meleeClass.pose !== undefined) === (meleeClass.body === undefined || meleeClass.capability === 'unarmed'),
    'a class has a pose exactly when a held weapon or the fists swing it, and a body-only class has none',
  ),
  check(
    (meleeClass) =>
      meleeClass.pose === undefined
        ? !hasSwingFields(meleeClass)
        : meleeClass.damageVariance !== undefined &&
          meleeClass.headDamageMultiplier !== undefined &&
          meleeClass.limbDamageMultiplier !== undefined &&
          meleeClass.speedMultiplier !== undefined,
    'a class with a pose needs damageVariance, headDamageMultiplier, limbDamageMultiplier and speedMultiplier, and a body-only class carries none of them',
  ),
);

const RoundFeedPoseSchema = pipe(
  strictObject({
    pickupEnd: NonNegative,
    approachEnd: NonNegative,
    thumbEnd: NonNegative,
    pickupSide: NonNegative,
    pickupBelow: NonNegative,
    pickupBack: NonNegative,
    palmBelow: NonNegative,
    palmBack: NonNegative,
    thumbLift: NonNegative,
    thumbTravel: NonNegative,
  }),
  check(
    (pose) =>
      pose.pickupEnd > 0 && pose.pickupEnd < pose.approachEnd && pose.approachEnd < pose.thumbEnd && pose.thumbEnd < 1,
    'feed phases must increase strictly between zero and one',
  ),
);

export type RoundFeedPoseTuning = InferOutput<typeof RoundFeedPoseSchema>;

const FirearmSchema = strictObject({
  pump: optional(vBoolean()),
  bolt: optional(vBoolean()),
  roundLoadSimSeconds: optional(PositiveSimSeconds),
  /** Shot presentation event; every firearm selects one, so a new gun needs no code edit. */
  shotSound: Id,
  /** Shot event while a suppressor is fitted; required when the model can mount one. */
  suppressedShotSound: optional(Id),
  /** Low-frequency layer played with the shot, for a gun whose report needs more body than one recording has; skipped while suppressed. */
  shotBodySound: optional(Id),
  /** Trigger pulled on an empty chamber; absent stays silent. */
  dryFireSound: optional(Id),
  /** The trigger pull cocks the hammer itself (double action), so every empty pull clicks; otherwise only working the action re-cocks it. */
  triggerCocks: optional(vBoolean()),
  /** A bolt gun's open and close strokes; each plays on its own phase, so a bolt gun needs both. */
  boltOpenSound: optional(Id),
  boltCloseSound: optional(Id),
  rackSound: optional(Id),
  rackForwardSound: optional(Id),
  roundInsertSound: optional(Id),
  caseDropSound: optional(Id),
  /** Camera-local aim kick per committed shot, scaled by firearms control. */
  recoilKickRadians: Positive,
  /** Half-angle of the firearm's independent per-round cone; pump firearms must set zero because pellet spread owns their cone. */
  dispersionRadians: pipe(NonNegative, maxValue(Math.PI / 2, 'must be at most a right angle')),
  /** Multiplies an ammunition item's pellet spread, so the firearm owns its choke. */
  pelletSpreadScale: Positive,
  /** Optional per-gun skill-zero endpoints; absent guns use firearms-combat's shared factors. */
  skillZeroHandling: optional(FirearmsSkillZeroHandlingSchema),
  /** Reload handling times at skill 0, before the firearms skill's reload factor. */
  revolver: optional(
    strictObject({
      sounds: strictObject({ open: Id, eject: Id, pick: Id, load: Id, close: Id, cock: Id }),
      doubleActionPullSimSeconds: PositiveSimSeconds,
      doubleActionDispersionRadians: pipe(NonNegative, maxValue(Math.PI / 2)),
      recoverySimSeconds: PositiveSimSeconds,
      openSimSeconds: PositiveSimSeconds,
      ejectSimSeconds: PositiveSimSeconds,
      pickSimSeconds: PositiveSimSeconds,
      loadSimSeconds: PositiveSimSeconds,
      loadPose: RoundFeedPoseSchema,
      closeSimSeconds: PositiveSimSeconds,
      cockSimSeconds: PositiveSimSeconds,
    }),
  ),
  handling: strictObject({
    /** Taking the fitted magazine out and drawing one in; required for a magazine-fed gun. */
    magazine: optional(
      strictObject({
        removeSimSeconds: PositiveSimSeconds,
        insertSimSeconds: PositiveSimSeconds,
        changeSound: Id,
      }),
    ),
  }),
});

/** Per projectile (one rifle bullet, or each pellet); damage, push and reach are gameplay estimates, not ballistics. */
const AmmoSchema = strictObject({
  damageKind: Id,
  loadSound: Id,
  stripSound: Id,
  calibre: CalibreId,
  pellets: pipe(Count, minValue(1), maxValue(64)),
  /** Base half-angle for pellet directions; the firearm's choke scale multiplies it. */
  spreadDegrees: pipe(NonNegative, maxValue(90, 'must be at most a right angle')),
  diameterMm: Positive,
  /** Region health a projectile takes, before the actor's per-region pierce resistance. */
  damage: Positive,
  /** Push in N·s on the struck body. */
  impulse: Positive,
  /** Hitscan reach. */
  rangeMetres: Positive,
  /** Scales `damage` on a head hit; absent means 1. */
  headDamageMultiplier: optional(Positive),
  /** Sim seconds to press one into a magazine, before the firearms skill's reload factor. */
  loadSimSeconds: PositiveSimSeconds,
  /** Sim seconds to strip one out of a magazine, before the firearms skill's reload factor. */
  stripSimSeconds: PositiveSimSeconds,
});

export const BeamSpillSchema = strictObject({
  /** Off keeps the tunables authored but renders the plain cone; a mod or the hash `torchspill:true` turns it on. */
  enabled: vBoolean(),
  radiusRatio: pipe(number(), finite(), minValue(1 + Number.EPSILON)),
  intensity: pipe(number(), finite(), minValue(0), maxValue(1 - Number.EPSILON)),
});

export type BeamSpill = InferOutput<typeof BeamSpillSchema>;

/** How bright light in view flares through the goggles (`packages/presentation/src/render/nightVisionFlare.ts`,
 * `nightVisionFlare`). */
const NightVisionFlareSchema = strictObject({
  /** How hard the summed sources wash the view out; 0 turns the flare off. */
  strength: NonNegative,
  /** Metres at which a source's flare falls to half. */
  distanceMetres: Positive,
  /** A blast fireball's brightness to the goggles at the moment of the blast. */
  blastIntensity: NonNegative,
  /** Time constant of the after-image. */
  recoverRealSeconds: PositiveRealSeconds,
  /** A halo's radius at a light, as a share of the picture's size. */
  haloRadius: pipe(Positive, maxValue(1, 'must be at most 1')),
});

const NightVisionSchema = strictObject({
  /** Multiplies the scene's linear light before tone mapping. */
  gain: Positive,
  /** The colour the picture's brightness is shown in. */
  tint: Color,
  /** Peak-to-peak grain, in display-referred colour (0..1). */
  grain: Fraction,
  /**
   * The narrowed field of view: the picture darkens from `inner` to `outer` (distances from its centre, as shares
   * of its size) and by `darkening` beyond.
   */
  edge: pipe(
    strictObject({ darkening: Fraction, inner: Fraction, outer: Fraction }),
    check((edge) => edge.inner < edge.outer, 'inner must be less than outer'),
  ),
  flare: NightVisionFlareSchema,
});

export type NightVision = InferOutput<typeof NightVisionSchema>;

const LightSchema = strictObject({
  /** Metres it lights up. */
  radius: Positive,
  /** Metres from which others can see it (`packages/deadvox/DESIGN.md`, "Light"). */
  seenFrom: Positive,
  /** Point-light colour, and intensity in the light units the renderer draws and the simulation measures. */
  color: Color,
  intensity: Positive,
  /** Material glow for sources that remain visible when outside the point-light pool. */
  emissive: optional(NonNegative),
  /** Total burn in Game hours for a consumable flame/light. */
  burnTimeGameHours: optional(PositiveGameHours),
  /** Fuel units consumed per Game hour, for self-fueled sources such as a lighter. */
  fuelPerGameHour: optional(GamePerHour),
  liquidFuel: optional(
    strictObject({
      accepts: pipe(array(Id), minLength(1)),
      microlitresPerGameSecond: pipe(Positive, integer(), maxValue(Number.MAX_SAFE_INTEGER)),
    }),
  ),
  /** A cone-shaped beam; absent means light all around. */
  beam: optional(
    strictObject({
      /** Full width of the cone, in degrees. */
      angleDegrees: pipe(Positive, maxValue(180, 'must be at most 180')),
      /** Share of the cone, from its edge inward, over which the beam fades to dark; the rest is the hotspot. */
      penumbra: pipe(number(), minValue(0, 'must be at least 0'), maxValue(1, 'must be at most 1')),
      decay: NonNegative,
      spill: optional(BeamSpillSchema),
    }),
  ),
  burning: optional(
    strictObject({
      ignition: picklist(['manual', 'firestarter', 'snap']),
      douse: vBoolean(),
      sprint: picklist(['stay', 'douse']),
      stow: picklist(['refuse', 'douse', 'stay']),
      drop: picklist(['douse', 'stay']),
      relight: vBoolean(),
    }),
  ),
  /** Size of the drawn flame, in metres, standing on the model's `flame` anchor while lit. */
  flame: optional(strictObject({ heightMetres: Positive, radiusMetres: Positive })),
  /** Stays lit while worn and answers the worn-light control, so a source not in the hand needs no new key. */
  wornSwitch: optional(vBoolean()),
  /** How the view looks through it while worn, on and charged (`packages/deadvox/DESIGN.md`, "Light"). */
  nightVision: optional(NightVisionSchema),
});

const IgniterSchema = strictObject({ capacity: Positive, perIgnition: Positive });

/** A thrown charge whose fuse starts when it leaves the hand (`packages/deadvox/DESIGN.md`, "Hand grenade"). */
const ExplosiveSchema = strictObject({
  fuseSimSeconds: PositiveSimSeconds,
  /**
   * Region health taken from every region of a body whose centre the blast sees, and the push in N·s on it, both
   * falling to none at the radius.
   */
  blast: strictObject({
    damageKind: Id,
    radiusMetres: Positive,
    damage: Positive,
    materialTargets: picklist(Object.keys(BLAST_MATERIAL_TARGETS) as (keyof typeof BLAST_MATERIAL_TARGETS)[]),
    materialKind: Id,
    /** Strength applied to cells and pieces; body damage stays independent. */
    materialStrength: Positive,
    /** Most terrain and piece blow sounds (and their noise events) one detonation emits. */
    strikeSoundLimit: Count,
    impulse: Positive,
  }),
  /**
   * Seeded rays through the shot hit test; each takes `damage` from the region it strikes. Every ray is traced
   * against the bodies in range when the charge goes off, so the count sets that moment's cost.
   */
  fragments: strictObject({
    damageKind: Id,
    count: pipe(Count, maxValue(1000, 'must be at most 1000')),
    damage: Positive,
    rangeMetres: Positive,
    /** Push in N·s on the struck body. */
    impulse: Positive,
  }),
  /** Sound event at detonation; its noise draws actors. */
  sound: Id,
});

/** A trap set on the floor that springs on whatever enters its cell (`packages/deadvox/SLICE-5.md`, "Settled bear-trap rules — issue #107"). */
const TrapSchema = strictObject({
  setSimSeconds: PositiveSimSeconds,
  /** One uninterrupted bare-hands attempt; an interrupted attempt starts again from nothing. */
  disarmSimSeconds: PositiveSimSeconds,
  /** How long its jaws hold a caught leg before the victim pulls free. */
  holdSimSeconds: PositiveSimSeconds,
  /** The player's wound when it springs on them. */
  playerInjury: strictObject({ region: picklist(BODY_REGIONS), damage: Positive, kind: Id }),
  /** Health taken from a caught actor's legs, shared between those not yet destroyed. */
  actorLegDamage: NonNegative,
});

/** Tagged with its model's attachment kind, so each kind authors every effect it has and no other. */
const FirearmAttachmentEffectsSchema = variant('kind', [
  strictObject({
    kind: literal('suppressor'),
    /** Fraction of the firearm's committed recoil kick removed at full condition. */
    recoilReduction: Fraction,
    /** Condition lost per committed shot; zero means the attachment does not wear. */
    wearPerShot: Fraction,
    /** Firearms Combat level required to fit this suppressor; removing it remains open. */
    fitSkillLevel: SkillLevel,
    /** Player-facing refusal when the character lacks the fitting skill. */
    fitRefusal: Name,
  }),
  strictObject({
    kind: literal('foregrip'),
    /** Multipliers applied to the existing aim and stance response. */
    swayScale: Positive,
    recoveryScale: Positive,
    raiseScale: Positive,
    swingScale: Positive,
    wearPerShot: Fraction,
  }),
]);

export const HELD_DISPLAY_KIND = { compass: 'compass' } as const;

const HELD_DISPLAY_KINDS = Object.values(HELD_DISPLAY_KIND);

export const PILE_DISPLAY_KIND = { scatter: 'scatter' } as const;

const PILE_DISPLAY_KINDS = Object.values(PILE_DISPLAY_KIND);

const BookSchema = strictObject({
  title: Name,
  recipes: pipe(array(Id), nonEmpty('needs at least one recipe')),
  /** Game minutes spent reading. */
  readingGameMinutes: PositiveGameMinutes,
});

const readableText = (limit: number) =>
  pipe(
    string(),
    check(hasReadableWords, 'must contain non-whitespace text'),
    check(isReadablePlainText, 'must be plain text without markup or control characters'),
    maxLength(limit, `must be at most ${limit} characters`),
  );

export const ReadableSchema = strictObject({
  title: readableText(READABLE_TITLE_LIMIT),
  text: readableText(READABLE_TEXT_LIMIT),
});

export const ItemCountSchema = strictObject({ item: Id, count: pipe(Count, minValue(1, 'must be at least 1')) });

const YieldRounding = picklist(['floor', 'round', 'ceil']);

const SkillFractions = pipe(
  array(Fraction),
  minLength(2, `needs a skill-${SKILL_LEVEL_MIN} and top-skill fraction`),
  maxLength(SKILL_LEVEL_MAX - SKILL_LEVEL_MIN + 1, 'extends beyond the maximum skill level'),
  check((fractions) => fractions.every((fraction, i) => i === 0 || fraction >= fractions[i - 1]!), 'must not decrease'),
  check((fractions) => fractions.at(-1)! > fractions[0]!, 'must increase with skill'),
);

const ToolFractionBonus = pipe(
  array(Fraction),
  minLength(1, 'needs a bonus for at least one tool level'),
  check((fractions) => fractions.every((fraction, i) => i === 0 || fraction >= fractions[i - 1]!), 'must not decrease'),
);

const LiquidRecoverySchema = strictObject({
  fractions: SkillFractions,
  rounding: YieldRounding,
  toolModifier: optional(
    strictObject({
      quality: Id,
      /** Additions by tool quality level: index 0 is level 1; higher levels saturate at the last entry. */
      bonusByLevel: ToolFractionBonus,
    }),
  ),
});

const DisassemblyYieldSchema = strictObject({
  ...ItemCountSchema.entries,
  ...LiquidRecoverySchema.entries,
});

/** Taking a whole thing apart, an item or a furniture piece, so both scale their yields by one rule. */
export const RecoveryWorkSchema = strictObject({
  /** Game minutes. */
  timeGameMinutes: PositiveGameMinutes,
  /** Mechanism role; the provider's skill scales the yields, and a role with no provider adds no requirement. */
  skill: capabilitySelection('skills'),
  /** Mandatory tool qualities required for this recovery; missing any refuses recovery rather than degrading to salvage. */
  qualities: optional(record(Id, QualityLevel)),
  yields: pipe(array(DisassemblyYieldSchema), nonEmpty('needs at least one yield')),
});

const DisassemblySchema = strictObject({
  ...RecoveryWorkSchema.entries,
  liquidRecovery: optional(LiquidRecoverySchema),
});

/** What one dose of a painkiller does to felt pain (`packages/deadvox/DESIGN.md`, "Pain"); it heals nothing. */
const AnalgesicSchema = strictObject({
  /** Painkillers that share one cap; an item without a group is its own. */
  group: optional(Id),
  /** Handling time to take one dose. */
  takeSimSeconds: PositiveSimSeconds,
  /** Pain one dose takes off at its peak. */
  reliefPerDose: Positive,
  /** The most relief the group's doses give together, so a repeat dose adds less. */
  maxRelief: Positive,
  /** Game minutes for a dose's relief to rise from nothing to its peak; 0 reaches the peak on taking. */
  onsetGameMinutes: GameMinutes,
  /** Game minutes it holds at its peak. */
  peakGameMinutes: GameMinutes,
  /** Game minutes it then takes to fall back to nothing; 0 stops at once. */
  fadeGameMinutes: GameMinutes,
  /** Edge blur and darkening at a dose's peak, as a share of full; it follows the dose's relief curve. */
  vignette: optional(Fraction),
});

/** What one application does to a body wound (`packages/deadvox/DESIGN.md`, "Bleeding"). */
export const TreatmentSchema = pipe(
  strictObject({
    /** Strength: the bleeding one application closes before its roll and modifiers, in `treatmentEffort` units. */
    bleeding: optional(Positive),
    /** The infection stages one application can resolve, and its chance to. */
    infection: optional(
      strictObject({
        stages: pipe(array(picklist(['early', 'advanced'])), nonEmpty('must name a stage')),
        chance: Fraction,
      }),
    ),
  }),
  check(
    (treatment) => treatment.bleeding !== undefined || treatment.infection !== undefined,
    'must treat bleeding or infection',
  ),
);

const LiquidVolumeMicrolitres = pipe(number(), safeInteger(), minValue(0));

export const LiquidAmountSchema = strictObject({
  liquid: Id,
  volumeMicrolitres: pipe(LiquidVolumeMicrolitres, minValue(1)),
});

export const LiquidContentsSchema = union([
  strictObject({ kind: literal('empty') }),
  strictObject({
    kind: literal('filled'),
    ...LiquidAmountSchema.entries,
  }),
]);

export const LiquidSchema = strictObject({ id: Id, name: Name, densityGramsPerMillilitre: pipe(Positive, finite()) });

const VesselSchema = strictObject({
  capacityMicrolitres: pipe(LiquidVolumeMicrolitres, minValue(1)),
  accepts: union([literal('any'), pipe(array(Id), nonEmpty())]),
  initialContents: LiquidContentsSchema,
  pour: optional(
    strictObject({
      incrementMicrolitres: pipe(LiquidVolumeMicrolitres, minValue(1)),
      microlitresPerSimSecond: pipe(Positive, finite()),
    }),
  ),
});

export type LiquidContents = InferOutput<typeof LiquidContentsSchema>;

export const VEHICLE_ADDON_FACES = {
  // biome-ignore lint/style/useNamingConvention: keys are content capability words.
  load_floor: { normal: 1, tangents: [0, 2] },
} as const;

const VehicleServiceFields = {
  mount: Id,
  timeGameMinutes: PositiveGameMinutes,
  qualities: record(Id, QualityLevel),
};

/**
 * The work sites a part provides, by key: one name, or a complete name per position the site can take, so content
 * owns each name's wording and word order and the engine joins no text.
 */
const VehicleSiteNamesSchema = record(Id, union([Name, record(Id, Name)]));

/**
 * A beam that shares what its wheels meet. `articulationMetres` is the most one end may rise over the other, a height
 * rather than an angle so the beam is posed without trigonometry.
 */
const VehicleSuspensionSchema = variant('kind', [
  /**
   * A beam axle: its near and far wheel roll it about its middle. Its springs sit `springTrackMetres` apart, inboard of
   * the wheels, so a wheel pushed up tips the beam and presses the other down rather than lifting it.
   */
  strictObject({ kind: literal('solid'), articulationMetres: Positive, springTrackMetres: Positive }),
  /** A tandem bogie: on each side a beam carries the wheels of two axles and pitches about `pivot`, in the part's frame. */
  strictObject({ kind: literal('bogie'), articulationMetres: Positive, pivot: ModelPointSchema }),
]);

export type VehicleSuspension = InferOutput<typeof VehicleSuspensionSchema>;

/**
 * An anti-roll bar across the two wheels resting on the part, one on each side. For each metre one wheel's spring is
 * compressed past the other's it presses that wheel down and the other up by `stiffnessNewtonsPerMetre`, and for each
 * metre per second that difference grows by `dampingNewtonSimSecondsPerMetre`, so it resists roll and leaves a level bump
 * alone.
 */
const VehicleAntiRollSchema = strictObject({
  stiffnessNewtonsPerMetre: Positive,
  dampingNewtonSimSecondsPerMetre: Positive,
});

export type VehicleAntiRoll = InferOutput<typeof VehicleAntiRollSchema>;

/**
 * Places a part needs filled to do a job: the site `key` of the part itself, or of the part `provider` names. A build
 * that has no such place needs nothing there (`src/core/vehicleNeeds.ts`, `unfilledPlaces`).
 */
const VehiclePlaceNeedsSchema = pipe(
  array(strictObject({ key: Id, provider: optional(Id) })),
  nonEmpty('must name a place'),
);

export type VehiclePlaceNeeds = InferOutput<typeof VehiclePlaceNeedsSchema>;

/**
 * The brakes of the wheels that rest on the part, or of the track that runs round it: the most torque they hold those
 * wheels back with together, with the pedal fully down and, where the part has a handbrake, with that on. A torque,
 * not a deceleration, so the same brakes stop a laden build later. A wheel whose side lacks a part in a needed place is
 * not braked.
 */
const VehicleBrakeSchema = strictObject({
  torqueNewtonMetres: Positive,
  handbrakeNewtonMetres: optional(Positive),
  needs: optional(VehiclePlaceNeedsSchema),
});

export type VehicleBrake = InferOutput<typeof VehicleBrakeSchema>;

/** How one direction of a tyre grips: the friction it peaks at, the slip at which it does, and how far its tread yields. */
const TyreAxisSchema = strictObject({
  /** The largest force in this direction, as a multiple of the load pressing the tyre down. */
  friction: Positive,
  /**
   * The slip at which the force peaks: for the way the tyre rolls, the share by which its surface runs faster or slower
   * than the ground; across it, the tangent of the angle between where it points and where it travels.
   */
  peakSlip: Positive,
  /**
   * How far the tyre rolls or is pushed in this direction, in metres, before its force builds to most of what its slip
   * asks: the tread yields that far before the contact slides. A standing tyre holds a slope by it
   * (`src/core/vehicleTyres.ts`, `tyreCreep`).
   */
  relaxationMetres: Positive,
});

/**
 * How a tyre grips the ground. Its force in each direction grows with its slip up to that direction's friction, and the
 * two together stay within the ellipse those frictions make (`src/core/vehicleTyres.ts`, `tyreForce`).
 */
const VehicleTyreSchema = strictObject({
  longitudinal: TyreAxisSchema,
  lateral: TyreAxisSchema,
});

export type VehicleTyre = InferOutput<typeof VehicleTyreSchema>;

/** Which part-provided site a placement is: the providing part's item, its site key, and the position it takes. */
export const VehicleSiteRefSchema = strictObject({
  provider: Id,
  key: Id,
  position: optional(Id),
});

/**
 * What an engine gives: its torque at each engine speed with the throttle fully open, and the drag of a closed
 * throttle. The curve spans idle to redline, so every speed the engine runs at has a torque.
 */
const VehicleEngineSchema = pipe(
  strictObject({
    idleRevs: Positive,
    redlineRevs: Positive,
    /** Pairs of engine speed in revolutions a minute and torque in newton metres, by rising speed. */
    torqueCurve: pipe(
      array(tuple([Positive, NonNegative])),
      minLength(2, 'needs at least two points'),
      check((curve) => curve.every(([revs], index) => index === 0 || revs > curve[index - 1]![0]), 'speeds must rise'),
    ),
    /** The drag torque of a closed throttle at the redline in newton metres; it falls to nothing at idle. */
    brakingNm: NonNegative,
    /** How long the starter must be held to start a stalled engine, in simulation seconds. */
    startSimSeconds: PositiveSimSeconds,
    /** The liquid the engine burns, which every fuel tank of a vehicle it powers must take. */
    fuel: Id,
    /**
     * What turning over costs at idle revs, the engine's own friction and pumping, which grows with the revs. On the
     * simulation clock, which a car drives by: see `packages/deadvox/DESIGN.md`, "Clocks and units".
     */
    idleLitresPerSimHour: Positive,
    /** What each kilowatt-hour of work at the crank costs on top. */
    litresPerKilowattHour: Positive,
    /** The charge a start takes from the vehicle's batteries, as the engine catches. */
    startWattHours: pipe(
      Positive,
      check(
        (wattHours) => Math.round(wattHours * POWER_UNITS.amount) >= 1,
        'a start must cost at least one microjoule',
      ),
    ),
    /** The power a running engine gives back to them, on the simulation clock. */
    chargingWatts: Positive,
    /**
     * The places each job of the engine needs filled: with one empty, that job stops (`src/core/vehicleNeeds.ts`,
     * `missingForEngine`). A start needs what running does too, so a part both take is named under `run` alone.
     * `silence` names the whole path through the silencer: with one empty the engine runs open and no job stops.
     */
    needs: optional(
      strictObject({
        start: optional(VehiclePlaceNeedsSchema),
        run: optional(VehiclePlaceNeedsSchema),
        charge: optional(VehiclePlaceNeedsSchema),
        silence: optional(VehiclePlaceNeedsSchema),
      }),
    ),
    /**
     * How far the running engine carries to the dead (`src/core/vehicleNoise.ts`, `engineRadiusMetres`); an engine with
     * none is not heard.
     */
    noise: optional(
      strictObject({
        /** The radius at idle with nothing damping it, to a listener of hearing 1. */
        radiusMetres: Positive,
        /** What the redline and a full load each add, as a share of the radius. */
        revRise: NonNegative,
        loadRise: NonNegative,
        /** What the silencer leaves of the radius while every `needs.silence` place is filled. */
        silencedScale: optional(Fraction),
      }),
    ),
  }),
  check(
    ({ needs, noise }) => (needs?.silence === undefined) === (noise?.silencedScale === undefined),
    'a silencer is its places and what it leaves of the noise, together',
  ),
  check(({ idleRevs, redlineRevs }) => idleRevs < redlineRevs, 'idle must be below the redline'),
  check(
    ({ idleRevs, redlineRevs, torqueCurve }) => torqueCurve[0]![0] <= idleRevs && torqueCurve.at(-1)![0] >= redlineRevs,
    'the torque curve must span idle to the redline',
  ),
);

export type VehicleEngine = InferOutput<typeof VehicleEngineSchema>;

/** Forward ratios of engine turns to output turns, from the lowest gear, each lower than the one before. */
const GearRatiosSchema = pipe(
  array(Positive),
  nonEmpty('needs at least one gear'),
  check((ratios) => ratios.every((ratio, index) => index === 0 || ratio < ratios[index - 1]!), 'ratios must fall'),
);

/**
 * A gearbox's gears and who shifts them. An `automatic` box picks its own gear and never stalls its engine. A `manual`
 * box holds the gear the driver asks for behind a clutch that works itself (`src/core/vehicleDriveline.ts`,
 * `Powertrain`).
 */
const VehicleGearboxSchema = variant('shift', [
  strictObject({
    shift: literal('automatic'),
    ratios: GearRatiosSchema,
    reverseRatio: Positive,
    /** The share by which another gear's pull at the wheels must beat the current gear's before the box shifts to it. */
    shiftMargin: NonNegative,
  }),
  strictObject({
    shift: literal('manual'),
    ratios: GearRatiosSchema,
    reverseRatio: Positive,
    /** How long a shift leaves the drive open before the gear takes it up, in simulation seconds. */
    shiftSimSeconds: SimSeconds,
    /**
     * How long the clutch may slip under the throttle while the wheels would turn the engine below its idle, in
     * simulation seconds, before the engine stalls.
     */
    slipSimSeconds: PositiveSimSeconds,
  }),
]);

export type VehicleGearbox = InferOutput<typeof VehicleGearboxSchema>;

/** The share of the drive each output of a part that divides it takes; the shares sum to one. */
const VehicleSplitSchema = pipe(
  record(Id, Fraction),
  check((split) => Object.keys(split).length >= 2, 'needs at least two outputs'),
  check(
    (split) => Math.abs(Object.values(split).reduce((sum, share) => sum + share, 0) - 1) < 1e-9,
    'shares must sum to 1',
  ),
);

export type VehicleSplit = InferOutput<typeof VehicleSplitSchema>;

/** Where a fitting takes its drive from: the fitting that feeds it, and which output of that fitting when it splits. */
const VehicleDriveLinkSchema = strictObject({ from: Id, output: optional(Id) });

export type VehicleDriveLink = InferOutput<typeof VehicleDriveLinkSchema>;

/**
 * A change an item makes to an attribute or an effect while it is worn or wielded, so taking it off or out of the
 * hands takes the change away (`packages/deadvox/docs/magic-mod.md`, "How attributes are set").
 */
const ItemModifierSchema = pipe(
  strictObject({
    attribute: optional(Id),
    effect: optional(picklist(MODIFIED_EFFECT_NAMES)),
    multiply: optional(pipe(number(), finite('must be finite'))),
    add: optional(pipe(number(), finite('must be finite'))),
    while: picklist(['worn', 'wielded']),
  }),
  check(
    (modifier) => (modifier.attribute === undefined) !== (modifier.effect === undefined),
    'needs exactly one of "attribute" or "effect"',
  ),
  check((modifier) => modifier.multiply !== undefined || modifier.add !== undefined, 'needs "multiply", "add" or both'),
);

export type ItemModifierDef = InferOutput<typeof ItemModifierSchema>;

/** Library material names carry hyphens, unlike content ids. */
const FinishId = pipe(string(), nonEmpty('must not be empty'));

/** One entry in the finish library: a whole model material, so a mod's entry can use all a model's material can. */
export const FinishSchema = strictObject({ id: FinishId, ...MaterialSchema.entries });

export const ItemSchema = strictObject({
  id: Id,
  workInProgress: vBoolean(),
  name: Name,
  category: picklist(ITEM_CATEGORIES),
  soundsLike: optional(Id),
  weight: optional(NonNegative),
  volumeCm3: optional(Positive),
  /** Cells it takes in a grid, as [w, h]; it can be rotated. */
  size: Area,
  description: optional(string()),
  /** Extra words a player may type to find it on the inventory screen, besides its name. */
  keywords: optional(array(Name)),
  /** Identical, stateless instances stack, up to this many (nails, batteries). */
  stack: optional(pipe(Count, minValue(2, 'must be at least 2'))),
  groundHazard: optional(literal('sharp')),
  /** A material: identical instances stack up to this many inside a stockpile container; carried, `stack` still rules. */
  stockpileStack: optional(pipe(Count, minValue(2, 'must be at least 2'))),
  /** Held in both hands. */
  twoHanded: optional(vBoolean()),
  container: optional(
    strictObject({ ...ContainerSchema.entries, rigid: optional(vBoolean()), holds: optional(HolderSchema) }),
  ),
  /** A `forms` id: what kind of contents it is, so holders admit it without naming it. */
  form: optional(Id),
  /** A `buoyancyClasses` id, for gear its category's class misjudges in water. */
  buoyancy: optional(Id),
  /** A `finishes` id: the label a holder of this kind wears on its `paintable` materials. */
  labelFinish: optional(FinishId),
  /** How the contents are found: loot and stock spawn them filled in this holder, up to `count` units. */
  packaging: optional(strictObject({ holder: Id, count: Cells })),
  wearable: optional(WearableSchema),
  /** Worn on a fresh debug run when its slot is free. */
  debugStartKit: optional(literal(true)),
  modifiers: optional(array(ItemModifierSchema)),
  figureModels: optional(
    array(
      strictObject({
        model: Id,
        overTorso: optional(record(Id, Id)),
        frame: Id,
        covers: optional(array(Id)),
        pivot: tuple([number(), number(), number()]),
        at: tuple([number(), number(), number()]),
        turn: tuple([number(), number(), number()]),
      }),
    ),
  ),
  food: optional(FoodSchema),
  serving: optional(strictObject({ food: Id, empty: Id })),
  treatment: optional(TreatmentSchema),
  analgesic: optional(AnalgesicSchema),
  tool: optional(ToolSchema),
  weapon: optional(WeaponSchema),
  firearm: optional(FirearmSchema),
  ammo: optional(AmmoSchema),
  /** Sealed, non-container payload: held primary activation opens one package. */
  unpack: optional(
    strictObject({
      item: Id,
      count: pipe(Count, minValue(1, 'must be at least 1')),
      simSeconds: PositiveSimSeconds,
      qualities: optional(record(Id, QualityLevel)),
      inPlace: optional(vBoolean()),
    }),
  ),
  /** An authored yield for a finished item; never inferred from recipe alternatives. */
  disassembly: optional(DisassemblySchema),
  /** Destructive recovery outputs, independent of recipes and disassembly support. */
  salvage: optional(pipe(array(ItemCountSchema), nonEmpty('needs at least one salvage output'))),
  /** Work time to salvage; required with `salvage`, forbidden without it. */
  salvageTimeGameMinutes: optional(PositiveGameMinutes),
  /** Same role rule as `disassembly.skill`: the provider's skill scales the recovery. */
  salvageLiquidRecovery: optional(
    strictObject({ skill: capabilitySelection('skills'), ...LiquidRecoverySchema.entries }),
  ),
  light: optional(LightSchema),
  igniter: optional(IgniterSchema),
  explosive: optional(ExplosiveSchema),
  trap: optional(TrapSchema),
  readable: optional(ReadableSchema),
  paperMap: optional(literal(true)),
  /** Display capability shown in first person; later devices can share this rendering seam. */
  heldDisplay: optional(picklist(HELD_DISPLAY_KINDS)),
  /** How the item appears when it is in a ground pile. */
  pileDisplay: optional(picklist(PILE_DISPLAY_KINDS)),
  book: optional(BookSchema),
  /** Held, the item casts this ability; the ability, not the item, is what the caster must know. */
  casting: optional(strictObject({ ability: Id })),
  consumable: optional(ConsumableSchema),
  consumableSlot: optional(ConsumableSlotSchema),
  vessel: optional(VesselSchema),
  /** A working alarm clock: carried, it lets a sleep run to a chosen wake hour. */
  alarm: optional(literal(true)),
  /** Initial ADS power for a variable-power optic; constrained by its exported range. */
  opticMagnification: optional(Positive),
  opticUnityImage: optional(picklist(['world', 'source'])),
  /** Explicitly excludes an optic from fitting until its dedicated image mechanism exists. */
  opticView: optional(picklist(['unavailable'])),
  opticZoom: optional(strictObject({ step: Positive, rememberPerWeapon: vBoolean() })),
  /** Deadvox-owned handling/wear tuning for a fitted firearm attachment. */
  firearmAttachmentEffects: optional(FirearmAttachmentEffectsSchema),
  /** Fits a long gun's sling mount, so the gun can be carried on the shoulder. */
  sling: optional(vBoolean()),
  /**
   * A light mount: fits a long gun whose `lightMountSite` has the same kind, where the gun authoring tool exports no
   * rail for it.
   */
  lightMount: optional(strictObject({ kind: Id })),
  /** Where a long gun takes a `lightMount` of the same kind: a frame in the gun model's metres and XYZ degrees. */
  lightMountSite: optional(
    strictObject({
      kind: Id,
      at: tuple([number(), number(), number()]),
      turn: tuple([number(), number(), number()]),
    }),
  ),
  /** One authored/global lock id; no per-placement key payload. */
  key: optional(strictObject({ lock: Id })),
  /**
   * Dropped across a closed door from the side the player stands on, it bars the door from the other side
   * (`packages/deadvox/DESIGN.md`, "Door bar"). Held in both hands to set; `look` draws it on the door.
   */
  doorBar: optional(
    strictObject({
      setSimSeconds: PositiveSimSeconds,
      liftSimSeconds: PositiveSimSeconds,
      look: strictObject({ color: Color, thickness: Positive }),
    }),
  ),
  /**
   * A power cable: a held coil, plugged into a socket of one powered piece and then of another, whose length spans the
   * straight line between the two sockets (`packages/deadvox/docs/electricity.md`, "Cable"). A plug or unplug is a
   * timed job; the sounds play at the socket.
   */
  cable: optional(
    strictObject({
      lengthMetres: Positive,
      plugSimSeconds: PositiveSimSeconds,
      unplugSimSeconds: PositiveSimSeconds,
      plugSound: Id,
      unplugSound: Id,
      /** Played when the plug pulls out at the length limit, quieter than the unplug. */
      snapSound: Id,
      look: strictObject({
        color: Color,
        /** The drawn cable's width, in metres. */
        thickness: Positive,
        /** The plug's boxes in metres, in its own frame: its tip at the origin and its body along +Z, away from the socket. */
        plug: pipe(
          array(
            strictObject({
              position: tuple([FiniteMetres, FiniteMetres, FiniteMetres]),
              size: tuple([Positive, Positive, Positive]),
              color: optional(Color),
            }),
          ),
          nonEmpty('a plug needs at least one box'),
        ),
      }),
    }),
  ),
  /**
   * A remote control: held, it works the switch box it is paired to from within `rangeMetres`. Pairing is a timed job
   * at the box; the click plays at the remote on every press, the relay at the box when it flips.
   */
  remote: optional(
    strictObject({
      rangeMetres: Positive,
      pairSimSeconds: PositiveSimSeconds,
      clickSound: Id,
      relaySound: Id,
      look: strictObject({
        /** The lamp that blinks when a press reaches the box, as a box centred on `position` in the held item's own frame, in metres. */
        lamp: strictObject({
          position: tuple([FiniteMetres, FiniteMetres, FiniteMetres]),
          size: tuple([Positive, Positive, Positive]),
          color: Color,
        }),
      }),
    }),
  ),
  /** Its model (the `models` section); without one it's a bundle in a pile and a box in the hand. */
  model: optional(Id),
  /** A vehicle part: blueprints may fit it, and its model must export parts with baked collision. */
  vehicle: optional(
    strictObject({
      drops: optional(record(Id, Id)),
      /** The group a vehicle state knows the part by, where no capability tells it from others. */
      group: optional(Id),
      /** Content identity of the service interface this loose part can occupy. */
      mount: optional(Id),
      service: optional(strictObject(VehicleServiceFields)),
      /** The work sites this part provides to the parts that rest on it, named here and nowhere else. */
      sites: optional(VehicleSiteNamesSchema),
      addon: optional(
        strictObject({
          requires: picklist(Object.keys(VEHICLE_ADDON_FACES) as (keyof typeof VEHICLE_ADDON_FACES)[]),
          /** An omitted clearance leaves open sky unbounded; fitted collision still limits height. */
          openClearanceCells: optional(Cells),
        }),
      ),
      capabilities: pipe(
        array(picklist(VEHICLE_CAPABILITIES)),
        check((list) => new Set(list).size === list.length, 'capabilities must be distinct'),
      ),
      /** Channel-specific blockers; a physical fitting need not hide, shade, hear or stop a strike. */
      obstruction: strictObject({
        sight: vBoolean(),
        /**
         * The share of diffuse sky light each of the part's cells stops; any share blocks direct light. A part's
         * cells are coarse and mostly air around thin panels, so only content can say how much sky gets past.
         */
        light: Fraction,
        sound: vBoolean(),
        combat: vBoolean(),
      }),
      /**
       * How a part whose model opens (its `motion` has an `open` stop) is opened and shut by hand, so a bonnet can
       * sound and read unlike a door; every such part carries one, and only such a part may.
       */
      opening: optional(
        strictObject({
          handlingSimSeconds: PositiveSimSeconds,
          openSound: optional(Id),
          closeSound: optional(Id),
          /** The verbs its hint and queued action name it by. */
          verbs: strictObject({ open: Name, close: Name }),
        }),
      ),
      /** The heaviest load a `lift` part raises; one rating, not a chart over reach. */
      ratedLoadKg: optional(Positive),
      /** How a `power` part sounds while its vehicle is driven; without one the engine is silent. */
      engineVoice: optional(EngineVoiceSchema),
      /** How a `wheel` part's tyre sounds on the ground; without one the wheel is silent. */
      tyreVoice: optional(TyreVoiceSchema),
      /**
       * How the part couples the wheels resting on it (`src/core/vehicleSuspension.ts`, `suspensionOf`). A wheel
       * with no such part on its support chain hangs on its own spring.
       */
      suspension: optional(VehicleSuspensionSchema),
      /** How the part resists the two wheels resting on it rolling against each other (`src/core/vehicleSuspension.ts`, `suspensionOf`). */
      antiRoll: optional(VehicleAntiRollSchema),
      /**
       * How often the body would bounce on the springs under the wheels resting on the part; lower is softer and lets
       * a wheel hang further down (`src/core/vehicleSuspension.ts`, `springsOf`). A wheel with no such part on its
       * support chain takes the contact model's own.
       */
      springCyclesPerSimSecond: optional(Positive),
      /** How the part brakes what turns on it (`src/core/vehicleBrakes.ts`, `brakesOf`); a wheel on no such part is unbraked. */
      brake: optional(VehicleBrakeSchema),
      /** The places a `steered` part needs filled to steer what rests on it; with one empty it holds straight. */
      steeringNeeds: optional(VehiclePlaceNeedsSchema),
      /** How a wheel or a track grips the ground; a `wheel` or `track` part has one, and no other part. */
      tyre: optional(VehicleTyreSchema),
      /** An engine's torque and speed range; only a `power` part has one (`src/core/vehicleDriveline.ts`, `drivePlanOf`). */
      engine: optional(VehicleEngineSchema),
      /** A gearbox's gears; only a `transmission` part has them. */
      gearbox: optional(VehicleGearboxSchema),
      /** The ratio a part gears the drive down by on its way to the wheels it carries; an axle, a strut or a sprocket has one. */
      finalDrive: optional(Positive),
      /** How a part that divides the drive shares it among its outputs, which the fittings fed from it name. */
      split: optional(VehicleSplitSchema),
      /**
       * Whether a part that divides the drive turns its outputs together, as a transfer case with no differential does,
       * instead of letting each turn at its own speed (`src/core/vehicleDriveline.ts`, `DriveCoupling`).
       */
      coupled: optional(vBoolean()),
      /**
       * The ratio a `transmission` part gears the drive behind it down by in its low range, which its driver puts in
       * and out; a part without one has the one range (`src/core/vehicleDriveline.ts`, `Powertrain`).
       */
      lowRange: optional(pipe(number(), finite(), gtValue(1, 'must gear the drive down, so be above 1'))),
      /**
       * A cargo space: room whose footprint is its one pocket (`packages/deadvox/DESIGN.md`, "Vehicles", **Cargo space.**).
       * Its size is a fitting's `cargo` cells, whatever voxels its model is drawn in.
       */
      cargoSpace: optional(
        strictObject({
          /** Sim seconds to take an item out or put one in, before the per-cell part. */
          handlingSimSeconds: SimSeconds,
          /** Why its pocket may be wider than the inventory width tuning allows. */
          wideReason: optional(pipe(string(), nonEmpty('must not be empty'))),
          /** The footprint one has off a vehicle while it holds something (`loadBundle`). */
          loadedSize: Area,
          /** The most it weighs, holdings included, and still comes off or goes onto a vehicle by hand. */
          handLimitKg: Positive,
        }),
      ),
    }),
  ),
});

const VehicleSupportsSchema = pipe(
  array(Id),
  check((list) => new Set(list).size === list.length, 'supports must be distinct'),
);

const VehicleFittingSchema = strictObject({
  id: Id,
  /** An item with a `vehicle` block. */
  part: Id,
  /** Where the part's model origin sits, in the model frame's metres: z forward, y up, the near side at -x. */
  at: ModelPointSchema,
  /** Reflected across x about `at`: the other side's placement of an unhanded part. */
  mirror: optional(literal(true)),
  /** Turns about its axle, the model frame's x axis through `at`, as the vehicle travels: a wheel, sprocket or idler. */
  spin: optional(literal(true)),
  /** Every fitting it rests on; an authored structural choice, not inferred from contact. */
  supportedBy: VehicleSupportsSchema,
  /**
   * The fitting that feeds it drive: a wheel is driven when links from the engine through a gearbox reach a part with a
   * final drive that carries it. A strip of the chain, as a missing fitting, ends the drive there.
   */
  drive: optional(VehicleDriveLinkSchema),
  /** A factory cargo space's size in inventory cells along x, y and z; its pocket is z by x. */
  cargo: optional(tuple([Cells, Cells, Cells])),
  /** The `finishes` entry this copy of the part is painted when the vehicle spawns; the part owns it after. */
  finish: optional(FinishId),
  /** Overrides the part's work requirements at this authored site. */
  service: optional(strictObject(VehicleServiceFields)),
  /** The part-provided site this placement is, which names it; the blueprint carries no site text. */
  site: optional(VehicleSiteRefSchema),
  /** The factory load-out: an item made into each of the part's stowage slot pockets, by slot id, when it spawns. */
  stowed: optional(record(Id, Id)),
  /**
   * How full each stowed vessel that leaves its factory holding liquid comes, by slot id, as shares of its capacity,
   * inclusive; drawn per world and vehicle (`src/core/inventory.ts`, `Inventory.registerVehicle`).
   */
  stowedFill: optional(record(Id, range(Fraction))),
  /**
   * The cover that closes this place away, one that opens or comes off: while it is shut, what is at the place, a part
   * or none, is out of reach.
   */
  behind: optional(Id),
  /**
   * Each doorway or hatch the part frames, by its opening id, bound to the fittings of the closure that shuts it, which
   * move together as one door, or to null for a side open by design
   * (`packages/skelly-assets/docs/decisions/0028-vehicle-openings.md`).
   */
  openings: optional(record(Id, nullable(pipe(array(Id), nonEmpty('needs at least one closure fitting'))))),
  /**
   * Each fuel filler cap or flap the part draws, by its filler port id, bound to the fitting of the tank it fills, which
   * may be this one, or to null for a cap that leads to no tank here
   * (`packages/skelly-assets/docs/decisions/0030-vehicle-fillers.md`).
   */
  fillers: optional(record(Id, nullable(Id))),
  /**
   * On a seat, the ways a body gets to it from outside, each the openings it passes, outermost first, as the port
   * `opening` of the fitting `owner`; an open cab's is one bound open by design. A seat without one has no way in.
   */
  wayIn: optional(
    pipe(
      array(pipe(array(strictObject({ owner: Id, opening: Id })), nonEmpty('a way in passes at least one opening'))),
      nonEmpty('a seat with a way in has at least one'),
    ),
  ),
});

/**
 * A place a build offers that the factory leaves empty: fitting a part there adds to the build, and its lack is never a
 * missing part (`packages/deadvox/docs/vehicles.md`, "Places the factory leaves empty").
 */
const VehicleEmptySiteSchema = strictObject({
  id: Id,
  /** Where the fitted part's model origin sits, as a fitting's `at`. */
  at: ModelPointSchema,
  mirror: optional(literal(true)),
  supportedBy: pipe(VehicleSupportsSchema, nonEmpty('an empty place rests on a part')),
  /** What fitting and removing ask, and the mount that says which parts go here. */
  service: strictObject(VehicleServiceFields),
  site: VehicleSiteRefSchema,
});

/** A factory build, as a vehicle authoring export: parts by item id, placed and supported. */
export const VehicleBlueprintSchema = pipe(
  strictObject({
    id: Id,
    name: Name,
    fittings: pipe(array(VehicleFittingSchema), nonEmpty('needs at least one fitting')),
    emptySites: optional(array(VehicleEmptySiteSchema)),
  }),
  check(({ fittings, emptySites = [] }) => {
    const ids = [...fittings, ...emptySites].map(({ id }) => id);
    return new Set(ids).size === ids.length;
  }, 'fitting and empty place ids must be distinct'),
);
