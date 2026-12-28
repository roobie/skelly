import { type AcidGlobState, advanceAcidGlob } from './acidGlob.ts';
import { type AcidDisk, type AcidPuddleState, feetInAcidPuddle } from './acidPuddle.ts';
import { type ActorFigureFile, type ActorFigureFiles, actorFigure } from './actorFigureFiles.ts';
import { figureVariantOf } from './actorModels.ts';
import {
  angleOf,
  approach,
  clearLine,
  cutsFor,
  headingAt,
  horizontalDistance,
  inRange,
  pickByWeight,
  pounceLands,
  pushTurn,
  reachableActorMoves,
  steer,
  sub,
  type TerrainFloorAt,
  terrainStance,
  unit,
  wrapAngle,
} from './actorMotion.ts';
import { drawActorOutfit } from './actorOutfits.ts';
import {
  type ActorPoseScene,
  actorCrawls,
  actorFittedLiftMetres,
  actorHitFlinchDuration,
  actorHobbled,
  actorPoseInputFor,
  actorStandsUpright,
  advanceStanceWeight,
  gaitPhaseGain,
  posedMouth,
  pounceClipOf,
  pounceTravelMetres,
  targetStanceWeight,
} from './actorPose.ts';
import {
  type ActorHitRegion,
  type ActorRegions,
  type HumanoidHitRegion,
  type PosedBoneBox,
  posedFusedMassRegionBoxes,
  posedHumanoidRegionBoxes,
  posedRegionHit,
  rayBoxEntry,
} from './actorRegions.ts';
import { type Footing, STANDING_REACH, standingSpot, standsClear } from './actorStanding.ts';
import {
  type Actor,
  type ActorState,
  type ActorTier,
  actorBodyDimensions,
  copy,
  PLAYER_ARM_REACH_M,
  requiredFigureSeeds,
  snapshotActor,
  validActorBodyEventState,
  validCarvedCells,
  validHitFlinchTime,
  validPounceTimers,
  validRngState,
  validSpitTimers,
  validStaggerTime,
  validStanceWeight,
  validStepOffset,
  validVec3State,
} from './actorState.ts';
import { type ActorTickScratch, createActorTickScratch } from './actorTickScratch.ts';
import { snapshotAgent, validActorEventState, validHordeMemberState, validObstacleWanderState } from './agentSave.ts';
import type { BashOutcome } from './blockEntities.ts';
import type { Blow } from './blow.ts';
import type { BodyRegion, DamageKind } from './body.ts';
import { severedBoneSet } from './boneTree.ts';
import { claimed } from './capabilities.ts';
import type { ProjectileVolleyRequest } from './castRules.ts';
import {
  advanceCastProjectile,
  advanceCastVolley,
  type CastProjectileState,
  type CastShotEnd,
  type CastVolleyState,
  castShotEndCause,
  castVolley,
  castVolleyDone,
  copyCastProjectile,
  copyCastVolley,
  restoredCastFlight,
  sphereExitDistance,
} from './castVolleys.ts';
import type { MeleeBlocker } from './collision.ts';
import type { ActorDef, DamageKindDef, MeleeClassDef } from './content.ts';
import { CHUNK, type Vec3 } from './coords.ts';
import type { ExposureContact } from './damageExposure.ts';
import type { DayPhaseState } from './dayPhase.ts';
import type { DeadBody } from './deadBody.ts';
import { type EntityId, type EntityStore, MapEntityStore } from './entities.ts';
import { advanceActorFootsteps, initialActorFootstepClock } from './footsteps.ts';
import { carveAround, centralCell, fleshHit, type MissingFlesh, missingFlesh } from './fusedMassCarving.ts';
import { FUSED_MASS_FIGURE_SEED, type FusedMassFigure } from './fusedMassFigure.ts';
import { FusedMassShape } from './fusedMassShape.ts';
import { copyGlassMemory, emptyGlassMemory } from './glassHearing.ts';
import { type HordeKind, hordeSpread } from './hordeSpread.ts';
import { HUMANOID_REGION_NAMES } from './humanoidRegionNames.ts';
import { restoreItem } from './items.ts';
import { copySpentLights, lightSpotOf } from './lightMemory.ts';
import type { MeleeMotion } from './meleeMotion.ts';
import { resolveBodyStrike } from './meleeStrike.ts';
import { modified } from './modifiers.ts';
import { OccluderBoundsView, type VehicleOccluders } from './occluderBounds.ts';
import {
  type Body,
  type BodyShape,
  bodyOverlapsVehicles,
  type ClearCells,
  CONTACT_SKIN,
  copyOverlapsTerrain,
  observeGroundEntries,
  type PhysicsParams,
  type ShapeOf,
  separateBodies,
  separateBodyPair,
  stepBody,
  stepBodyHorizontal,
  terrainHits,
  vehiclesBetween,
} from './physics.ts';
import { proneSearchBody } from './proneBody.ts';
import { slopeRiseAt } from './rampSurface.ts';
import { Rng } from './random.ts';
import { lineStop, type RayAt, raycast, type SolidAt } from './raycast.ts';
import type { ActorBody } from './schema/actors.ts';
import type { MeleeCharge, SenseDef } from './schema.ts';
import type { SiteSpill } from './siteSpill.ts';
import { freezeSnapshot } from './snapshotData.ts';
import { type SolidBricks, testedBricks } from './solidBricks.ts';
import type { SoundId } from './soundEvents.ts';
import { footprintsTouch, humanBodyDimensions, spawnFootprint } from './spawnClearance.ts';
import { updateStepOffset } from './stepOffset.ts';
import type { VehicleSolids } from './vehicleSolids.ts';
import { deepWater, type LiquidAt, waterAtFeet } from './water.ts';

export const BACKGROUND_ACTOR_RATE = 2;
export const BACKGROUND_ACTOR_SLICE_COUNT = 30;
export const BACKGROUND_ACTOR_SLICE_RATE = BACKGROUND_ACTOR_RATE * BACKGROUND_ACTOR_SLICE_COUNT;

import type { PlayerSense } from './actorSense.ts';
import { AgentController } from './agent.ts';
import {
  AgentHorde,
  copyRefusal,
  copySiege,
  type HordeState,
  snapshotHorde,
  validHordeSnapshotState,
} from './agentHorde.ts';
import { savedAttributesMatch } from './attributes.ts';
import { blastShare, bodyCentre, type ExplosiveSpec, inSight } from './explosive.ts';
import type { Inventory } from './inventory.ts';
import type { PelletShot } from './pellets.ts';
import type { LegTerrain } from './siegeLegs.ts';

const hasEquipment = (actor: Pick<Actor, 'worn' | 'carry'>): boolean =>
  Object.values(actor.worn).some(Boolean) || actor.carry.length > 0;

/** A shot's or a blast's hit, dealt through the melee hit path without a swing to recover from. */
const projectileWeapon = (damage: number, reach: number, impulse: number, type: DamageKind): HitWeapon => ({
  damage,
  type,
  reach,
  cooldown: 0,
  impulse,
});

const actorRegionClass = (region: ActorHitRegion): string =>
  region === 'core.trunk' ? 'torso' : (region.split('.').at(-1) ?? region);

export const lethalRegion = (type: ActorDef, region: ActorHitRegion): boolean =>
  region === 'core.trunk' || (type.model !== 'fused-mass' && actorRegionClass(region) === 'head');

const maxActorRegionHealth = (type: ActorDef, region: ActorHitRegion): number | undefined => {
  if (type.model === 'fused-mass') {
    return type.regions[region === 'core.trunk' ? region : `member.${actorRegionClass(region)}`];
  }
  return type.regions[region];
};

const actorRegionsFor = (type: ActorDef, body: ActorBody): ActorRegions => {
  if (type.model !== 'fused-mass') {
    return Object.fromEntries(HUMANOID_REGION_NAMES.map((region) => [region, type.regions[region]!])) as ActorRegions;
  }
  return Object.fromEntries(
    (body.manifest?.regions ?? []).map((region) => {
      const health = maxActorRegionHealth(type, region.id as ActorHitRegion);
      if (health === undefined) {
        throw new Error(`Actor type ${type.id} has no health for fused-mass region ${region.id}`);
      }
      return [region.id, health];
    }),
  ) as ActorRegions;
};

type MeleeDamageType = DamageKind;
type ActorMove = NonNullable<ActorDef['attack']>['moves'][number];
type ActorHitRegionChoice = ActorMove['hitRegions'][number];

/** The move of a landed hit, selected by its content weight. */
export const pickActorMove = <T extends { weight: number }>(moves: readonly T[], roll: number): T =>
  pickByWeight(moves, roll);

/** The body region a landed move strikes, selected by its content weight. */
export const pickActorHitRegion = (choices: readonly ActorHitRegionChoice[], roll: number): BodyRegion =>
  pickByWeight(choices, roll).region;

export interface MeleeWeapon extends HitWeapon {
  readonly contactFraction: number;
  readonly windupCapSimSeconds: number;
  readonly stamina: number;
  readonly motion: MeleeMotion;
  readonly charge?: MeleeCharge | undefined;
}

interface HitWeapon {
  readonly damage: number;
  readonly reach: number;
  readonly cooldown: number;
  readonly impulse: number;
  readonly damageVariance?: number | undefined;
  readonly headDamageMultiplier?: number | undefined;
  readonly limbDamageMultiplier?: number | undefined;
  readonly speedMultiplier?: number | undefined;
  readonly swingSound?: SoundId | undefined;
  readonly hitSound?: SoundId | undefined;
  readonly hitLayerSound?: SoundId | undefined;
  readonly type: MeleeDamageType;
}

export interface ActorAim {
  readonly id: EntityId;
  readonly region: ActorHitRegion;
  readonly distanceMetres: number;
  readonly reachMetres: number;
  readonly inReach: boolean;
  readonly health: number;
  readonly maxHealth: number;
  readonly boxes: readonly PosedBoneBox[];
  /** The box the ray struck: entered first, or for a fused mass, the one whose flesh it met. */
  readonly hitBox: PosedBoneBox;
  /** The fused-mass flesh cell the ray struck (core/fusedMassCarving.ts, `fleshHit`). */
  readonly cell?: number | undefined;
}

/** Where one hit struck a fused mass's flesh, before it is carved. */
interface FusedMassStrike {
  readonly cell: number;
  readonly damage: number;
  readonly hit: HitImpulse;
}

/** Where a hit struck an actor's flesh, for its caller to carve, when the actor carves. */
const strikeOf = (
  actor: Actor,
  cell: number | undefined,
  damage: number,
  hit: HitImpulse,
): FusedMassStrike | undefined => (cell === undefined || !actor.type.carving ? undefined : { cell, damage, hit });

interface MeleeHitContext {
  readonly id: EntityId;
  readonly actor: Actor;
  readonly region: ActorHitRegion;
  /** The fused-mass flesh cell the hit struck, which a type that carves knocks out around. */
  readonly cell: number | undefined;
  readonly origin: Vec3;
  readonly direction: Vec3;
  readonly distanceMetres: number;
  readonly weapon: HitWeapon;
  readonly damageType: MeleeDamageType;
  readonly isFist: boolean;
}

interface MeleeEffectsContext {
  readonly id: EntityId;
  readonly actor: Actor;
  readonly region: ActorHitRegion;
  readonly healthAfter: number;
  readonly killed: boolean;
  readonly hit: HitImpulse;
}

const meleeDamageForContact = (
  actor: Actor,
  region: ActorHitRegion,
  weapon: HitWeapon,
  damageType: MeleeDamageType,
): number => {
  const spread = weapon.damageVariance;
  const rolled =
    spread === undefined ? weapon.damage : weapon.damage * actor.dismemberRng.range(1 - spread, 1 + spread);
  const regionClass = actorRegionClass(region) as BodyRegion;
  let multiplier = 1;
  if (regionClass === 'head') {
    multiplier = weapon.headDamageMultiplier ?? 1;
  } else if (regionClass !== 'torso') {
    multiplier = weapon.limbDamageMultiplier ?? 1;
  }
  return damageToActor(actor.type, rolled * multiplier, damageType, regionClass);
};

export const damageToActor = (
  type: Pick<ActorDef, 'damageResistance'>,
  amount: number,
  kind: DamageKind,
  region: BodyRegion,
): number => amount * (1 - (type.damageResistance?.[kind]?.[region] ?? 0));

export interface MeleeResult {
  readonly id?: EntityId | undefined;
  readonly region?: ActorHitRegion | undefined;
  readonly damage: number;
  readonly healthBefore?: number | undefined;
  readonly healthAfter?: number | undefined;
  readonly outcome: 'nothing' | 'severed' | 'incapacitated' | 'killed' | 'decapitated';
  readonly part?: string | undefined;
}

/** A shot's outcome: how many pellets struck a body, and per direction the distance in blocks at which a body
 * stopped that pellet, undefined when it struck none. The session clips its shot trace there (`packages/deadvox/DESIGN.md`,
 * "Shot impacts"). */
export interface PelletHits {
  readonly hits: number;
  readonly stops: readonly (number | undefined)[];
}

/**
 * The cells that last stopped one observer's lines to each actor. It only spares work and belongs to the observer, so
 * it is not saved and goes when the observer does.
 */
export type SightMemory = WeakMap<Actor, (Vec3 | undefined)[]>;

/** What narrows one look: the points that count, and the observer's memory of what hid each actor. */
export interface SightLook {
  readonly admits?: ((point: Vec3) => boolean) | undefined;
  readonly memory?: SightMemory | undefined;
  /** The cells of an observer that itself stands in some: they hide nothing from it, and stop everybody else. */
  readonly own?: SolidAt | undefined;
}

/**
 * Where a look toward a point starts, for an observer whose eye moves with what it looks at; none where it cannot look
 * at that point at all.
 */
export type Viewpoint = (toward: Readonly<Vec3>) => Vec3 | undefined;

const viewpointOf = (from: Vec3 | Viewpoint): Viewpoint => (typeof from === 'function' ? from : () => from);

/**
 * A line from a viewpoint, a unit direction and a distance in blocks. A shot takes all three as the look walked them:
 * worked out again from a rounded point, the line can cross a grid edge on the other side and meet another cell.
 */
export interface SightLine {
  readonly origin: Vec3;
  readonly direction: Vec3;
  readonly distance: number;
}

/** A beam's `direction` is of unit length and flies as given, so that it is the very line a look walked. */
export type Beam = Pick<PelletShot, 'origin' | 'damage' | 'damageKind' | 'rangeMetres'> &
  Pick<SightLine, 'direction'> &
  Pick<SightLook, 'own'>;

/** What a shot that does not fly as a bullet does meets: the cells that stop it and whose bodies it can strike. */
interface LineRule {
  readonly isBlocked: RayAt;
  readonly eligible: (actor: Actor) => boolean;
}

/** A blast and the fragments flying from its centre, the fragments' origin. */
export interface Detonation {
  readonly blast: ExplosiveSpec['blast'];
  readonly fragments: Omit<PelletShot, 'diameterMm'>;
}

export interface HitImpulse {
  /** Hit point in block coordinates. */
  readonly point: Vec3;
  readonly direction: Vec3;
  /** N·s. */
  readonly impulse: number;
}
/** At most this many of the nearest moving actors emit footsteps in a simulation tick. */
export const ACTOR_FOOTSTEP_VOICE_CAP = 3;

export interface ActorSystemState {
  nextEntityId: number;
  nextPuddleId: number;
  actors: { id: number; actor: ActorState }[];
  hordes: HordeState[];
  acidGlobs: AcidGlobState[];
  acidPuddles: AcidPuddleState[];
  castVolleys: CastVolleyState[];
  castProjectiles: CastProjectileState[];
}

/** What an obstacle bash did: its damage, and apart from it whether it shoved the piece it struck. */
export interface ObstacleBlow {
  outcome: BashOutcome;
  shoved: boolean;
  /** What the obstacle did back to the actor that struck it. */
  harm?: { readonly damage: number; readonly kind: DamageKind };
}

export interface ActorSystemOptions {
  liquid?: LiquidAt;
  inventory?: import('./inventory.ts').Inventory;
  activeActorRadiusMetres: number;
  attributes: ReadonlyMap<string, unknown>;
  /** The built bodies and clips every actor poses over, keyed by figure row id. */
  actorFigureFiles: ActorFigureFiles;
  store?: EntityStore<Actor>;
  terrainFloor?: TerrainFloorAt | undefined;
  /** The lowest and highest the world's feet can be, in blocks. */
  heightRange?: readonly [number, number] | undefined;
  seed?: number;
  /** Whole-cell body blockers. */
  isSolid: SolidAt;
  /**
   * The terrain a body walks against, where `isSolid` also fills the cells parked vehicles stand in, which bodies meet
   * by their convex pieces (`physics.vehicles`) instead. Absent, `isSolid`.
   */
  bodySolid?: SolidAt;
  /** Shot and aim blockers; isolated full-cube harnesses can use their body query. */
  rayCells?: RayAt;
  isSoundBlocking?: SolidAt;
  meleeBlocker?: MeleeBlocker;
  /**
   * `isSolid` as cached bricks, which a fused mass's exact shape moves against (core/solidBricks.ts). Without
   * it the bricks are read from `isSolid` on every query: right, but slower.
   */
  solidBricks?: SolidBricks | undefined;
  /** True only while terrain at the actor's position is loaded; unloaded actors wait for Slice 4b catch-up. */
  isLoaded?: ((x: number, z: number) => boolean) | undefined;
  /** Held where it stands, by a trap shut on its leg (core/bearTrap.ts); it can still turn and attack. */
  restrained?: ((id: EntityId) => boolean) | undefined;
  /** Visibility alone uses sight opacity. */
  isOpaque: SolidAt;
  /** What stops an actor's sight of the player: `isOpaque` with the slopes over the ground; omitted, `isOpaque`. */
  sightCells?: RayAt;
  blockSize: number;
  physics: PhysicsParams;
  tuning: SenseDef;
  player: () => PlayerSense;
  dayPhase: () => DayPhaseState;
  isSunExposedAt?: ((position: Vec3) => boolean) | undefined;
  /** The melee classes an actor's moves and bash name by id, each a body strike. */
  meleeClasses: ReadonlyMap<string, MeleeClassDef>;
  /** The damage kinds those strikes name, whose rows scale each strike by the actor's attributes. */
  damageKinds: ReadonlyMap<string, DamageKindDef>;
  siteSpills?: readonly SiteSpill[];
  spillSupported?: (spill: SiteSpill) => boolean;
  hurtPlayer: (blow: ActorBlow) => void;
  /** The id is what a renderer keys its corpse on; the actor is already out of the store. */
  onDeath?: (id: EntityId, actor: Actor) => void;
  /** Called once when torso health reaches zero while the head remains intact. */
  onIncapacitated?: (id: EntityId, actor: Actor) => void;
  /** Sound-source position is in block coordinates; body is present when the actor made the sound or was hit.
   * The player's own swing and hit set `playerMelee`, since content picks their events. */
  onSound?: (event: SoundId, position: Vec3, body?: Actor, playerMelee?: boolean) => void;
  /** A spit left the mouth. No damage is applied here; the owner of the in-flight glob takes it from this. */
  onAcidSpit?: (release: AcidSpitRelease) => void;
  onAcidPlayerHit?: (hit: ActorPlayerHit) => void;
  onPlayerExposure?: (contact: ExposureContact) => void;
  onPlayerLeaveExposure?: (source: string) => void;
  onAcidImpact?: (position: Vec3, type: ActorDef) => void;
  onAcidGroundImpact?: (impact: AcidGroundImpact) => void;
  /** Presentation only: a cast shot ended, after any damage it dealt; the system reads nothing back. */
  onCastShotEnd?: (end: CastShotEnd) => void;
  /** Called for actual ground-travel footfalls of the nearest three moving actors. */
  onFootstep?: (position: Vec3, id: EntityId, body: Actor) => void;
  onGroundEntry?: (cell: Vec3, id?: EntityId) => void;
  /** Presentation only: a hit that did damage, melee or pellet, after its damage is applied. Gore draws from
   * it; the system reads nothing back. */
  onWound?: (id: EntityId, actor: Actor, hit: HitImpulse, damage: number) => void;
  /** Called once for every part severed, by any cut, *after* `actor.severed` already includes `part`, so a
   * renderer reading actor.severed at this point sees the new cut too, and the game leaves the item the cut
   * point leaves. Fires before onDeath on a killing blow that also severs the head. */
  onSever?: (id: EntityId, actor: Actor, part: string, hit: HitImpulse) => void;
  /** Called when a hit knocks flesh out of a fused mass, *after* `actor.carved` includes `cells`. `hit` is
   * the strike the hole centres on. */
  onCarve?: (id: EntityId, actor: Actor, cells: readonly number[], hit: HitImpulse) => void;
  /** Reports the actual result of an attempted player melee swing; absent in normal play. */
  onMeleeResult?: (result: MeleeResult) => void;
  /** Presentation-only recoil for a confirmed hit. */
  onMeleeContact?: (impulse: number) => void;
  /**
   * A bash at a pursuing actor's obstacle contact: `ahead` is its box moved the obstacle lookahead along its aim,
   * `blow` its type's bash strike resolved against the actor, and `striker` the actor's own body. The terrain or
   * piece owner resolves it and makes its noise; the outcome when the obstacle took the blow.
   */
  bashObstacle?: (ahead: Body, blow: Blow, striker: Body) => ObstacleBlow | undefined;
  /** One blow on the piece at a cell, which an actor attacks by name rather than as what stands in its way. */
  strikePiece?: (cell: Vec3, blow: Blow, striker: Body) => ObstacleBlow | undefined;
  /** One blow on a besieged leg's cell; `together` is its crowd, whose blows its material is asked about as a sum. */
  strikeLeg?: (cell: Vec3, blow: Blow, together: readonly Blow[]) => ObstacleBlow | undefined;
  /** What a horde's search for a tower's legs reads of the world; without it no horde besieges anything. */
  legTerrain?: LegTerrain;
  /**
   * Whether a bashable terrain cell or piece stands in the box moved the obstacle lookahead along an aim. A held-up
   * actor asks this before probing for a way past (#1957), so open air never starts a probe.
   */
  bashableAhead?: (ahead: Body) => boolean;
  /**
   * The standing-piece journal the lamp view cache also reads (`src/core/lampReach.ts`): `mark` gives its current
   * step, `changesSince` the pieces whose cells, pose or blocking changed since a mark — placed, opened, closed,
   * broken, removed or moved — or undefined when the journal no longer reaches that far back. A held-up actor's
   * way-past probe wait ends early only near such changes (#1957): a route that closes costs its next probe no
   * interval, while contact coming and going never resets the clock.
   */
  standingChanges?: {
    mark: () => number;
    changesSince: (mark: number) => readonly { pos: Readonly<Vec3>; size: Readonly<Vec3> }[] | undefined;
  };
  /**
   * The world's chunk watcher (`src/core/world.ts`, `watchChunks`), the owner the lamp view cache and the sky
   * field also read: it reports each chunk whose blocks changed — a block placed or dug, or terrain streamed in —
   * and collision reads terrain independently of the piece journal, so a held-up actor's way-past probe wait ends
   * near those chunks too (#1957). Notifications coalesce per chunk, so a freeze or any drain-less stretch holds
   * at most one pending entry per distinct changed chunk.
   */
  watchChunks?: (changed: (cx: number, cy: number, cz: number, cell?: Readonly<Vec3>) => void) => () => void;
  /**
   * The vehicles' solid boxes on the physical channel (`src/core/vehicleOccupancy.ts`, `VehicleOccupancy`), read
   * through the occluder cursor the light caches share, so vehicle obstruction ends a wait only where it changed
   * (#1957).
   */
  vehicleObstruction?: VehicleOccluders;
}

/** The player's body as a solid other bodies move against: none while it sits in a seat, or is not simulated. */
const playerObstacles = (player: PlayerSense): Body[] => (player.body && !player.seated ? [player.body] : []);

const FUSED_MASS_MEMBER_REGION = /^(member\.\d+)\./;

const posedRegionsForActor = ({
  id,
  actor,
  scene,
  poseCache,
}: {
  id: EntityId;
  actor: Actor;
  scene: ActorPoseScene;
  poseCache?: Map<EntityId, Readonly<Record<string, readonly PosedBoneBox[]>>> | undefined;
}): Readonly<Record<string, readonly PosedBoneBox[]>> => {
  const cached = poseCache?.get(id);
  if (cached) {
    return cached;
  }
  const poseInput = actorPoseInputFor(actor, id, scene);
  const posed =
    actor.type.model === 'fused-mass' ? posedFusedMassRegionBoxes(poseInput) : posedHumanoidRegionBoxes(poseInput);
  poseCache?.set(id, posed);
  return posed;
};
const rayMayHitActor = (actor: Actor, origin: Vec3, direction: Vec3, scene: ActorPoseScene): boolean => {
  const { blockSize } = scene;
  const centerY = actor.body.pos[1] + actor.body.height * 0.5;
  const nearestT = Math.max(
    0,
    (actor.body.pos[0] - origin[0]) * direction[0] +
      (centerY - origin[1]) * direction[1] +
      (actor.body.pos[2] - origin[2]) * direction[2],
  );
  const perpendicular =
    Math.hypot(
      origin[0] + direction[0] * nearestT - actor.body.pos[0],
      origin[1] + direction[1] * nearestT - centerY,
      origin[2] + direction[2] * nearestT - actor.body.pos[2],
    ) * blockSize;
  // Step smoothing only changes the pose. Expand the locomotion bound for soles without losing bare-body queries.
  const radius = Math.max(
    1,
    Math.hypot(actor.body.halfWidth, actor.body.halfDepth ?? actor.body.halfWidth) * blockSize,
  );
  return perpendicular <= radius + actorFittedLiftMetres(actor, scene);
};
const isActiveHitRegion = (actor: Actor, region: ActorHitRegion): boolean => {
  const memberPart = actor.type.model === 'fused-mass' ? FUSED_MASS_MEMBER_REGION.exec(region)?.[1] : undefined;
  return actor.regions[region]! > 0 && !(memberPart !== undefined && actor.severed.includes(memberPart));
};
/** A body's regions with the one whose loss kills last, so a blast severs limbs before it kills. */
const blastOrder = (actor: Actor): ActorHitRegion[] => {
  const regions = Object.keys(actor.regions) as ActorHitRegion[];
  return [
    ...regions.filter((region) => !lethalRegion(actor.type, region)),
    ...regions.filter((region) => lethalRegion(actor.type, region)),
  ];
};
const OBSTACLE_LOOKAHEAD_METRES = 0.7;
/** Where a spit leaves an actor: its posed mouth, held at the end of the wind-up, so the line follows the
 * drawn-back head and its gaze. */
const spitOrigin = (actor: Actor, id: EntityId, scene: ActorPoseScene): Vec3 =>
  posedMouth({ ...actorPoseInputFor(actor, id, scene), spitProgress: 1 });

/** The chest follows the stance, so crouching behind low cover lowers the spit's target. */
const spitChest = (player: PlayerSense, blockSize: number): Vec3 => [
  player.pos[0],
  player.pos[1] + player.chestHeightMetres / blockSize,
  player.pos[2],
];

/** The mouth-to-chest line at release, by the same rule as a melee strike. */
const spitLineClear = (origin: Vec3, chest: Vec3, isSolid: RayAt): boolean => clearLine(origin, chest, isSolid);

/** What a released spit hands the simulation: the glob's start, its seeded direction and the hit moves it carries. */
export interface AcidSpitRelease {
  source: EntityId;
  origin: Vec3;
  /** Unit direction from the mouth, spread already applied. */
  aim: Vec3;
  moves: NonNullable<ActorDef['acidSpit']>['moves'];
}

/** A blow an actor's attack or pounce lands on the player, before the player's guard and modifiers. */
export interface ActorBlow {
  readonly damage: number;
  readonly hitRegions: readonly ActorHitRegionChoice[];
  readonly attacker: EntityId;
  readonly kind: DamageKind;
  /** False for a blow a raised weapon guard cannot block (`packages/deadvox/docs/leaper.md`, "The pounce"). */
  readonly guardable: boolean;
}

export interface ActorPlayerHit {
  damage: number;
  kind: DamageKind;
  hitRegions: readonly ActorHitRegionChoice[];
  regionRoll: number;
  cause: string;
}

export interface AcidGroundImpact {
  position: Vec3;
  source: EntityId;
  type: string;
  puddle: NonNullable<ActorDef['acidSpit']>['puddle'];
}

type GlobContact =
  | { kind: 'solid'; distance: number; normal: Vec3 }
  | { kind: 'player'; distance: number }
  | { kind: 'actor'; distance: number; hit: RegionHit };

interface CastContact {
  distance: number;
  hit?: RegionHit | undefined;
}

/** A spitter that sees the player inside its range band stands and faces; outside the band it closes in. */
const holdSpitGround = (scratch: ActorTickScratch, toward: Vec3, chasing: boolean): void => {
  const { actor, type, sees, metresToTarget, dt } = scratch;
  const band = type.acidSpit?.rangeBand;
  if (band && chasing && sees && metresToTarget >= band.nearMetres && metresToTarget <= band.farMetres) {
    scratch.moving = false;
    steer(actor, toward, (type.motion.bodyTurnDegreesPerSimSecond * Math.PI * dt) / 180);
  }
};

/** The part a destroyed region cuts at, parents first, so the whole region goes; undefined where it can't be cut. */
const regionCut = (body: ActorBody, region: HumanoidHitRegion): string | undefined => cutsFor(body).parts(region)[0];

/** Arm parts still worth severing: neither severed nor below a severed part. Deepest first and left before
 * right, so the dismember roll draws the same parts in the same order on every humanoid-like arm. */
const availableArmParts = (actor: Actor, body: ActorBody): string[] => {
  const { parts, bones } = cutsFor(body);
  const hidden = severedBoneSet(bones, actor.severed);
  const ordered: string[] = [];
  const arms = [parts('leftArm'), parts('rightArm')];
  for (let depth = Math.max(...arms.map((arm) => arm.length)) - 1; depth >= 0; depth--) {
    for (const arm of arms) {
      const part = arm[depth];
      if (part !== undefined && !hidden.has(part)) {
        ordered.push(part);
      }
    }
  }
  return ordered;
};

const meleeOutcome = (
  killed: boolean,
  incapacitated: boolean,
  part: string | undefined,
  headPart: string | undefined,
): MeleeResult['outcome'] => {
  if (killed) {
    return part !== undefined && part === headPart ? 'decapitated' : 'killed';
  }
  if (incapacitated) {
    return 'incapacitated';
  }
  return part ? 'severed' : 'nothing';
};

const meleeHitSounds = (weapon: HitWeapon): SoundId[] =>
  [weapon.hitSound, weapon.hitLayerSound].filter((sound): sound is SoundId => sound !== undefined);

interface JumpObstacleProbe {
  body: Body;
  direction: Vec3;
  isSolid: SolidAt;
  physics: PhysicsParams;
  jumpSpeed: number;
  blockSize: number;
  vehicles: VehicleSolids | undefined;
}

/** How far ahead of a body's middle an obstacle to jump is looked for, in metres. */
const JUMP_PROBE_METRES = 0.65;
/** The rise between two tries at clearing a vehicle's piece, in blocks. */
const JUMP_PROBE_RISE = 0.1;

/**
 * The least rise from `lowest`, in blocks, at which the body stands clear of vehicle pieces where its front reaches the
 * probed point, and Infinity where no rise up to `highest` clears them.
 */
const riseOverVehicles = (
  body: Body,
  direction: Vec3,
  {
    vehicles,
    blockSize,
    lowest,
    highest,
  }: { vehicles: VehicleSolids | undefined; blockSize: number; lowest: number; highest: number },
): number => {
  if (!vehicles) {
    return lowest;
  }
  const reach = JUMP_PROBE_METRES / blockSize - body.halfWidth;
  const [x, y, z] = body.pos;
  const ahead: Body = { ...body, pos: [x + direction[0] * reach, y, z + direction[2] * reach] };
  for (let rise = lowest; rise <= highest; rise += JUMP_PROBE_RISE) {
    ahead.pos[1] = y + rise;
    if (!bodyOverlapsVehicles(ahead, vehicles)) {
      return rise;
    }
  }
  return Number.POSITIVE_INFINITY;
};

const canJumpObstacle = ({
  body,
  direction,
  isSolid,
  physics,
  jumpSpeed,
  blockSize,
  vehicles,
}: JumpObstacleProbe): boolean => {
  const maxJumpMetres = (jumpSpeed * jumpSpeed) / (2 * physics.gravity * blockSize);
  const [aheadX, aheadZ] = [
    body.pos[0] + (direction[0] * JUMP_PROBE_METRES) / blockSize,
    body.pos[2] + (direction[2] * JUMP_PROBE_METRES) / blockSize,
  ];
  const [probeX, probeZ] = [Math.floor(aheadX), Math.floor(aheadZ)];
  const footCell = Math.floor(body.pos[1] + 0.01);
  const maxTop = Math.floor(body.pos[1] + maxJumpMetres / blockSize);
  let top = footCell;
  while (top <= maxTop && isSolid(probeX, top, probeZ)) {
    top += 1;
  }
  // The terrain's ground is its top block's, raised by any slope on it. The pieces are tried from that height up, since
  // one clear of the body where it stands may still be in its way over the terrain.
  const slope = physics.slopes?.(probeX, top, probeZ);
  const onTerrain = top === footCell ? body.pos[1] : top + (slope ? slopeRiseAt(slope, aheadX, aheadZ) : 0);
  const overPieces = riseOverVehicles(body, direction, {
    vehicles,
    blockSize,
    lowest: onTerrain - body.pos[1],
    highest: maxJumpMetres / blockSize,
  });
  if (top === footCell && overPieces === 0) {
    return false;
  }
  const ground = body.pos[1] + overPieces;
  const riseMetres = (ground - body.pos[1]) * blockSize;
  if (riseMetres <= physics.stepHeight * blockSize || riseMetres > maxJumpMetres) {
    return false;
  }
  for (let y = top; y < Math.ceil(ground + body.height); y++) {
    if (isSolid(probeX, y, probeZ)) {
      return false;
    }
  }
  return true;
};

/** The nearest region a ray strikes, and for a fused mass the flesh cell. */
interface RegionHit {
  readonly id: EntityId;
  readonly actor: Actor;
  readonly region: ActorHitRegion;
  /** In blocks along the ray. */
  readonly distance: number;
  readonly boxes: readonly PosedBoneBox[];
  readonly box: PosedBoneBox;
  readonly cell: number | undefined;
}

/** A fused-mass body's exact shape, and the last facing it turned to clear of terrain. */
interface FusedMassCollider {
  readonly actor: Actor;
  readonly shape: FusedMassShape;
  facing: Vec3;
  /** Where it last came to rest on the ground, so a step that could change nothing is skipped. */
  rest?: { readonly pos: Vec3; readonly facing: Vec3; readonly version: number } | undefined;
}

export class ActorSystem {
  // Naked spawns never enter this projection, avoiding a crowd scan on item ticks.
  private readonly equippedActors = new Map<number, Actor>();

  itemOwners(): Iterable<readonly [number, Actor]> {
    return this.equippedActors;
  }

  private trackEquipment(id: number, actor: Actor): void {
    if (hasEquipment(actor)) {
      this.equippedActors.set(id, actor);
    }
  }

  protected readonly agentHorde: AgentHorde;

  private readonly agent: AgentController;

  readonly store: EntityStore<Actor>;
  private readonly options: ActorSystemOptions;
  /** What every actor poses against, its hit regions and its spit included: the ground a crawling body lies along. */
  private readonly poseScene: ActorPoseScene;
  private globs: { state: AcidGlobState; type: ActorDef }[] = [];
  private puddles: { state: AcidPuddleState; type: ActorDef }[] = [];
  private nextPuddleId = 0;
  private volleys: CastVolleyState[] = [];
  private projectiles: CastProjectileState[] = [];

  get acidPuddles(): readonly Readonly<AcidPuddleState>[] {
    return this.puddles.map(({ state }) => state);
  }

  get acidDisks(): AcidDisk[] {
    const disks: AcidDisk[] = this.puddles.map(({ state, type }) => ({
      pos: state.pos,
      radiusMetres: type.acidSpit!.puddle.radiusMetres,
      color: type.acidSpit!.presentation.color,
      persistent: false,
    }));
    for (const spill of this.options.siteSpills ?? []) {
      if (this.options.spillSupported?.(spill)) {
        disks.push(spill);
      }
    }
    return disks;
  }

  get acidGlobs(): readonly Readonly<AcidGlobState>[] {
    return this.globs.map(({ state }) => state);
  }

  get castVolleys(): readonly Readonly<CastVolleyState>[] {
    return this.volleys;
  }

  /** Shots in flight, for drawing; positions in blocks. */
  get castProjectiles(): readonly Readonly<CastProjectileState>[] {
    return this.projectiles;
  }

  /**
   * Takes a paid cast's volleys; from here they are simulation state, saved like a glob in flight.
   * `delaySimSeconds` is how long after the last actor step the cast was paid for.
   */
  scheduleCastVolleys(requests: readonly ProjectileVolleyRequest[], delaySimSeconds: number): void {
    this.volleys.push(...requests.map((request) => castVolley(request, delaySimSeconds)));
  }
  private readonly tickScratch = createActorTickScratch();
  private readonly groundEntries: { cell: Vec3; id: EntityId | undefined }[] = [];

  private collectEntry(id?: EntityId) {
    return this.options.onGroundEntry ? (cell: Vec3) => this.groundEntries.push({ cell, id }) : undefined;
  }

  private readonly bashHarms: { id: EntityId; harm: NonNullable<ObstacleBlow['harm']> }[] = [];

  /** A bash lands mid-turn, so its harm waits for every turn to end: an actor it kills never finishes a move dead. */
  private resolveBashHarms(): void {
    for (const { id, harm } of this.bashHarms) {
      this.injureVitals(id, harm.damage, harm.kind);
    }
    this.bashHarms.length = 0;
  }

  private resolveGroundEntries(): void {
    for (const { cell, id } of this.groundEntries) {
      if (id === undefined || this.store.get(id)) {
        this.options.onGroundEntry?.(cell, id);
      }
    }
    this.groundEntries.length = 0;
  }
  private frozen = false;
  private readonly solidBricks: SolidBricks;
  /** Per body: its fused mass's shape and the last facing it turned to without meeting terrain; null otherwise. */
  private readonly shapes = new WeakMap<Body, FusedMassCollider | null>();
  private readonly deadShapes = new WeakMap<Body, FusedMassShape>();
  private readonly missing = new WeakMap<
    Actor,
    { carved: readonly number[]; severed: number; missing: MissingFlesh }
  >();

  constructor(options: ActorSystemOptions) {
    this.options = options;
    const { blockSize, actorFigureFiles, isSolid, physics } = options;
    this.poseScene = {
      registry: options.inventory?.registry,
      blockSize,
      actorFigureFiles,
      ...(physics.slopes ? { ground: { isSolid, slopes: physics.slopes } } : {}),
    };
    this.store = options.store ?? new MapEntityStore<Actor>();
    this.solidBricks = options.solidBricks ?? testedBricks(options.isSolid);

    this.agentHorde = new AgentHorde(this.options, this.store);
    this.agent = new AgentController({
      options: this.options,
      tickScratch: this.tickScratch,
      store: this.store,
      agentHorde: this.agentHorde,
      holdSpitGround,
      queueHarm: (id, harm) => this.bashHarms.push({ id, harm }),
    });
    this.options.watchChunks?.((cx, cy, cz, cell) => {
      this.changedChunks.set(`${cx},${cy},${cz}`, [cx, cy, cz]);
      this.agentHorde.terrainChanged(cx, cy, cz, cell);
    });
    if (options.vehicleObstruction) {
      this.vehicleBoxes = new OccluderBoundsView(options.vehicleObstruction);
      // What already stands when the system is built is no change, so a loaded save's waits survive the first sync.
      this.vehicleBoxes.record();
    }
  }

  private get bodySolid(): SolidAt {
    return this.options.bodySolid ?? this.options.isSolid;
  }

  readonly shapeOf: ShapeOf = (body) =>
    this.deadShapes.get(body) ?? this.colliderOf(body)?.shape ?? this.options.physics.shapeOf?.(body);

  /** How many way-past probes every held-up actor has run, so a debug readout or test can count their rate (#1957). */
  wayAroundProbeCount(): number {
    return this.agent.wayAroundProbeCount();
  }

  /** Chunks awaiting the next obstruction sync, so a test can check pending invalidation stays bounded (#1957). */
  pendingChunkChanges(): number {
    return this.changedChunks.size;
  }

  private colliderOf(body: Body): FusedMassCollider | undefined {
    let collider = this.shapes.get(body);
    if (collider === undefined) {
      const actor = [...this.store.entries()].find(([, candidate]) => candidate.body === body)?.[1];
      collider =
        actor?.type.model === 'fused-mass'
          ? {
              actor,
              shape: new FusedMassShape(
                this.fusedMassOf(actor.type, actor.figureSeed),
                this.options.blockSize,
                this.solidBricks,
              ),
              facing: copy(actor.facing),
            }
          : null;
      this.shapes.set(body, collider);
    }
    if (!collider) {
      return undefined;
    }
    const { actor, shape } = collider;
    shape.keep(actor.carved, actor.severed.length, () => this.missingFor(actor));
    shape.face(actor.facing);
    return collider;
  }

  /** The flesh a fused mass has lost, rebuilt only when its holes or severed members change. */
  private missingFor(actor: Actor): MissingFlesh {
    const cached = this.missing.get(actor);
    if (cached && cached.carved === actor.carved && cached.severed === actor.severed.length) {
      return cached.missing;
    }
    const missing = missingFlesh(this.fusedMassOf(actor.type, actor.figureSeed), actor);
    this.missing.set(actor, { carved: actor.carved, severed: actor.severed.length, missing });
    return missing;
  }

  /** The built figure an actor of `type` and figure seed draws, from this system's loaded figure files. */
  figureFor(type: ActorDef, figureSeed: number): ActorFigureFile {
    return actorFigure(this.options.actorFigureFiles, type, figureSeed);
  }

  /** The figure of a fused-mass body; throws for any other body. */
  private fusedMassOf(type: ActorDef, figureSeed: number): FusedMassFigure {
    const { fusedMass } = this.figureFor(type, figureSeed);
    if (!fusedMass) {
      throw new Error(`Actor type ${type.id} has no fused-mass figure`);
    }
    return fusedMass;
  }

  private crawls(actor: Actor): boolean {
    return actorCrawls(actor, this.figureFor(actor.type, actor.figureSeed).body);
  }

  private hobbled(actor: Actor): boolean {
    return actorHobbled(actor, this.figureFor(actor.type, actor.figureSeed).body);
  }

  private gaitPhaseGain(actor: Actor, travelledMetres: number): number {
    return gaitPhaseGain(actor, this.figureFor(actor.type, actor.figureSeed), travelledMetres);
  }

  /**
   * Turns a fused mass clear of terrain. A turn that swings its flesh into terrain shoves the body off it by the
   * shortest push that frees the turned flesh, as a body against a wall pivots off it to turn, and that tick
   * it doesn't also move back into what it was pushed off. When no push as far as the turn moved its flesh
   * frees it, it keeps the last facing that was clear. If both overlap (it started in terrain), the turn stands.
   */
  private settleTurn(actor: Actor): void {
    const collider = this.colliderOf(actor.body);
    if (!collider) {
      return;
    }
    const { facing, shape } = collider;
    if (actor.facing[0] === facing[0] && actor.facing[1] === facing[1] && actor.facing[2] === facing[2]) {
      return;
    }
    const { pos } = actor.body;
    if (shape.overlapsTerrain(pos)) {
      shape.face(facing);
      const wasClear = !shape.overlapsTerrain(pos);
      shape.face(actor.facing);
      const turn = Math.abs(wrapAngle(angleOf(actor.facing) - angleOf(facing)));
      if (wasClear && !pushTurn(actor.body, shape, turn)) {
        shape.face(facing);
        actor.facing = copy(facing);
        return;
      }
    }
    collider.facing = copy(actor.facing);
  }
  /**
   * Whether a fused mass's step this tick could change nothing, so its shape tests are skipped: it rests on
   * the ground where it last came to rest, neither moving nor turning, and no solid block has changed.
   */
  private restsStill(actor: Actor): boolean {
    const rest = this.colliderOf(actor.body)?.rest;
    const { body, facing } = actor;
    if (
      !(rest && body.onGround) ||
      body.vel[0] !== 0 ||
      body.vel[1] > 0 ||
      body.vel[2] !== 0 ||
      rest.version !== this.solidBricks.version ||
      rest.pos.some((value, axis) => value !== body.pos[axis]) ||
      rest.facing.some((value, axis) => value !== facing[axis])
    ) {
      return false;
    }
    body.vel[1] = 0;
    return true;
  }

  private noteRest(actor: Actor): void {
    const collider = this.colliderOf(actor.body);
    if (collider) {
      collider.rest = actor.body.onGround
        ? { pos: copy(actor.body.pos), facing: copy(actor.facing), version: this.solidBricks.version }
        : undefined;
    }
  }

  get isFrozen(): boolean {
    return this.frozen;
  }

  /** Debug-only caller-controlled pause for living actor AI; this state is deliberately not saved. */
  setFrozen(frozen: boolean): void {
    if (this.frozen === frozen) {
      return;
    }
    this.frozen = frozen;
    if (frozen) {
      for (const [, actor] of this.store.entries()) {
        this.captureRenderPrevious(actor);
        if (!actor.incapacitated) {
          actor.attackWindup = 0;
          actor.spitWindup = 0;
          actor.pounceSimSeconds = undefined;
        }
      }
    }
  }

  private captureRenderPrevious(actor: Actor, time?: number): void {
    actor.renderPrevious = {
      pos: copy(actor.body.pos),
      facing: copy(actor.facing),
      headYaw: actor.headYaw,
      gaitPhase: actor.gaitPhase,
      ...(time === undefined ? {} : { time }),
    };
  }

  snapshotState(foodAt?: number): Readonly<ActorSystemState> {
    return freezeSnapshot({
      nextEntityId: this.store.nextId,
      nextPuddleId: this.nextPuddleId,
      actors: [...this.store.entries()].map(([id, actor]) => snapshotActor(id, actor, snapshotAgent(actor), foodAt)),
      hordes: [...this.agentHorde.hordes.values()].map(({ state: horde, rng }) => snapshotHorde(horde, rng)),
      acidGlobs: this.globs.map(({ state }) => ({ ...state, pos: [...state.pos], velocity: [...state.velocity] })),
      acidPuddles: this.puddles.map(({ state }) => ({ ...state, pos: [...state.pos] })),
      castVolleys: this.volleys.map(copyCastVolley),
      castProjectiles: this.projectiles.map(copyCastProjectile),
    });
  }

  private restorePuddles(state: ActorSystemState, resolveType: (id: string) => ActorDef | undefined) {
    if (!Number.isSafeInteger(state.nextPuddleId) || state.nextPuddleId < 0) {
      throw new Error('Invalid acid puddle sequence');
    }
    const puddleIds = new Set<number>();
    return state.acidPuddles.map((puddle) => {
      const type = resolveType(puddle.type);
      if (
        !(
          type?.acidSpit &&
          validVec3State(puddle.pos) &&
          Number.isFinite(puddle.remainingSimSeconds) &&
          Number.isSafeInteger(puddle.id)
        ) ||
        puddle.id < 0 ||
        puddle.id >= state.nextPuddleId ||
        puddleIds.has(puddle.id) ||
        puddle.remainingSimSeconds <= 0 ||
        !Number.isFinite(puddle.damagePerSimSecond) ||
        puddle.damagePerSimSecond < 0
      ) {
        throw new Error('Invalid acid puddle state');
      }
      puddleIds.add(puddle.id);
      return { state: { ...puddle, pos: copy(puddle.pos) }, type: type! };
    });
  }

  private restoreHordes(state: ActorSystemState, resolveType: (id: string) => ActorDef | undefined): void {
    this.agentHorde.hordes.clear();
    for (const horde of state.hordes ?? []) {
      if (!validHordeSnapshotState(horde, this.agentHorde.hordes.has(horde.id), resolveType)) {
        throw new Error(`Invalid horde state ${horde.id}`);
      }
      this.agentHorde.hordes.set(horde.id, {
        state: {
          id: horde.id,
          type: horde.type,
          attention: [...horde.attention],
          target: [...horde.target],
          mode: horde.mode,
          roamTimer: horde.roamTimer,
          riledUntilSimSeconds: horde.riledUntilSimSeconds,
          ...(horde.followed === undefined ? {} : { followed: { ...horde.followed } }),
          ...(horde.approach === undefined ? {} : { approach: { ...horde.approach } }),
          ...(horde.siege === undefined ? {} : { siege: copySiege(horde.siege) }),
          ...(horde.refused === undefined ? {} : { refused: copyRefusal(horde.refused) }),
          habituated: horde.habituated.map((habituation) => ({ ...habituation })),
          glass: copyGlassMemory(horde.glass),
          lastNoiseId: horde.lastNoiseId,
        },
        rng: new Rng(horde.rng),
      });
    }
  }

  private restoreWorn(worn: ActorState['worn']): Actor['worn'] {
    if (!worn || typeof worn !== 'object' || Array.isArray(worn)) {
      throw new Error('Missing actor worn ownership');
    }
    if (!this.options.inventory && Object.values(worn).some(Boolean)) {
      throw new Error('Actor equipment requires the shared inventory');
    }
    return Object.fromEntries(
      Object.entries(worn)
        .filter((entry) => entry[1] !== undefined)
        .map(([slot, item]) => [slot, restoreItem(this.options.inventory!.registry, item!)]),
    );
  }

  restoreState(state: ActorSystemState, resolveType: (id: string) => ActorDef | undefined): void {
    if (this.store.size > 0) {
      throw new Error('Actor state restores only into an empty entity store');
    }
    if (state.actors.some(({ actor }) => Object.keys(actor.worn ?? {}).length > 0 || actor.carry?.length)) {
      this.options.inventory?.validateActorItems(state.actors);
    }
    const puddles = this.restorePuddles(state, resolveType);
    const globs = state.acidGlobs.map((glob) => {
      const type = resolveType(glob.type);
      const valid =
        type?.acidSpit?.moves.some((move) => move.id === glob.move) &&
        Number.isSafeInteger(glob.source) &&
        glob.source >= 1 &&
        glob.source < state.nextEntityId &&
        validVec3State(glob.pos) &&
        validVec3State(glob.velocity) &&
        Number.isFinite(glob.damage) &&
        glob.damage >= 0 &&
        Number.isFinite(glob.puddleDamagePerSimSecond) &&
        glob.puddleDamagePerSimSecond >= 0 &&
        Number.isFinite(glob.regionRoll) &&
        glob.regionRoll >= 0 &&
        glob.regionRoll < 1;
      if (!(type && valid)) {
        throw new Error('Invalid acid glob state');
      }
      return { state: { ...glob, pos: copy(glob.pos), velocity: copy(glob.velocity) }, type };
    });
    const cast = restoredCastFlight(state);
    const entries = state.actors.map(
      // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: Validate every persisted actor invariant before mutating the entity store.
      ({ id, actor }) => {
        if (
          !Number.isSafeInteger(id) ||
          id < 1 ||
          (actor.agent !== undefined &&
            (!(
              validRngState(actor.agent.behaviorRng) &&
              validRngState(actor.agent.soundRng) &&
              Number.isFinite(actor.agent.idleSoundTimer)
            ) ||
              actor.agent.idleSoundTimer < 0)) ||
          !validRngState(actor.dismemberRng) ||
          !validRngState(actor.spitRng) ||
          !validSpitTimers(actor) ||
          !validPounceTimers(actor) ||
          !validStaggerTime(actor) ||
          !validActorBodyEventState(actor) ||
          !validActorEventState(actor) ||
          !validHordeMemberState(actor) ||
          !Number.isSafeInteger(actor.figureSeed) ||
          !validHitFlinchTime(actor.hitFlinchTime) ||
          !validStanceWeight(actor.stanceWeight) ||
          typeof actor.chaseStance !== 'boolean' ||
          !validStepOffset(actor.stepOffset) ||
          !validObstacleWanderState(actor) ||
          typeof actor.incapacitated !== 'boolean'
        ) {
          throw new Error(`Invalid actor state for entity ${id}`);
        }
        const type = resolveType(actor.type);
        if (!type) {
          throw new Error(`Missing actor type ${actor.type}`);
        }
        if (!savedAttributesMatch(this.options, actor.attributes, actor.attributeMembers)) {
          throw new Error(`Invalid actor attributes for entity ${id}`);
        }
        if ((actor.agent !== undefined) !== (type.agent !== undefined)) {
          throw new Error(`Invalid agent presence for entity ${id}`);
        }
        if ((!type.attack && (actor.attackWindup > 0 || actor.attackWait > 0)) || (!type.agent && actor.chaseStance)) {
          throw new Error(`Invalid actor state for entity ${id}`);
        }
        if (type.model === 'fused-mass' && actor.figureSeed !== FUSED_MASS_FIGURE_SEED) {
          throw new Error(`Invalid fused-mass figure seed for entity ${id}`);
        }
        if (type.model !== 'fused-mass' && !requiredFigureSeeds(type).includes(actor.figureSeed)) {
          throw new Error(`Invalid actor state for entity ${id}`);
        }
        const expectedRegions = actorRegionsFor(type, this.figureFor(type, actor.figureSeed).body);
        const expectedRegionIds = Object.keys(expectedRegions);
        if (
          !actor.regions ||
          Object.keys(actor.regions).length !== expectedRegionIds.length ||
          expectedRegionIds.some((region) => {
            const health = actor.regions[region];
            return !Number.isFinite(health) || health! < 0 || health! > expectedRegions[region]!;
          })
        ) {
          throw new Error(`Invalid actor regions for entity ${id}`);
        }
        if (type.model === 'fused-mass') {
          const envelope = actorBodyDimensions(type, this.options.blockSize);
          if (
            actor.body.halfWidth !== envelope.halfWidth ||
            actor.body.halfDepth !== envelope.halfDepth ||
            actor.body.height !== envelope.height
          ) {
            throw new Error(`Invalid fused-mass collision envelope for entity ${id}`);
          }
          const validParts = new Set(
            this.fusedMassOf(type, actor.figureSeed)
              .manifest.parts.filter((part) => part.severable)
              .map((part) => part.id),
          );
          if (
            new Set(actor.severed).size !== actor.severed.length ||
            actor.severed.some((part) => !validParts.has(part))
          ) {
            throw new Error(`Invalid fused-mass severed parts for entity ${id}`);
          }
        }
        if (!validCarvedCells(type.carving ? this.fusedMassOf(type, actor.figureSeed) : undefined, actor.carved)) {
          throw new Error(`Invalid carved cells for entity ${id}`);
        }
        if (actor.spitWindup > 0 && type.acidSpit === undefined) {
          throw new Error(`Invalid acid spit state for entity ${id}`);
        }
        if (
          actor.pounceSimSeconds !== undefined &&
          (type.pounce === undefined ||
            actor.pounceSimSeconds >= pounceClipOf(this.figureFor(type, actor.figureSeed)).durationSimSeconds!)
        ) {
          throw new Error(`Invalid pounce state for entity ${id}`);
        }
        if (actor.searched !== undefined && !(actor.searched && actor.incapacitated)) {
          throw new Error(`Invalid searched state for entity ${id}`);
        }
        if (!Array.isArray(actor.carry)) {
          throw new Error('Missing actor carry ownership');
        }
        if (actor.outfit !== undefined && !this.options.inventory?.registry.actorOutfits.has(actor.outfit)) {
          throw new Error(`Missing actor outfit ${actor.outfit}`);
        }
        if (actor.carry.length > 0 && !this.options.inventory) {
          throw new Error('Actor equipment requires the shared inventory');
        }
        const {
          type: _type,
          agent: _savedAgent,
          attributeMembers: _attributeMembers,
          dismemberRng,
          spitRng,
          ...fields
        } = actor;
        const restored: Actor = {
          ...(actor.agent === undefined
            ? {}
            : {
                agent: {
                  ...actor.agent,
                  behaviorRng: new Rng(actor.agent.behaviorRng),
                  soundRng: new Rng(actor.agent.soundRng),
                  glass: copyGlassMemory(actor.agent.glass),
                  lastNoiseId: actor.agent.lastNoiseId ?? undefined,
                  home: [...actor.agent.home],
                  ...(actor.agent.searchAnchor === undefined ? {} : { searchAnchor: [...actor.agent.searchAnchor] }),
                  searchHeading: [...actor.agent.searchHeading],
                  strollHeading: [...actor.agent.strollHeading],
                  ...(actor.agent.obstacleWanderHeading === undefined
                    ? {}
                    : { obstacleWanderHeading: [...actor.agent.obstacleWanderHeading] as Vec3 }),
                  ...(actor.agent.hordeOffset === undefined
                    ? {}
                    : { hordeOffset: [...actor.agent.hordeOffset] as Vec3 }),
                  ...(actor.agent.lastPerceived === undefined ? {} : { lastPerceived: [...actor.agent.lastPerceived] }),
                  ...(actor.agent.activeLight === undefined
                    ? {}
                    : { activeLight: lightSpotOf(actor.agent.activeLight) }),
                  spentLights: copySpentLights(actor.agent.spentLights),
                },
              }),
          ...fields,
          worn: this.restoreWorn(actor.worn),
          carry: actor.carry.map((item) => restoreItem(this.options.inventory!.registry, item)),
          type,
          modifiers: [],
          attributes: { ...actor.attributes },
          regions: { ...actor.regions },
          dismemberRng: new Rng(dismemberRng),
          spitRng: new Rng(spitRng),
          footstepClock: { ...actor.footstepClock },
          body: { ...actor.body, pos: [...actor.body.pos], vel: [...actor.body.vel] },
          facing: [...actor.facing],
          tier: this.tierAt(actor.body.pos, this.options.player()),
          renderPrevious: {
            pos: [...actor.body.pos],
            facing: [...actor.facing],
            headYaw: actor.headYaw,
            gaitPhase: actor.gaitPhase,
          },
          severed: [...actor.severed],
          carved: [...actor.carved],
        };
        return [id, restored] as const;
      },
    );
    this.store.restore(entries, state.nextEntityId);
    this.equippedActors.clear();
    for (const [id, actor] of entries) {
      this.trackEquipment(id, actor);
    }
    this.globs = globs;
    this.puddles = puddles;
    this.nextPuddleId = state.nextPuddleId;
    this.volleys = cast.volleys;
    this.projectiles = cast.projectiles;
    this.restoreHordes(state, resolveType);
    this.agentHorde.indexMembers();
    for (const [, actor] of this.store.entries()) {
      if (actor.agent?.hordeId !== undefined) {
        const horde = this.agentHorde.hordes.get(actor.agent.hordeId)?.state;
        if (!horde || horde.type !== actor.type.id) {
          throw new Error(`Missing or mismatched horde ${actor.agent.hordeId} for actor`);
        }
      }
    }
  }

  private spawnEquipment(type: ActorDef, outfitMix: string | undefined): Pick<Actor, 'outfit' | 'worn' | 'carry'> {
    if (outfitMix === undefined) {
      return { worn: {}, carry: [] };
    }
    const { inventory } = this.options;
    if (!inventory) {
      throw new Error('Actor outfits require the shared inventory');
    }
    return drawActorOutfit(inventory, type, outfitMix, {
      seed: this.options.seed ?? 0,
      id: this.store.nextId,
    });
  }

  add(type: ActorDef, position: Vec3, facing: Vec3 = [0, 0, -1], outfitMix?: string): EntityId {
    const direction = unit(facing);
    const figureSeed =
      type.model === 'fused-mass'
        ? FUSED_MASS_FIGURE_SEED
        : requiredFigureSeeds(type)[
            Rng.stream(this.options.seed ?? 0, `actor-figure:${this.store.nextId}`).int(
              0,
              requiredFigureSeeds(type).length - 1,
            )
          ]!;
    const dimensions = actorBodyDimensions(type, this.options.blockSize);
    const actor: Actor = {
      ...this.spawnEquipment(type, outfitMix),
      ...(type.agent
        ? {
            agent: {
              home: copy(position),
              mode: 'idle',
              investigationTier: undefined,
              glass: emptyGlassMemory(),
              behaviorRng: Rng.stream(this.options.seed ?? 0, `actor:${this.store.nextId}`),
              soundRng: Rng.stream(this.options.seed ?? 0, `actor-sound:${this.store.nextId}`),
              idleSoundTimer: 8,
              modeTimer: 0,
              searchAnchor: undefined,
              spentLights: [],
              searchTimer: 0,
              searchStrolling: false,
              searchHeading: copy(direction),
              strollHeading: copy(direction),
              obstacleWanderRemaining: 0,
              wayAroundProbeWait: 0,
              obstacleSlideSide: 0,
              bashResisted: false,
              obstacleBashWait: 0,
              bodyLookTarget: angleOf(direction),
              headYawTarget: 0,
              lookTimer: 0,
            },
          }
        : {}),
      type,
      modifiers: [],
      attributes: { ...type.attributes },
      tier: this.tierAt(position, this.options.player()),
      body: {
        pos: copy(position),
        vel: [0, 0, 0],
        halfWidth: dimensions.halfWidth,
        ...(dimensions.halfDepth === undefined ? {} : { halfDepth: dimensions.halfDepth }),
        height: dimensions.height,
        onGround: false,
      },
      facing: direction,
      dismemberRng: Rng.stream(this.options.seed ?? 0, `actor-dismember:${this.store.nextId}`),
      spitRng: Rng.stream(this.options.seed ?? 0, `actor-spit:${this.store.nextId}`),
      horizontalSpeed: 0,
      obstacleContact: false,
      headYaw: 0,
      chaseStance: false,
      swayValue: 0,
      swayStart: 0,
      swayTarget: 0,
      swayElapsed: 0,
      swayDuration: 0,
      lurchValue: 1,
      lurchStart: 1,
      lurchTarget: 1,
      lurchElapsed: 0,
      lurchDuration: 0,
      stumbleFactor: 1,
      stumbleElapsed: 0,
      stumbleDuration: 0,
      renderPrevious: { pos: copy(position), facing: copy(direction), headYaw: 0, gaitPhase: 0 },
      regions: actorRegionsFor(type, this.figureFor(type, figureSeed).body),
      figureSeed,
      incapacitated: false,
      attackWait: 0,
      attackWindup: 0,
      spitWindup: 0,
      staggerSimSeconds: 0,
      spitWait: 0,
      pounceWait: 0,
      gaitPhase: 0,
      footstepClock: initialActorFootstepClock(type.stepLength),
      wanderClock: 0,
      stepOffset: 0,
      severed: [],
      carved: [],
    };
    const id = this.store.add(actor);
    this.trackEquipment(id, actor);
    if (actor.agent && type.agent) {
      actor.agent.idleSoundTimer = inRange(actor.agent.soundRng, type.agent.idleSound.intervalSimSeconds);
      this.agent.beginIdle(actor);
    }
    return id;
  }

  /** Adds an actor the site puts somewhere: it is asked whether it stands clear there, as a horde's member is. */
  addOccupant(type: ActorDef, position: Vec3, facing: Vec3, outfitMix?: string): EntityId {
    const id = this.add(type, position, facing, outfitMix);
    this.store.get(id)!.awaitsGround = true;
    return id;
  }

  // biome-ignore lint/complexity/useMaxParams: Horde identity and creation parameters remain distinct from actor state.
  addHorde(id: string, type: ActorDef, center: Vec3, count: number, outfitMix?: string): void {
    this.assertHordeFree(id, type, count, center);
    this.placeHorde(id, type, center, hordeSpread([{ type, count }], this.options.blockSize)[0]!, outfitMix);
  }

  /** A horde sent from `center` to `target`, which also becomes its last attention. */
  releaseHorde(
    id: string,
    type: ActorDef,
    { center, count, target, outfitMix }: { center: Vec3; count: number; target: Vec3; outfitMix?: string },
  ) {
    this.addHorde(id, type, center, count, outfitMix);
    this.sendHorde(id, target);
  }

  /**
   * One release of several kinds: each kind is its own horde, `<id>:<index>` in the given order, all spread on one
   * spiral from `center` and sent to `target`. A horde has one type, whose tuning drives it, so kinds keep their own
   * pace. Every kind draws its outfits from the one mix of the release's creation site. See
   * `packages/deadvox/DESIGN.md`, "Scenario events".
   */
  releaseHordes(
    id: string,
    kinds: readonly HordeKind[],
    { center, target, outfitMix }: { center: Vec3; target: Vec3; outfitMix?: string | undefined },
  ): void {
    if (kinds.length === 0) {
      throw new Error(`Horde release ${id} has no members`);
    }
    kinds.forEach(({ type, count }, index) => {
      this.assertHordeFree(`${id}:${index}`, type, count, center);
    });
    const offsets = hordeSpread(kinds, this.options.blockSize);
    kinds.forEach(({ type }, index) => {
      this.placeHorde(`${id}:${index}`, type, center, offsets[index]!, outfitMix);
      this.sendHorde(`${id}:${index}`, target);
    });
  }

  private assertHordeFree(id: string, type: ActorDef, count: number, center: Vec3): void {
    if (
      !(type.agent && id) ||
      this.agentHorde.hordes.has(id) ||
      !Number.isSafeInteger(count) ||
      count < 1 ||
      !center.every(Number.isFinite)
    ) {
      throw new Error(`Invalid or duplicate horde ${id}`);
    }
  }

  // biome-ignore lint/complexity/useMaxParams: Horde identity and creation parameters remain distinct from actor state.
  private placeHorde(id: string, type: ActorDef, center: Vec3, offsets: readonly Vec3[], outfitMix?: string): void {
    const state = {
      id,
      type: type.id,
      attention: copy(center),
      target: copy(center),
      mode: 'stray' as const,
      roamTimer: 0,
      habituated: [],
      glass: emptyGlassMemory(),
      lastNoiseId: 0,
    };
    const rng = Rng.stream(this.options.seed ?? 0, `horde:${id}`);
    this.agentHorde.hordes.set(id, { state, rng });
    for (const offset of offsets) {
      const position = this.onGeneratedFloor(type, center, offset);
      const memberId = this.add(type, position, [center[0] - position[0], 0, center[2] - position[2]], outfitMix);
      const member = this.store.get(memberId)!;
      member.agent!.hordeId = id;
      member.agent!.hordeOffset = [...offset];
      member.agent!.home = copy(position);
      member.body.onGround = true;
      member.awaitsGround = true;
      this.agentHorde.join(memberId, member);
    }
  }

  /**
   * Where a member of a release is placed: over the generator's floor under its body, keeping the centre's height
   * over its own, such as a storey's. It reads no blocks, so it can't follow what is loaded.
   */
  private onGeneratedFloor(type: ActorDef, center: Vec3, [dx, , dz]: Vec3): Vec3 {
    const { terrainFloor: floor, blockSize } = this.options;
    const [x, z] = [center[0] + dx, center[2] + dz];
    if (!floor) {
      return [x, center[1], z];
    }
    const { halfWidth, halfDepth = halfWidth } = actorBodyDimensions(type, blockSize);
    const rise =
      terrainStance(x, z, floor, { halfWidth, halfDepth }) -
      Math.round(floor(Math.floor(center[0]), Math.floor(center[2])));
    return [x, center[1] + rise, z];
  }

  /**
   * Asks each newly placed actor whose ground is ready, in store order, whether it stands clear; placement can't know
   * the blocks, so this is where they are read. A search for another place is dear, so a step makes one: the others
   * that can't stay keep their mark for a later step. One waiting is asked as standing even after the physics has
   * set it falling, or the wait would leave it where nothing was ever meant to drop it.
   */
  private standReadyActors(entries: readonly (readonly [EntityId, Actor])[]): void {
    let searched = false;
    for (const [id, actor] of entries) {
      if (!actor.awaitsGround || actor.tier === 'unloaded') {
        continue;
      }
      if (!(actor.incapacitated || actor.body.buried || this.options.restrained?.(id) === true)) {
        const footing = this.footingOf(actor);
        if (!standsClear(footing, actor.body.pos)) {
          if (searched) {
            continue;
          }
          searched = true;
          this.moveToFooting(actor, footing);
        }
      }
      actor.awaitsGround = undefined;
    }
  }

  private moveToFooting(actor: Actor, footing: Footing): void {
    const { body } = actor;
    const spot = standingSpot(footing, body.pos);
    if (!spot) {
      return;
    }
    // A home that was where the actor was put is as wrong as that place.
    if (actor.agent?.home.every((value, axis) => value === body.pos[axis])) {
      actor.agent.home = copy(spot);
    }
    body.pos = copy(spot);
    body.vel = [0, 0, 0];
    body.onGround = true;
    actor.renderPrevious.pos = copy(spot);
  }

  private footingOf(actor: Actor): Footing {
    const { body, type } = actor;
    const { blockSize, physics, liquid, isLoaded, heightRange = [body.pos[1] - 64, body.pos[1] + 64] } = this.options;
    // A fused mass's shape is its own wherever it is tried; a window's is chosen by the place.
    const own = this.shapeOf(body);
    const collision = {
      isSolid: this.bodySolid,
      shapeOf: own && (() => own),
      terrainShapeOf: physics.terrainShapeOf,
      vehicles: physics.vehicles,
      // No slopes: the next step lifts a body in one onto it, so counting them would move members off every ramp.
    };
    const at = (pos: Vec3): Body => ({ ...body, pos });
    let others: readonly { body: Body; footprint: ReturnType<typeof spawnFootprint> }[] | undefined;
    return {
      halfWidth: body.halfWidth,
      halfDepth: body.halfDepth ?? body.halfWidth,
      step: physics.stepHeight + CONTACT_SKIN * 2,
      heights: heightRange,
      clear: (pos) => !terrainHits(at(pos), collision),
      ready: (x, z) => isLoaded?.(x, z) ?? true,
      // The feet come to rest a skin either side of the height tried: on a bed that cell is water, but on a rim
      // over water only the one under it is.
      drowned: ([x, y, z]) =>
        liquid !== undefined &&
        [0, 2 * CONTACT_SKIN].some((drop) => {
          const water = waterAtFeet(at([x, y - drop, z]), liquid);
          return water !== undefined && deepWater(water.depth);
        }),
      occupied: (pos) => {
        const mine = spawnFootprint(type, blockSize, pos[0], pos[2]);
        const meets = (other: Body): boolean =>
          pos[1] < other.pos[1] + other.height && other.pos[1] < pos[1] + body.height;
        const player = playerObstacles(this.options.player()).some(
          (other) =>
            meets(other) &&
            footprintsTouch(mine, {
              x: other.pos[0],
              z: other.pos[2],
              halfWidth: other.halfWidth,
              halfDepth: other.halfDepth ?? other.halfWidth,
              turned: false,
            }),
        );
        others ??= this.actorsNear(actor);
        return player || others.some((other) => meets(other.body) && footprintsTouch(mine, other.footprint));
      },
    };
  }

  /** The other actors a search from where `actor` is could run into, listed once for all the places it tries. */
  private actorsNear(actor: Actor) {
    const { blockSize } = this.options;
    const [x, , z] = actor.body.pos;
    const widest = (body: Body) => Math.max(body.halfWidth, body.halfDepth ?? body.halfWidth);
    return [...this.store.entries()].flatMap(([, other]) => {
      const { pos } = other.body;
      const reach = STANDING_REACH + widest(actor.body) + widest(other.body) + 1;
      return other !== actor && Math.abs(pos[0] - x) <= reach && Math.abs(pos[2] - z) <= reach
        ? [{ body: other.body, footprint: spawnFootprint(other.type, blockSize, pos[0], pos[2]) }]
        : [];
    });
  }

  private sendHorde(id: string, target: Vec3): void {
    const horde = this.agentHorde.hordes.get(id)!.state;
    horde.attention = copy(target);
    horde.target = copy(target);
    horde.mode = 'release';
  }

  private tickFrozen(dt: number, entries: readonly (readonly [EntityId, Actor])[] = [...this.store.entries()]): void {
    for (const [, actor] of entries) {
      this.captureRenderPrevious(actor);
      if (!actor.incapacitated) {
        continue;
      }
      this.tickIncapacitated(actor, dt);
    }
  }

  private tierAt(position: Vec3, player: PlayerSense): ActorTier {
    const loaded = this.options.isLoaded?.(position[0], position[2]) ?? true;
    if (!loaded) {
      return 'unloaded';
    }
    return horizontalDistance(position, player.pos) * this.options.blockSize <= this.options.activeActorRadiusMetres
      ? 'active'
      : 'background';
  }

  private classifyTiers(player: PlayerSense): readonly (readonly [EntityId, Actor])[] {
    const entries = [...this.store.entries()];
    for (const [, actor] of entries) {
      actor.tier = this.tierAt(actor.body.pos, player);
    }
    return entries;
  }

  /** Advances one deterministic slice of distant actors; scheduler ticks every slice, each actor every half-second. */
  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: Keep per-actor perception, target selection, and bounded collision step together.
  tickBackground(dt: number, time: number, sliceIndex = 0, sliceCount = 1): void {
    if (dt <= 0 || this.frozen) {
      return;
    }
    const player = this.options.player();
    const dayState = this.options.dayPhase();
    if (sliceIndex === 0) {
      this.agentHorde.updateHordes(dt, time, player, dayState.phase);
      this.syncObstructionChanges();
    }
    const { blockSize, isSolid } = this.options;
    const basePhysics = { ...this.options.physics, obstacles: playerObstacles(player), shapeOf: this.shapeOf };
    const scratch = this.tickScratch;
    scratch.dt = dt;
    scratch.time = time;
    scratch.player = player;
    scratch.dayState = dayState;
    scratch.blockSize = blockSize;
    scratch.isSolid = isSolid;
    scratch.isOpaque = this.options.isOpaque;
    scratch.sightCells = this.options.sightCells ?? this.options.isOpaque;
    const entries = [...this.store.entries()].filter(
      ([id, actor]) => actor.tier === 'background' && id % sliceCount === sliceIndex,
    );
    this.agent.indexIdleSoundDensity();
    for (const [id, actor] of entries) {
      this.captureRenderPrevious(actor, time);
      if (actor.body.buried) {
        this.holdBuried(actor);
        continue;
      }
      if (actor.incapacitated) {
        this.tickIncapacitated(actor, dt);
        continue;
      }
      scratch.id = id;
      scratch.actor = actor;
      scratch.pos = actor.body.pos;
      scratch.type = actor.type;
      if (actor.agent) {
        this.agent.prepareDecisionRng();
      }
      this.updateActorTimers();
      if (!actor.agent) {
        continue;
      }
      this.agent.updatePerception();
      this.agent.updateAttention();
      this.agent.forgetIndividualStimulus(actor, time);
    }
    this.agent.processChainStimuli(time);
    for (const [id, actor] of entries) {
      if (actor.incapacitated || actor.body.buried) {
        continue;
      }
      scratch.id = id;
      scratch.actor = actor;
      scratch.pos = actor.body.pos;
      scratch.type = actor.type;
      this.setProbes();
      const physics = { ...basePhysics, onGroundEntry: this.collectEntry(id) };
      if (!actor.agent) {
        stepBody(actor.body, dt, this.bodySolid, physics);
        continue;
      }
      this.agent.prepareDecisionRng();
      // A blow wound up near cannot land from out here; kept, it would land on the player's return without warning.
      actor.attackWindup = 0;
      let { direction, speed } = this.agent.backgroundIntent(scratch);
      if (this.hobbled(actor)) {
        speed = Math.min(speed, actor.type.speed.crawlMetresPerSimSecond);
      }
      if (actor.staggerSimSeconds > 0 || this.options.restrained?.(id) === true) {
        speed = 0;
      }
      speed *= this.bedPace(actor);
      actor.horizontalSpeed = speed;
      actor.body.vel[0] = (direction[0] * speed) / blockSize;
      actor.body.vel[2] = (direction[2] * speed) / blockSize;
      const before = copy(actor.body.pos);
      this.settleTurn(actor);
      if (actor.body.onGround) {
        stepBodyHorizontal(actor.body, {
          dx: actor.body.vel[0] * dt,
          dz: actor.body.vel[2] * dt,
          isSolid: this.bodySolid,
          params: physics,
        });
      } else {
        stepBody(actor.body, dt, this.bodySolid, physics);
      }
      const travelled = horizontalDistance(before, actor.body.pos) * blockSize;
      actor.gaitPhase += this.gaitPhaseGain(actor, travelled);
      this.agent.finishBackgroundStroll(actor);
    }
    this.resolveBashHarms();
    this.resolveGroundEntries();
  }

  private tickIncapacitated(actor: Actor, dt: number): void {
    actor.horizontalSpeed = 0;
    actor.attackWait = 0;
    actor.attackWindup = 0;
    actor.spitWindup = 0;
    actor.pounceSimSeconds = undefined;
    actor.body.vel[0] = 0;
    actor.body.vel[2] = 0;
    stepBody(actor.body, dt, this.bodySolid, { ...this.options.physics, obstacles: [], shapeOf: this.shapeOf });
  }

  private updateActorTimers(): void {
    const { actor, dt } = this.tickScratch;
    if (actor.hitFlinchTime !== undefined) {
      const nextFlinchTime = actor.hitFlinchTime + dt;
      actor.hitFlinchTime =
        nextFlinchTime >
        actorHitFlinchDuration(
          this.crawls(actor) ? 'legless-humanoid' : figureVariantOf(actor.type),
          this.figureFor(actor.type, actor.figureSeed),
        )
          ? undefined
          : nextFlinchTime;
    }
    actor.attackWait = Math.max(0, actor.attackWait - dt);
    actor.spitWait = Math.max(0, actor.spitWait - dt);
    actor.pounceWait = Math.max(0, actor.pounceWait - dt);
    actor.staggerSimSeconds = Math.max(0, actor.staggerSimSeconds - dt);
    if (actor.agent) {
      actor.agent.wayAroundProbeWait = Math.max(0, actor.agent.wayAroundProbeWait - dt);
      actor.agent.obstacleBashWait = Math.max(0, actor.agent.obstacleBashWait - dt);
    }
  }

  /**
   * Ends way-past probe waits early for actors standing near an obstruction the engine's change owners report:
   * standing pieces through the journal the lamp view cache reads (`src/core/lampReach.ts`), terrain through the
   * world's chunk watcher, vehicles through the solid boxes their occupancy projects. One read a tick per owner,
   * never a per-actor walk.
   */
  private syncObstructionChanges(): void {
    const boxes: { min: Vec3; max: Vec3 }[] = [];
    const lostPieceReach = this.changedPieceBoxes(boxes);
    this.changedChunkBoxes(boxes);
    this.changedVehicleBoxes(boxes);
    if (lostPieceReach || boxes.length > 0) {
      this.endWaysAroundNear(lostPieceReach ? undefined : boxes);
    }
  }

  /** Boxes of standing pieces the journal reports changed since its mark; true when the journal's reach was lost. */
  private changedPieceBoxes(boxes: { min: Vec3; max: Vec3 }[]): boolean {
    const standing = this.options.standingChanges;
    if (!standing) {
      return false;
    }
    const since = this.standingAt ?? standing.mark();
    const changed = standing.changesSince(since);
    this.standingAt = standing.mark();
    if (changed === undefined) {
      return true;
    }
    for (const { pos, size } of changed) {
      boxes.push({ min: [pos[0], pos[1], pos[2]], max: [pos[0] + size[0], pos[1] + size[1], pos[2] + size[2]] });
    }
    return false;
  }

  /** Boxes of chunks whose blocks changed since the last sync, in watcher order. */
  private changedChunkBoxes(boxes: { min: Vec3; max: Vec3 }[]): void {
    if (!this.options.watchChunks) {
      return;
    }
    for (const [cx, cy, cz] of this.changedChunks.values()) {
      boxes.push({
        min: [cx * CHUNK, cy * CHUNK, cz * CHUNK],
        max: [(cx + 1) * CHUNK, (cy + 1) * CHUNK, (cz + 1) * CHUNK],
      });
    }
    this.changedChunks.clear();
  }

  /** Boxes of vehicle obstruction that left or arrived since the last sync, their old and new bounds alike. */
  private changedVehicleBoxes(boxes: { min: Vec3; max: Vec3 }[]): void {
    this.vehicleBoxes?.refresh(({ min, max }) => boxes.push({ min: [...min], max: [...max] }));
  }

  /** `changed` undefined means an owner lost its change history, so every waiting actor probes anew. */
  private endWaysAroundNear(changed: readonly { min: Readonly<Vec3>; max: Readonly<Vec3> }[] | undefined): void {
    for (const [, actor] of this.store.entries()) {
      const { agent } = actor;
      if (!agent || agent.wayAroundProbeWait <= 0) {
        continue;
      }
      const reach = (actor.type.agent?.wander.wayAroundReachMetres ?? 0) / this.options.blockSize;
      if (changed !== undefined && !changed.some((box) => this.obstructionNear(actor, box, reach))) {
        continue;
      }
      agent.wayAroundProbeWait = 0;
    }
  }

  /** The actor's box grown by its way-around reach against the changed obstruction's box: a probe read that wide. */
  private obstructionNear(actor: Actor, box: { min: Readonly<Vec3>; max: Readonly<Vec3> }, reach: number): boolean {
    const [x, y, z] = actor.body.pos;
    const { halfWidth } = actor.body;
    const halfDepth = actor.body.halfDepth ?? halfWidth;
    const [minX, minY, minZ] = box.min;
    const [maxX, maxY, maxZ] = box.max;
    return (
      minX < x + halfWidth + reach &&
      maxX > x - halfWidth - reach &&
      minY < y + actor.body.height + reach &&
      maxY > y - reach &&
      minZ < z + halfDepth + reach &&
      maxZ > z - halfDepth - reach
    );
  }

  private standingAt: number | undefined;
  private readonly vehicleBoxes: OccluderBoundsView | undefined;
  /** Chunk coordinates awaiting the next obstruction sync, keyed by chunk: repeats coalesce to one entry. */
  private readonly changedChunks = new Map<string, Vec3>();

  private bedPace(actor: Actor): number {
    const { liquid } = this.options;
    return liquid && !actor.type.breathes ? (waterAtFeet(actor.body, liquid)?.pace ?? 1) : 1;
  }

  private updateMovementSpeed(): void {
    const scratch = this.tickScratch;
    const { actor, type, dt } = scratch;
    if (this.hobbled(actor)) {
      scratch.desiredSpeed = Math.min(scratch.desiredSpeed, type.speed.crawlMetresPerSimSecond);
      actor.horizontalSpeed = Math.min(actor.horizontalSpeed, type.speed.crawlMetresPerSimSecond);
    }
    if (
      (!this.hobbled(actor) && actor.regions.leftLeg! <= 0 && actor.regions.rightLeg! <= 0) ||
      actor.staggerSimSeconds > 0 ||
      this.options.restrained?.(scratch.id) === true
    ) {
      scratch.desiredSpeed = 0;
      scratch.direction = [0, 0, 0];
      scratch.aimDirection = undefined;
      actor.horizontalSpeed = 0;
    }
    scratch.desiredSpeed *= this.bedPace(actor);
    const acceleration =
      type.chaseMotion && actor.stumbleFactor < 1 && actor.horizontalSpeed > scratch.desiredSpeed
        ? type.chaseMotion.stumbleDecelerationMetresPerSimSecondSquared
        : type.motion.movementAccelerationMetresPerSimSecondSquared;
    actor.horizontalSpeed = approach(actor.horizontalSpeed, scratch.desiredSpeed, acceleration * dt);
    if (actor.agent) {
      this.agent.limitSearchStroll(scratch, actor, type, dt);
    }
  }

  /** A pounce carries the body along its facing by its clip's travel, whatever the agent wanted this tick. */
  private applyPounceTravel(): void {
    const scratch = this.tickScratch;
    const { actor, dt } = scratch;
    if (actor.pounceSimSeconds === undefined) {
      return;
    }
    const metres = pounceTravelMetres(
      this.figureFor(actor.type, actor.figureSeed),
      actor.pounceSimSeconds,
      actor.pounceSimSeconds + dt,
    );
    scratch.direction = unit([actor.facing[0], 0, actor.facing[2]]);
    scratch.aimDirection = undefined;
    scratch.desiredSpeed = metres / dt;
    actor.horizontalSpeed = scratch.desiredSpeed;
  }

  /** Point this actor's looks along its way at what its movement meets. */
  private setProbes(): void {
    const scratch = this.tickScratch;
    const exact = this.shapeOf(scratch.actor.body) !== undefined;
    scratch.probeSolid = exact ? scratch.isSolid : this.bodySolid;
    scratch.probeVehicles = exact ? undefined : this.options.physics.vehicles;
  }

  private stepActorBody(): void {
    const scratch = this.tickScratch;
    const { actor, direction, blockSize, dt, probeSolid, probeVehicles, player, aimDirection } = scratch;
    actor.body.vel[0] = (direction[0] * actor.horizontalSpeed) / blockSize;
    actor.body.vel[2] = (direction[2] * actor.horizontalSpeed) / blockSize;
    scratch.jumpAttempted =
      actor.type.canJumpObstacles &&
      !this.crawls(actor) &&
      actor.horizontalSpeed > 0.01 &&
      actor.body.onGround &&
      canJumpObstacle({
        body: actor.body,
        direction,
        isSolid: probeSolid,
        vehicles: probeVehicles,
        physics: this.options.physics,
        jumpSpeed: actor.type.jumpMetresPerSimSecond,
        blockSize,
      });
    if (scratch.jumpAttempted) {
      actor.body.vel[1] = actor.type.jumpMetresPerSimSecond / blockSize;
    }
    scratch.beforeStep = copy(scratch.pos);
    this.settleTurn(actor);
    // Nothing between the step and the wall probe changes solidity, so the probe reuses what the step found clear.
    const clear: ClearCells = new Map();
    if (!this.restsStill(actor)) {
      const obstacles = playerObstacles(player);
      stepBody(actor.body, dt, this.bodySolid, {
        ...this.options.physics,
        onGroundEntry: this.collectEntry(scratch.id),
        stepHeight: this.options.physics.stepHeight + CONTACT_SKIN * 2,
        obstacles,
        shapeOf: this.shapeOf,
        clear,
      });
      this.noteRest(actor);
    }
    scratch.travelled = horizontalDistance(scratch.beforeStep, actor.body.pos) * blockSize;
    scratch.wallAhead = aimDirection !== undefined && this.wallAhead(aimDirection, clear);
    scratch.dx = actor.body.pos[0] - scratch.beforeStep[0];
    scratch.dz = actor.body.pos[2] - scratch.beforeStep[2];
    scratch.forward = aimDirection ? (scratch.dx * aimDirection[0] + scratch.dz * aimDirection[2]) * blockSize : 0;
    scratch.obstacleContact =
      scratch.wallAhead &&
      !scratch.jumpAttempted &&
      actor.horizontalSpeed > 0.01 &&
      scratch.forward < actor.horizontalSpeed * dt * 0.1;
  }

  /**
   * Whether a wall stands just ahead along `aim`. A box-sized body moves its box as far ahead and tests
   * whether it meets terrain or a vehicle: a ray from its centre misses the block corner its body catches, so it
   * would grind against that corner without ever registering the contact. A fused mass's flesh reaches metres past
   * its centre, so its shape is moved as far ahead instead.
   */
  private wallAhead(aim: Vec3, clear: ClearCells): boolean {
    const { actor, probeSolid, probeVehicles } = this.tickScratch;
    const exact = this.shapeOf(actor.body);
    if (exact) {
      return this.fleshMeets(exact, aim);
    }
    const ahead = this.bodyAhead(aim);
    const passage = this.options.physics.terrainShapeOf?.(actor.body);
    return (
      (passage ? this.fleshMeets(passage, aim) : copyOverlapsTerrain(ahead, probeSolid, clear, actor.body)) ||
      vehiclesBetween({ ...actor.body, pos: this.tickScratch.beforeStep }, ahead, probeVehicles)
    );
  }

  /** The actor's box at its tick start, moved the obstacle lookahead along `aim`. */
  private readonly boundBodyAhead = this.bodyAhead.bind(this);

  private bodyAhead(aim: Vec3): Body {
    const { actor, beforeStep, blockSize } = this.tickScratch;
    const reach = OBSTACLE_LOOKAHEAD_METRES / blockSize;
    return { ...actor.body, pos: [beforeStep[0] + aim[0] * reach, beforeStep[1], beforeStep[2] + aim[2] * reach] };
  }

  /** Whether a fused mass's flesh, moved the obstacle lookahead along `heading` and lifted over a step, meets terrain. */
  private fleshMeets(shape: BodyShape, heading: Vec3): boolean {
    const { actor, blockSize } = this.tickScratch;
    const { pos } = actor.body;
    const reach = OBSTACLE_LOOKAHEAD_METRES / blockSize;
    const lift = this.options.physics.stepHeight + CONTACT_SKIN * 2;
    return shape.overlapsTerrain([pos[0] + heading[0] * reach, pos[1] + lift, pos[2] + heading[2] * reach]);
  }

  /**
   * The side a fused mass meeting a wall slides to: the one its flesh can move to. Met at a slant, that is the
   * side the wall leads it along; caught on a door frame or wall end, the side that frees it. A random side
   * there could back it out of the gap it was sliding into or pin it. When both sides are open, or neither
   * side is free, it draws, as a plain actor always does.
   */
  private readonly boundOpenSide = this.openSide.bind(this);

  private openSide(aim: Vec3): -1 | 1 | undefined {
    const shape = this.shapeOf(this.tickScratch.actor.body);
    if (!shape) {
      return undefined;
    }
    const left = !this.fleshMeets(shape, [aim[2], 0, -aim[0]]);
    const right = !this.fleshMeets(shape, [-aim[2], 0, aim[0]]);
    if (left === right) {
      return undefined;
    }
    return left ? 1 : -1;
  }

  private updateMovementAfterStep(advanceWanderClock: boolean): void {
    const scratch = this.tickScratch;
    const { actor, blockSize, dt, travelled, beforeStep, groundedAtTickStart } = scratch;
    scratch.stepHeightMetres = this.options.physics.stepHeight * blockSize;
    const stepOffsetState = updateStepOffset(
      {
        offset: actor.stepOffset ?? 0,
        previous: {
          position: beforeStep.map((coordinate) => coordinate * blockSize) as Vec3,
          grounded: groundedAtTickStart.get(actor) ?? false,
        },
      },
      {
        position: actor.body.pos.map((coordinate) => coordinate * blockSize) as Vec3,
        grounded: actor.body.onGround,
        dt,
        stepHeightMetres: scratch.stepHeightMetres,
      },
    );
    actor.stepOffset = stepOffsetState.offset;
    actor.gaitPhase += this.gaitPhaseGain(actor, travelled);
    if (advanceWanderClock) {
      actor.wanderClock += dt;
    }
    if (actor.agent) {
      this.agent.updateMovementDecisionAfterStep(scratch);
    }
  }

  private resolveActorAttack(): void {
    const scratch = this.tickScratch;
    const { actor, dt, player, type, pos } = scratch;
    if (actor.attackWindup > 0) {
      actor.attackWindup = Math.max(0, actor.attackWindup - dt);
      if (actor.attackWindup <= 0) {
        const moves = reachableActorMoves(actor, pos, player.pos, this.options);
        if (moves.length > 0) {
          const move = pickActorMove(moves, scratch.rng.next());
          const strike = resolveBodyStrike(this.options, move.strike, actor);
          this.options.hurtPlayer({
            damage: strike.damage,
            hitRegions: move.hitRegions,
            attacker: scratch.id,
            kind: strike.kind,
            guardable: true,
          });
        }
      }
    } else if (actor.agent && actor.pounceSimSeconds === undefined) {
      this.agent.startActorAttack(actor, type, pos, player);
    }
    this.resolvePounce(actor.agent?.mode === 'chase');
    this.resolveAcidSpit(actor.agent?.mode === 'chase');
  }

  /**
   * Doc: `packages/deadvox/docs/leaper.md`, "The pounce". Sight in its range band starts it, the clip's hit time
   * lands it if the player is in reach, and it runs to the clip's end.
   */
  private resolvePounce(chasing: boolean): void {
    const scratch = this.tickScratch;
    const { actor, dt, player, blockSize, type, pos } = scratch;
    const { pounce } = type;
    if (!pounce) {
      return;
    }
    if (actor.pounceSimSeconds !== undefined) {
      const clip = pounceClipOf(this.figureFor(type, actor.figureSeed));
      const hitAt = clip.hitAtSimSeconds!;
      const time = actor.pounceSimSeconds + dt;
      if (actor.pounceSimSeconds < hitAt && time >= hitAt && pounceLands(actor, pos, player.pos, this.options)) {
        const move = pickActorMove(pounce.moves, scratch.rng.next());
        const strike = resolveBodyStrike(this.options, move.strike, actor);
        this.options.hurtPlayer({
          damage: strike.damage,
          hitRegions: move.hitRegions,
          attacker: scratch.id,
          kind: strike.kind,
          guardable: false,
        });
      }
      if (time >= clip.durationSimSeconds!) {
        actor.pounceSimSeconds = undefined;
        actor.pounceWait = pounce.cooldownSimSeconds;
      } else {
        actor.pounceSimSeconds = time;
      }
      return;
    }
    const metres = horizontalDistance(player.pos, pos) * blockSize;
    if (
      chasing &&
      scratch.sees &&
      actor.body.onGround &&
      !this.hobbled(actor) &&
      actor.staggerSimSeconds <= 0 &&
      actor.pounceWait <= 0 &&
      actor.attackWindup <= 0 &&
      metres >= pounce.rangeBand.nearMetres &&
      metres <= pounce.rangeBand.farMetres
    ) {
      this.options.onSound?.(type.sounds.attack, copy(pos), actor);
      actor.pounceSimSeconds = 0;
    }
  }

  /** Doc: `packages/deadvox/docs/acid-zombie.md`, "The spit". Sight starts it, release re-checks the line, a hit cancels it. */
  private resolveAcidSpit(chasing: boolean): void {
    const scratch = this.tickScratch;
    const { actor, dt, player, blockSize, type, pos, isSolid } = scratch;
    const spit = type.acidSpit;
    if (!spit) {
      return;
    }
    if (actor.spitWindup > 0) {
      actor.spitWindup = Math.max(0, actor.spitWindup - dt);
      if (actor.spitWindup > 0) {
        return;
      }
      const chest = spitChest(player, blockSize);
      const origin = spitOrigin(actor, scratch.id, this.poseScene);
      if (!spitLineClear(origin, chest, this.options.rayCells ?? isSolid)) {
        return;
      }
      actor.spitWait = spit.cooldownSimSeconds;
      const spread = (actor.spitRng.range(-1, 1) * spit.spreadDegrees * Math.PI) / 180;
      const toPlayer = sub(chest, origin);
      const heading = headingAt(angleOf(toPlayer) + spread);
      const reach = Math.hypot(toPlayer[0], toPlayer[2]);
      const aim = unit([heading[0] * reach, toPlayer[1], heading[2] * reach]);
      const release = { source: scratch.id, origin, aim, moves: spit.moves };
      const move = pickActorMove(spit.moves, actor.spitRng.next());
      const speed = spit.globMetresPerSimSecond / blockSize;
      const { gravity } = this.options.physics;
      const flightSeconds = Math.hypot(...toPlayer) / speed;
      this.globs.push({
        type,
        state: {
          source: scratch.id,
          type: type.id,
          move: move.id,
          pos: copy(origin),
          velocity: [aim[0] * speed, aim[1] * speed + 0.5 * gravity * flightSeconds, aim[2] * speed],
          damage: modified('attack.damage', move.damage, actor),
          puddleDamagePerSimSecond: modified('attack.damage', spit.puddle.damagePerSimSecond, actor),
          regionRoll: actor.spitRng.next(),
        },
      });
      this.options.onAcidSpit?.(release);
      return;
    }
    const metres = horizontalDistance(player.pos, pos) * blockSize;
    if (
      chasing &&
      scratch.sees &&
      actor.staggerSimSeconds <= 0 &&
      actor.spitWait <= 0 &&
      actor.attackWindup <= 0 &&
      metres >= spit.rangeBand.nearMetres &&
      metres <= spit.rangeBand.farMetres
    ) {
      this.options.onSound?.(type.sounds.attack, copy(pos), actor);
      actor.spitWindup = spit.windupSimSeconds;
    }
  }

  private finishActorTick(): void {
    const scratch = this.tickScratch;
    const { actor, dt, id } = scratch;
    if (actor.agent) {
      this.agent.finishMovementDecision();
    }
    const poseInput = actorPoseInputFor(actor, id, this.poseScene);
    const stanceTarget = targetStanceWeight(poseInput);
    actor.stanceWeight = advanceStanceWeight(actor.stanceWeight ?? stanceTarget, stanceTarget, dt);
  }

  private separateActorBodies(entries: readonly (readonly [EntityId, Actor])[], dt: number, player: PlayerSense): void {
    const { blockSize } = this.tickScratch;
    const { shapeOf, bodySolid: isSolid } = this;
    const { terrainShapeOf, vehicles } = this.options.physics;
    const observers = new Map<Body, (() => void) | undefined>();
    if (this.options.onGroundEntry) {
      for (const [id, actor] of entries) {
        observers.set(
          actor.body,
          observeGroundEntries(actor.body, isSolid, { ...this.options.physics, onGroundEntry: this.collectEntry(id) }),
        );
      }
      if (player.body && !player.seated) {
        observers.set(
          player.body,
          observeGroundEntries(player.body, isSolid, { ...this.options.physics, onGroundEntry: this.collectEntry() }),
        );
      }
    }
    const afterPush = (body: Body) => observers.get(body)?.();
    separateBodies({
      afterPush,
      bodies: entries.filter(([, actor]) => !actor.incapacitated).map(([, actor]) => actor.body),
      dt,
      isSolid,
      blockSize,
      obstacles: playerObstacles(player),
      shapeOf,
      terrainShapeOf,
      vehicles,
    });
    const [playerBody] = playerObstacles(player);
    if (!playerBody) {
      return;
    }
    for (const [, actor] of entries) {
      if (!actor.incapacitated) {
        separateBodyPair({
          afterPush,
          first: playerBody,
          second: actor.body,
          dt,
          isSolid,
          blockSize,
          shapeOf,
          terrainShapeOf,
          vehicles,
        });
      }
    }
  }

  private emitFootsteps(
    entries: readonly (readonly [EntityId, Actor])[],
    groundedAtTickStart: Map<Actor, boolean>,
    player: PlayerSense,
    blockSize: number,
  ): void {
    const footfallCandidates = entries.flatMap(([id, actor]) => {
      if (
        actor.type.footstepSound === undefined ||
        !groundedAtTickStart.get(actor) ||
        !actor.body.onGround ||
        actor.horizontalSpeed <= 0.01
      ) {
        return [];
      }
      const travelledMetres = horizontalDistance(actor.renderPrevious.pos, actor.body.pos) * blockSize;
      const advance = advanceActorFootsteps(actor.footstepClock, travelledMetres, actor.type.stepLength);
      actor.footstepClock = advance.clock;
      return travelledMetres > 0 ? [{ id, actor, steps: advance.steps }] : [];
    });
    const footstepVoices = new Set(
      [...footfallCandidates]
        .sort(
          (a, b) =>
            horizontalDistance(a.actor.body.pos, player.pos) - horizontalDistance(b.actor.body.pos, player.pos) ||
            a.id - b.id,
        )
        .slice(0, ACTOR_FOOTSTEP_VOICE_CAP)
        .map(({ actor }) => actor),
    );
    for (const { id, actor, steps } of footfallCandidates) {
      if (!footstepVoices.has(actor)) {
        continue;
      }
      for (let step = 0; step < steps; step++) {
        this.options.onFootstep?.(copy(actor.body.pos), id, actor);
      }
    }
  }

  /** Advances every selected actor at a fixed caller-supplied simulation dt. */
  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: Keep body-only dispatch beside the ordered perception and movement passes.
  tick(
    dt: number,
    time = 0,
    _hands?: { right: number | null; left: number | null },
    selection: 'all' | 'active' = 'all',
  ): void {
    if (dt <= 0) {
      return;
    }
    const player = this.options.player();
    const classified = this.classifyTiers(player);
    const selected = selection === 'active' ? classified.filter(([, actor]) => actor.tier === 'active') : classified;
    if (this.frozen) {
      this.tickFrozen(dt, selected);
      return;
    }
    this.standReadyActors(classified);
    this.syncObstructionChanges();
    this.tickAcidPuddles(dt, player);
    this.tickAcidGlobs(dt, player);
    this.tickCastVolleys(dt, player);
    // Acid and shots can kill; a dead actor must not go on to perceive, chase, move, attack or push bodies aside.
    const entries = selected.filter(([id, actor]) => this.store.get(id) === actor);
    const dayState = this.options.dayPhase();
    const { blockSize, isSolid } = this.options;
    const groundedAtTickStart = new Map<Actor, boolean>();
    const scratch = this.tickScratch;
    scratch.dt = dt;
    scratch.time = time;
    scratch.player = player;
    scratch.dayState = dayState;
    scratch.blockSize = blockSize;
    scratch.isSolid = isSolid;
    scratch.isOpaque = this.options.isOpaque;
    scratch.sightCells = this.options.sightCells ?? this.options.isOpaque;
    scratch.groundedAtTickStart = groundedAtTickStart;
    this.agent.indexIdleSoundDensity();
    for (const [id, actor] of entries) {
      groundedAtTickStart.set(actor, actor.body.onGround);
      this.captureRenderPrevious(actor, time);
      if (actor.body.buried) {
        this.holdBuried(actor);
        continue;
      }
      if (actor.incapacitated) {
        this.tickIncapacitated(actor, dt);
        continue;
      }
      scratch.id = id;
      scratch.actor = actor;
      scratch.pos = actor.body.pos;
      scratch.type = actor.type;
      if (actor.agent) {
        this.agent.prepareDecisionRng();
      }
      this.updateActorTimers();
      if (!actor.agent) {
        continue;
      }
      this.agent.updatePerception();
      this.agent.updateAttention();
      this.agent.forgetIndividualStimulus(actor, time);
    }
    this.agent.processChainStimuli(time);
    for (const [id, actor] of entries) {
      if (actor.incapacitated || actor.body.buried) {
        continue;
      }
      scratch.id = id;
      scratch.actor = actor;
      scratch.pos = actor.body.pos;
      scratch.type = actor.type;
      if (!actor.agent) {
        stepBody(actor.body, dt, this.bodySolid, {
          ...this.options.physics,
          onGroundEntry: this.collectEntry(id),
          obstacles: playerObstacles(player),
          shapeOf: this.shapeOf,
        });
        this.resolveActorAttack();
        this.finishActorTick();
        continue;
      }
      this.setProbes();
      this.agent.prepareActiveMovement();
      this.agent.checkInvestigationArrival();

      this.agent.selectMovementIntent();

      this.updateMovementSpeed();
      this.agent.applyObstacleSlide();
      this.applyPounceTravel();
      this.stepActorBody();
      this.agent.updateObstacleContact(this.boundOpenSide, this.boundBodyAhead);
      this.updateMovementAfterStep(this.agent.advancesWanderClock());
      this.resolveActorAttack();
      this.finishActorTick();
    }
    this.resolveBashHarms();
    const living = entries.filter(([id, actor]) => this.store.get(id) === actor);
    this.separateActorBodies(living, dt, player);
    this.emitFootsteps(living, groundedAtTickStart, player, blockSize);
    this.resolveGroundEntries();
  }

  private tickAcidPuddles(dt: number, player: PlayerSense): void {
    for (const spill of this.options.siteSpills ?? []) {
      this.acidContact(player, spill, this.options.spillSupported?.(spill) ? dt : 0);
    }
    for (const { state: puddle, type } of this.puddles) {
      this.acidContact(
        player,
        {
          ...type.acidSpit!.puddle,
          pos: puddle.pos,
          id: `acid-puddle:${puddle.id}`,
          persistent: false,
          cause: type.cause,
          damagePerSimSecond: puddle.damagePerSimSecond,
        },
        Math.min(dt, puddle.remainingSimSeconds),
      );
      puddle.remainingSimSeconds = Math.max(0, puddle.remainingSimSeconds - dt);
      if (puddle.remainingSimSeconds === 0) {
        for (const region of ['leftLeg', 'rightLeg'] as const) {
          this.options.onPlayerLeaveExposure?.(`acid-puddle:${puddle.id}:${region}`);
        }
      }
    }
    this.puddles = this.puddles.filter(({ state }) => state.remainingSimSeconds > 0);
  }

  private acidContact(
    player: PlayerSense,
    puddle: Pick<SiteSpill, 'id' | 'pos' | 'cause' | 'damageKind' | 'radiusMetres' | 'damagePerSimSecond'> & {
      persistent: boolean;
    },
    dt: number,
  ): void {
    const radius = puddle.radiusMetres / this.options.blockSize;
    const damage = puddle.damagePerSimSecond * dt;
    const kind = puddle.damageKind;
    for (const region of ['leftLeg', 'rightLeg'] as const) {
      const id = `${puddle.id}:${region}`;
      if (damage > 0 && player.body && !player.seated && feetInAcidPuddle(player.body, puddle, radius)) {
        this.options.onPlayerExposure?.({
          id,
          rate: puddle.damagePerSimSecond / 2,
          cause: puddle.cause,
          region,
          kind,
          touch: 'ground',
        });
      } else {
        this.options.onPlayerLeaveExposure?.(id);
      }
    }
    if (damage > 0) {
      this.burnActorFeet(puddle, radius, damage, kind);
    }
  }

  private burnActorFeet(
    puddle: Pick<AcidDisk, 'pos' | 'persistent'>,
    radius: number,
    damage: number,
    kind: DamageKind,
  ): void {
    for (const [id, actor] of this.store.entries()) {
      // A boundary column can still show the pool while the actor cannot move away.
      if ((puddle.persistent && actor.tier === 'unloaded') || !feetInAcidPuddle(actor.body, puddle, radius)) {
        continue;
      }
      const legs = (Object.keys(actor.regions) as ActorHitRegion[]).filter((region) =>
        ['leftLeg', 'rightLeg'].includes(actorRegionClass(region)),
      );
      for (const region of legs) {
        if (actor.regions[region]! <= 0) {
          continue;
        }
        const burn = damageToActor(actor.type, damage / legs.length, kind, actorRegionClass(region) as BodyRegion);
        if (burn <= 0) {
          continue;
        }
        const healthAfter = this.damageRegion(actor, region, burn);
        this.resolveRegionDamage(id, actor, region, healthAfter);
      }
    }
  }

  private tickAcidGlobs(dt: number, player: PlayerSense): void {
    const poseCache = new Map<EntityId, Readonly<Record<string, readonly PosedBoneBox[]>>>();
    this.globs = this.globs.filter(({ state, type }) => {
      const impact = advanceAcidGlob<GlobContact>(
        state,
        dt,
        this.options.physics.gravity,
        (origin, direction, distance) =>
          this.acidGlobContact({ origin, direction, distance, source: state.source, player, poseCache }),
      );
      if (!impact) {
        return true;
      }
      this.resolveAcidGlobImpact(state, type, impact);
      return false;
    });
  }

  private resolveAcidGlobImpact(
    state: AcidGlobState,
    type: ActorDef,
    { contact, position }: { contact: GlobContact; position: Vec3 },
  ): void {
    const spit = type.acidSpit!;
    const move = spit.moves.find((candidate) => candidate.id === state.move)!;
    if (contact.kind === 'player') {
      this.options.onAcidPlayerHit?.({
        damage: state.damage,
        kind: move.damageKind,
        hitRegions: move.hitRegions,
        regionRoll: state.regionRoll,
        cause: type.cause,
      });
    } else if (contact.kind === 'actor') {
      this.projectileStrike(contact.hit, {
        amount: state.damage,
        kind: move.damageKind,
        position,
        direction: unit(state.velocity),
      });
    } else if (contact.normal[1] > 0) {
      this.puddles.push({
        type,
        state: {
          id: this.nextPuddleId,
          type: type.id,
          pos: copy(position),
          remainingSimSeconds: spit.puddle.lifetimeSimSeconds,
          damagePerSimSecond: state.puddleDamagePerSimSecond,
        },
      });
      this.nextPuddleId += 1;
      this.options.onAcidGroundImpact?.({
        position: copy(position),
        source: state.source,
        type: type.id,
        puddle: spit.puddle,
      });
    }
    this.options.onAcidImpact?.(copy(position), type);
  }

  /** A projectile's hit, through the region damage and carving path melee uses, without a swing's stagger. */
  private projectileStrike(
    { id, actor, region, cell }: Pick<RegionHit, 'id' | 'actor' | 'region' | 'cell'>,
    { amount, kind, position, direction }: { amount: number; kind: DamageKind; position: Vec3; direction: Vec3 },
  ): void {
    const damage = damageToActor(actor.type, amount, kind, actorRegionClass(region) as BodyRegion);
    if (damage <= 0) {
      return;
    }
    const strike = this.applyMeleeHit({
      id,
      actor,
      region,
      cell,
      origin: position,
      direction,
      distanceMetres: 0,
      weapon: projectileWeapon(damage, 0, 0, kind),
      damageType: kind,
      damageOverride: damage,
      isFist: false,
      projectile: true,
    });
    if (strike) {
      this.carve(id, actor, [strike]);
    }
  }

  /**
   * Shots already in flight move first, so a launch this step flies only the part of the step after it. A shot
   * ends where it leaves the active actors' radius: beyond it actors only step coarsely and terrain may be unloaded.
   */
  private tickCastVolleys(dt: number, player: PlayerSense): void {
    const poseCache = new Map<EntityId, Readonly<Record<string, readonly PosedBoneBox[]>>>();
    const { blockSize, activeActorRadiusMetres } = this.options;
    const flies = (projectile: CastProjectileState, flownSimSeconds: number): boolean => {
      const boundBlocks = sphereExitDistance(
        projectile.pos,
        projectile.direction,
        player.pos,
        activeActorRadiusMetres / blockSize,
      );
      const end = advanceCastProjectile(
        projectile,
        { dt: flownSimSeconds, blockSize, boundBlocks },
        (origin, direction, distance) => this.castProjectileContact(origin, direction, distance, poseCache),
      );
      if (end === undefined) {
        return true;
      }
      if (end.kind === 'hit' && end.contact.hit) {
        this.projectileStrike(end.contact.hit, {
          amount: projectile.damage,
          kind: projectile.damageKind,
          position: projectile.pos,
          direction: projectile.direction,
        });
      }
      this.options.onCastShotEnd?.({ shot: projectile, cause: castShotEndCause(end) });
      return false;
    };
    this.projectiles = this.projectiles.filter((projectile) => flies(projectile, dt));
    for (const volley of this.volleys) {
      for (const { projectile, flownSimSeconds } of advanceCastVolley(volley, dt)) {
        if (flies(projectile, flownSimSeconds)) {
          this.projectiles.push(projectile);
        }
      }
    }
    this.volleys = this.volleys.filter((volley) => !castVolleyDone(volley));
  }

  /** The player is not a target: the caster's own shot leaves from inside the caster's box. */
  private castProjectileContact(
    origin: Vec3,
    direction: Vec3,
    distance: number,
    poseCache: Map<EntityId, Readonly<Record<string, readonly PosedBoneBox[]>>>,
  ): CastContact | undefined {
    const solid = raycast(origin, direction, distance, this.options.rayCells ?? this.options.isSolid);
    const reach = solid?.distance ?? distance;
    const hit = this.firstRegionHit({
      origin,
      direction,
      isBlocked: this.options.rayCells ?? this.options.isSolid,
      poseCache,
    });
    if (hit && hit.distance <= reach) {
      return { distance: hit.distance, hit };
    }
    return solid ? { distance: solid.distance } : undefined;
  }

  private acidGlobContact({
    origin,
    direction,
    distance,
    source,
    player,
    poseCache,
  }: {
    origin: Vec3;
    direction: Vec3;
    distance: number;
    source: EntityId;
    player: PlayerSense;
    poseCache: Map<EntityId, Readonly<Record<string, readonly PosedBoneBox[]>>>;
  }): GlobContact | undefined {
    const contacts: GlobContact[] = [];
    const solid = raycast(origin, direction, distance, this.options.rayCells ?? this.options.isSolid);
    if (solid) {
      contacts.push({ kind: 'solid', distance: solid.distance, normal: solid.normal });
    }
    const actor = this.firstRegionHit({
      origin,
      direction,
      isBlocked: this.options.rayCells ?? this.options.isSolid,
      exclude: source,
      poseCache,
    });
    if (actor) {
      contacts.push({ kind: 'actor', distance: actor.distance, hit: actor });
    }
    if (player.body) {
      const { body } = player;
      const relative: Vec3 = [
        origin[0] - body.pos[0],
        origin[1] - body.pos[1] - body.height / 2,
        origin[2] - body.pos[2],
      ];
      const entry = rayBoxEntry(relative, direction, [
        body.halfWidth,
        body.height / 2,
        body.halfDepth ?? body.halfWidth,
      ]);
      if (entry !== undefined) {
        contacts.push({ kind: 'player', distance: entry });
      }
    }
    return contacts.filter((contact) => contact.distance <= distance).sort((a, b) => a.distance - b.distance)[0];
  }

  searchBody(actor: Actor): Body {
    return proneSearchBody(
      this.figureFor(actor.type, actor.figureSeed).body,
      actor.body.pos,
      this.options.blockSize,
      this.options.inventory ? claimed(this.options.inventory.registry.inventory, 'player')!.deadBodies.driftMetres : 0,
    );
  }

  deadBodySearch(record: DeadBody): Body {
    const inventory = this.options.inventory!;
    const drift = claimed(inventory.registry.inventory, 'player')!.deadBodies.driftMetres;
    if (!('actor' in record.look)) {
      throw new Error('Actor body search needs actor appearance');
    }
    return proneSearchBody(
      this.figureFor(inventory.registry.actors.get(record.look.actor)!, record.look.figureSeed).body,
      record.body.pos,
      this.options.blockSize,
      drift,
    );
  }

  tickActive(dt: number, time = 0, hands?: { right: number | null; left: number | null }): void {
    const { inventory } = this.options;
    if (inventory) {
      for (const record of inventory.deadBodies.values()) {
        // Missing terrain reads solid, which would lift a body resting between cell boundaries.
        if (!(this.options.isLoaded?.(record.body.pos[0], record.body.pos[2]) ?? true)) {
          continue;
        }
        this.prepareDeadBody(record, inventory);
        const [, before] = record.body.pos;
        record.body.vel[0] = 0;
        record.body.vel[2] = 0;
        stepBody(record.body, dt, this.bodySolid, {
          ...this.options.physics,
          obstacles: [],
          shapeOf: this.shapeOf,
        });
        if (record.body.pos[1] !== before) {
          inventory.version += 1;
        }
      }
      inventory.purgeEmptyDeadBodies();
    }
    this.tick(dt, time, hands, 'active');
  }

  private prepareDeadBody(record: DeadBody, inventory: Inventory) {
    const type = 'actor' in record.look ? inventory.registry.actors.get(record.look.actor)! : undefined;
    Object.assign(
      record.body,
      type ? actorBodyDimensions(type, this.options.blockSize) : humanBodyDimensions(this.options.blockSize),
    );
    if (type?.model === 'fused-mass' && 'actor' in record.look) {
      const figure = this.fusedMassOf(type, record.look.figureSeed);
      let shape = this.deadShapes.get(record.body);
      if (!shape) {
        shape = new FusedMassShape(figure, this.options.blockSize, this.solidBricks);
        this.deadShapes.set(record.body, shape);
      }
      shape.keep(record.carved, record.severed.length, () => missingFlesh(figure, record));
      shape.face(record.facing);
    }
  }

  private firstRegionHit({
    origin,
    direction,
    isBlocked,
    poseCache,
    exclude,
    eligible = () => true,
  }: {
    origin: Vec3;
    direction: Vec3;
    isBlocked: RayAt;
    poseCache?: Map<EntityId, Readonly<Record<string, readonly PosedBoneBox[]>>> | undefined;
    exclude?: EntityId;
    eligible?: LineRule['eligible'] | undefined;
  }): RegionHit | undefined {
    let nearest: RegionHit | undefined;
    for (const [id, actor] of this.store.entries()) {
      if (
        id !== exclude &&
        !actor.incapacitated &&
        eligible(actor) &&
        rayMayHitActor(actor, origin, direction, this.poseScene)
      ) {
        nearest = this.nearerRegionHit({ id, actor, origin, direction, isBlocked, poseCache }, nearest);
      }
    }
    return nearest;
  }

  /** The ray's first unblocked hit on one actor's regions when it is nearer than `nearest`, else `nearest`. */
  private nearerRegionHit(
    {
      id,
      actor,
      origin,
      direction,
      isBlocked,
      poseCache,
    }: {
      id: EntityId;
      actor: Actor;
      origin: Vec3;
      direction: Vec3;
      isBlocked: RayAt;
      poseCache?: Map<EntityId, Readonly<Record<string, readonly PosedBoneBox[]>>> | undefined;
    },
    nearest: RegionHit | undefined,
  ): RegionHit | undefined {
    const { blockSize } = this.options;
    const posed = posedRegionsForActor({ id, actor, scene: this.poseScene, poseCache });
    const figure = actor.type.model === 'fused-mass' ? this.fusedMassOf(actor.type, actor.figureSeed) : undefined;
    let found = nearest;
    for (const regionId of Object.keys(actor.regions)) {
      const region = regionId as ActorHitRegion;
      if (!isActiveHitRegion(actor, region)) {
        continue;
      }
      const boxes = posed[region] ?? [];
      // A fused mass is struck only on its flesh: its boxes are loose around rounded lobes (#563).
      const hit: { readonly distance: number; readonly box: PosedBoneBox; readonly cell?: number } | undefined = figure
        ? fleshHit({ figure, missing: this.missingFor(actor), boxes, origin, direction, blockSize })
        : posedRegionHit(boxes, origin, direction, blockSize);
      if (
        hit !== undefined &&
        hit.distance < (found?.distance ?? Number.POSITIVE_INFINITY) &&
        !raycast(origin, direction, hit.distance, isBlocked)
      ) {
        found = { id, actor, region, distance: hit.distance, boxes, box: hit.box, cell: hit.cell };
      }
    }
    return found;
  }

  /** Purely queries the first visible posed region along the ray, including hits beyond melee reach. */
  aimAt(origin: Vec3, direction: Vec3, weapon: HitWeapon): ActorAim | undefined {
    return this.targetAt({
      origin,
      direction: unit(direction),
      weapon,
      isBlocked: (x, y, z) =>
        (this.options.rayCells ?? this.options.isSolid)(x, y, z) || this.options.isOpaque(x, y, z),
    });
  }

  /** `direction` is of unit length. */
  private targetAt({
    origin,
    direction,
    weapon,
    isBlocked,
    poseCache,
    eligible,
  }: {
    origin: Vec3;
    direction: Vec3;
    weapon: HitWeapon;
    isBlocked: RayAt;
    poseCache?: Map<EntityId, Readonly<Record<string, readonly PosedBoneBox[]>>> | undefined;
    eligible?: LineRule['eligible'] | undefined;
  }): ActorAim | undefined {
    const found = this.firstRegionHit({ origin, direction, isBlocked, poseCache, eligible });
    if (!found) {
      return undefined;
    }
    const { id, actor, region, distance, boxes, box, cell } = found;
    const distanceMetres = distance * this.options.blockSize;
    const reachMetres = PLAYER_ARM_REACH_M + weapon.reach;
    return {
      id,
      region,
      distanceMetres,
      reachMetres,
      inReach: distanceMetres <= reachMetres,
      health: actor.regions[region]!,
      maxHealth: maxActorRegionHealth(actor.type, region) ?? actor.regions[region]!,
      boxes,
      hitBox: box,
      cell,
    };
  }

  /** What stops a view, as a ray blocker: an actor's, or that of an observer that looks past its `own` cells. */
  private sight(own?: SolidAt): RayAt {
    const cells = this.options.sightCells ?? this.options.isOpaque;
    if (!own) {
      return cells;
    }
    return (x, y, z) => {
      const stop = cells(x, y, z);
      // Asked second, since few of the cells a line crosses stop it.
      return stop && !own(x, y, z) ? stop : false;
    };
  }

  /** Ground that is not ready has no settled cells around it, so whoever stands there is neither seen nor hit. */
  private onReadyGround({ body }: Actor): boolean {
    return this.options.isLoaded?.(body.pos[0], body.pos[2]) ?? true;
  }

  /**
   * The line from `origin` to where it first meets a standing actor's torso, or its head if only that shows, by
   * `sight` and at a point `admits` allows. A line that meets no limb of the actor's own first is preferred.
   * A viewpoint that moves is asked for each point looked at, so every line tried starts where it would be fired from.
   * `fireBeam` along it, that far and past the same `own` cells, meets the same point.
   */
  sightLine(
    from: Vec3 | Viewpoint,
    id: EntityId,
    { admits = () => true, memory = new WeakMap(), own }: SightLook = {},
  ): SightLine | undefined {
    const actor = this.store.get(id);
    const isBlocked = this.sight(own);
    const viewpoint = viewpointOf(from);
    if (
      !actor ||
      actor.incapacitated ||
      !this.onReadyGround(actor) ||
      !this.mayShow(viewpoint, actor, { memory, isBlocked })
    ) {
      return undefined;
    }
    const poseCache = new Map<EntityId, Readonly<Record<string, readonly PosedBoneBox[]>>>();
    const posed = posedRegionsForActor({ id, actor, scene: this.poseScene, poseCache });
    const regions = (Object.keys(actor.regions) as ActorHitRegion[]).filter((region) =>
      isActiveHitRegion(actor, region),
    );
    let behindLimb: SightLine | undefined;
    for (const wanted of ['torso', 'head']) {
      const boxes = regions.filter((region) => actorRegionClass(region) === wanted).flatMap((region) => posed[region]!);
      for (const { voxelCentroid } of boxes) {
        const met = this.meets({ id, actor, viewpoint, toward: voxelCentroid, isBlocked, poseCache });
        if (!met) {
          continue;
        }
        const { line, region } = met;
        if (!admits(line.origin.map((value, axis) => value + line.direction[axis]! * line.distance) as Vec3)) {
          continue;
        }
        if (actorRegionClass(region) === wanted) {
          return line;
        }
        behindLimb ??= line;
      }
    }
    return behindLimb;
  }

  /** Where the ray toward a point first meets one actor, and in which region. */
  private meets({
    id,
    actor,
    viewpoint,
    toward,
    isBlocked,
    poseCache,
  }: {
    id: EntityId;
    actor: Actor;
    viewpoint: Viewpoint;
    toward: Readonly<Vec3>;
    isBlocked: RayAt;
    poseCache: Map<EntityId, Readonly<Record<string, readonly PosedBoneBox[]>>>;
  }): { line: SightLine; region: ActorHitRegion } | undefined {
    const origin = viewpoint(toward);
    if (!origin) {
      return undefined;
    }
    const direction = unit(sub(toward as Vec3, origin));
    const hit = rayMayHitActor(actor, origin, direction, this.poseScene)
      ? this.nearerRegionHit({ id, actor, origin, direction, isBlocked, poseCache }, undefined)
      : undefined;
    if (!hit) {
      return undefined;
    }
    // A viewpoint inside the body still needs a distance along the ray: the point met gives the head its direction.
    return { line: { origin, direction, distance: Math.max(hit.distance, 1e-6) }, region: hit.region };
  }

  /**
   * An upright enemy is seen when a line to its middle, at torso or at head height, is clear; a head that a step's
   * smoothing lifts for a moment may be missed. A figure drawn any other way has no such middle and is judged by its
   * posed boxes alone.
   */
  private mayShow(
    viewpoint: Viewpoint,
    actor: Actor,
    { memory, isBlocked }: { memory: SightMemory; isBlocked: RayAt },
  ): boolean {
    if (actor.type.model === 'fused-mass' || !actorStandsUpright(actor, this.figureFor(actor.type, actor.figureSeed))) {
      return true;
    }
    const [x, y, z] = actor.body.pos;
    const stops = memory.get(actor) ?? [];
    memory.set(actor, stops);
    return [0.9, 0.65].some((share, line) => {
      const middle: Vec3 = [x, y + actor.body.height * share, z];
      const origin = viewpoint(middle);
      if (!origin) {
        return false;
      }
      const stop = lineStop(origin, middle, isBlocked, stops[line]);
      // A clear line forgets the cell, or every later look would ask for it in vain before walking.
      stops[line] = stop;
      return !stop;
    });
  }

  /**
   * One beam by the sight rule, struck as a pellet is, through anyone on ground that is not ready. Returns how far it
   * went in blocks before it struck an actor, none when it struck none.
   */
  fireBeam({ direction, own, ...shot }: Beam): number | undefined {
    return this.firePellets(
      { ...shot, directions: [direction], impulse: 0 },
      { isBlocked: this.sight(own), eligible: (actor) => this.onReadyGround(actor) },
    ).stops[0];
  }

  /** Hitscan pellets use the same posed regions, solid occlusion, HP/death and dismemberment path as melee.
   * They do not consume melee stamina, advance its cooldown or emit fist/swing sounds. */
  firePellets(shot: Omit<PelletShot, 'diameterMm'>, line?: LineRule): PelletHits {
    let hits = 0;
    const stops: (number | undefined)[] = [];
    const poseCache = new Map<EntityId, Readonly<Record<string, readonly PosedBoneBox[]>>>();
    const weapon: HitWeapon = {
      ...projectileWeapon(shot.damage, shot.rangeMetres, shot.impulse, shot.damageKind),
      ...(shot.headDamageMultiplier === undefined ? {} : { headDamageMultiplier: shot.headDamageMultiplier }),
    };
    // One shot's pellets carve one hole per fused mass, struck against the flesh as it was before the shot's
    // holes, so pellets on one line can't tunnel through the body.
    const strikes = new Map<EntityId, { actor: Actor; strikes: FusedMassStrike[] }>();
    for (const direction of shot.directions) {
      const aim = this.targetAt({
        origin: shot.origin,
        direction: line ? direction : unit(direction),
        weapon,
        isBlocked: line?.isBlocked ?? this.options.rayCells ?? this.options.isSolid,
        eligible: line?.eligible,
        poseCache,
      });
      const actor = aim && aim.distanceMetres <= shot.rangeMetres ? this.store.get(aim.id) : undefined;
      if (!(aim && actor)) {
        stops.push(undefined);
        continue;
      }
      stops.push(aim.distanceMetres / this.options.blockSize);
      const strike = this.applyMeleeHit({
        id: aim.id,
        actor,
        region: aim.region,
        cell: aim.cell,
        origin: shot.origin,
        direction,
        distanceMetres: aim.distanceMetres,
        weapon,
        damageType: shot.damageKind,
        isFist: false,
        projectile: true,
      });
      if (strike) {
        const entry = strikes.get(aim.id) ?? { actor, strikes: [] };
        entry.strikes.push(strike);
        strikes.set(aim.id, entry);
      }
      hits += 1;
    }
    for (const [id, entry] of strikes) {
      this.carve(id, entry.actor, entry.strikes);
    }
    return { hits, stops };
  }

  /**
   * A detonation at the fragments' origin (`packages/deadvox/DESIGN.md`, "Hand grenade"). The blast takes its falloff damage from
   * every region of each standing body whose centre it sees, the lethal region last so limbs come off before the
   * kill; then the fragments fly as a shot does. Returns the bodies the blast reached.
   */
  detonate({ blast, fragments }: Detonation): number {
    const { origin } = fragments;
    let reached = 0;
    for (const [id, actor] of [...this.store.entries()]) {
      const centre = bodyCentre(actor.body);
      const distance = Math.hypot(centre[0] - origin[0], centre[1] - origin[1], centre[2] - origin[2]);
      const distanceMetres = distance * this.options.blockSize;
      const share = blastShare(blast, distanceMetres);
      if (actor.incapacitated || share <= 0 || !inSight(origin, centre, this.options.isSolid)) {
        continue;
      }
      reached += 1;
      const toward: Vec3 =
        distance > 0 ? [centre[0] - origin[0], centre[1] - origin[1], centre[2] - origin[2]] : [0, 1, 0];
      const weapon = projectileWeapon(
        blast.damage * share,
        blast.radiusMetres,
        blast.impulse * share,
        blast.damageKind,
      );
      for (const region of blastOrder(actor)) {
        if (this.store.get(id) !== actor) {
          break;
        }
        if (isActiveHitRegion(actor, region)) {
          this.applyMeleeHit({
            id,
            actor,
            region,
            cell: undefined,
            origin,
            direction: toward,
            distanceMetres,
            weapon,
            damageType: blast.damageKind,
            isFist: false,
            projectile: true,
          });
        }
      }
    }
    this.firePellets(fragments);
    return reached;
  }

  playPlayerMeleeSwing(origin: Vec3, weapon: MeleeWeapon): void {
    if (weapon.swingSound !== undefined) {
      this.options.onSound?.(weapon.swingSound, copy(origin), undefined, true);
    }
  }

  resolvePlayerMelee(
    origin: Vec3,
    direction: Vec3,
    weapon: MeleeWeapon,
    contact: { isFist: boolean; stopAtBlocks?: number },
  ): boolean {
    return this.resolveMeleeNow(origin, direction, weapon, contact) !== undefined;
  }

  private resolveMeleeNow(
    origin: Vec3,
    direction: Vec3,
    weapon: MeleeWeapon,
    { isFist, stopAtBlocks = Number.POSITIVE_INFINITY }: { isFist: boolean; stopAtBlocks?: number },
  ): EntityId | undefined {
    const isBlocked = this.options.meleeBlocker?.({ kind: 'player', motion: weapon.motion }) ?? this.options.isSolid;
    const aim = this.targetAt({ origin, direction: unit(direction), weapon, isBlocked });
    if (!aim?.inReach || aim.distanceMetres >= stopAtBlocks * this.options.blockSize) {
      this.options.onMeleeResult?.({ damage: 0, outcome: 'nothing' });
      return undefined;
    }
    const actor = this.store.get(aim.id);
    if (!actor) {
      return undefined;
    }
    const strike = this.applyMeleeHit({
      id: aim.id,
      actor,
      region: aim.region,
      cell: aim.cell,
      origin,
      direction,
      distanceMetres: aim.distanceMetres,
      weapon,
      damageType: weapon.type,
      isFist,
    });
    if (strike) {
      this.carve(aim.id, actor, [strike]);
    }
    return aim.id;
  }

  /** Immediate combat-query helper retained for deterministic geometry tests; play uses PlayerCombat. */
  swing(origin: Vec3, direction: Vec3, weapon: MeleeWeapon, isFist = false): EntityId | undefined {
    this.playPlayerMeleeSwing(origin, weapon);
    return this.resolveMeleeNow(origin, direction, weapon, { isFist });
  }

  /** Applies one hit's damage and effects; returns where it struck a fused mass's flesh, for the caller to carve. */
  private applyMeleeHit({
    id,
    actor,
    region,
    cell,
    origin,
    direction,
    distanceMetres,
    weapon,
    damageType,
    projectile = false,
    damageOverride,
  }: MeleeHitContext & { projectile?: boolean; damageOverride?: number }): FusedMassStrike | undefined {
    const ray = unit(direction);
    const distance = distanceMetres / this.options.blockSize;
    const hit: HitImpulse = {
      point: [origin[0] + ray[0] * distance, origin[1] + ray[1] * distance, origin[2] + ray[2] * distance],
      direction: ray,
      impulse: weapon.impulse,
    };
    const damage = damageOverride ?? meleeDamageForContact(actor, region, weapon, damageType);
    if (!projectile) {
      this.options.onMeleeContact?.(hit.impulse);
      for (const event of meleeHitSounds(weapon)) {
        this.options.onSound?.(event, copy(actor.body.pos), actor, true);
      }
    }
    const healthBefore = actor.regions[region]!;
    const severedBefore = new Set(actor.severed);
    this.options.onSound?.(actor.type.sounds.hurt, copy(actor.body.pos), actor);
    const healthAfter = this.damageRegion(actor, region, damage);
    if (healthAfter < healthBefore) {
      actor.hitFlinchTime = 0;
      this.cancelAcidSpit(actor);
    }
    if (!projectile) {
      this.stagger(actor, hit.impulse);
    }
    if (damage > 0) {
      this.options.onWound?.(id, actor, hit, damage);
    }
    const killed = healthAfter === 0 && lethalRegion(actor.type, region);
    const incapacitated = this.applyMeleeEffects({ id, actor, region, healthAfter, killed, hit });
    const newParts = actor.severed.filter((candidate) => !severedBefore.has(candidate));
    const headPart =
      actor.type.model === 'fused-mass'
        ? undefined
        : regionCut(this.figureFor(actor.type, actor.figureSeed).body, 'head');
    const part = headPart !== undefined && newParts.includes(headPart) ? headPart : newParts[0];
    const outcome = meleeOutcome(killed, incapacitated, part, headPart);
    if (!projectile) {
      this.options.onMeleeResult?.({
        id,
        region,
        damage: healthBefore - healthAfter,
        healthBefore,
        healthAfter,
        outcome,
        ...(part === undefined ? {} : { part }),
      });
    }
    return strikeOf(actor, cell, damage, hit);
  }

  /** Knocks out the flesh around one hole: the strikes' central cell, sized by their summed damage. */
  private carve(id: EntityId, actor: Actor, strikes: readonly FusedMassStrike[]): void {
    const { carving } = actor.type;
    if (!carving || strikes.length === 0) {
      return;
    }
    const figure = this.fusedMassOf(actor.type, actor.figureSeed);
    const struck = centralCell(
      figure,
      strikes.map((strike) => strike.cell),
    );
    const cells = carveAround({
      figure,
      carving,
      missing: missingFlesh(figure, actor),
      struck,
      damage: strikes.reduce((total, strike) => total + strike.damage, 0),
    });
    if (cells.length === 0) {
      return;
    }
    actor.carved = [...actor.carved, ...cells].sort((a, b) => a - b);
    this.options.onCarve?.(id, actor, cells, strikes.find((strike) => strike.cell === struck)!.hit);
  }

  /** Doc: `packages/deadvox/docs/stagger.md`. A heavy enough hit spoils the attack in progress; position is never touched. */
  private stagger(actor: Actor, impulse: number): void {
    const { stagger } = actor.type;
    if (!stagger || impulse < stagger.impulseThreshold) {
      return;
    }
    actor.staggerSimSeconds = Math.max(actor.staggerSimSeconds, stagger.durationSimSeconds);
    actor.attackWindup = 0;
    this.cancelAcidSpit(actor);
  }

  /** A hit during the wind-up spoils the spit and spends the content fraction of the cooldown. */
  private cancelAcidSpit(actor: Actor): void {
    const spit = actor.type.acidSpit;
    if (spit && actor.spitWindup > 0) {
      actor.spitWindup = 0;
      actor.spitWait = spit.cancelPenaltyFraction * spit.cooldownSimSeconds;
    }
  }

  private applyMeleeEffects({ id, actor, region, healthAfter, killed, hit }: MeleeEffectsContext): boolean {
    if (actor.type.model === 'fused-mass') {
      const member = FUSED_MASS_MEMBER_REGION.exec(region)?.[1];
      if (member && healthAfter === 0) {
        this.sever(id, actor, member, hit);
      }
    } else {
      const cut =
        healthAfter === 0 && region !== 'head' && region !== 'torso'
          ? regionCut(this.figureFor(actor.type, actor.figureSeed).body, region as HumanoidHitRegion)
          : undefined;
      if (cut !== undefined) {
        this.sever(id, actor, cut, hit);
      }
      this.rollDismember(id, actor, killed, hit);
    }
    return this.resolveRegionDamage(id, actor, region, healthAfter);
  }

  private holdBuried(actor: Actor): void {
    actor.horizontalSpeed = 0;
    actor.body.vel = [0, 0, 0];
    actor.attackWindup = 0;
    actor.spitWindup = 0;
    actor.pounceSimSeconds = undefined;
  }

  injureVitals(id: EntityId, damage: number, kind?: DamageKind): void {
    const actor = this.store.get(id);
    if (!actor || damage <= 0) {
      return;
    }
    const region = (Object.keys(actor.regions) as ActorHitRegion[]).find(
      (key) => lethalRegion(actor.type, key) && actor.regions[key]! > 0,
    );
    if (!region) {
      return;
    }
    if (kind) {
      this.projectileStrike(
        { id, actor, region, cell: undefined },
        {
          amount: damage,
          kind,
          position: actor.body.pos,
          direction: [0, -1, 0],
        },
      );
    } else {
      this.resolveRegionDamage(id, actor, region, this.damageRegion(actor, region, damage));
    }
  }

  private liveLegs(actor: Actor): ActorHitRegion[] {
    return (Object.keys(actor.regions) as ActorHitRegion[]).filter(
      (region) => ['leftLeg', 'rightLeg'].includes(actorRegionClass(region)) && actor.regions[region]! > 0,
    );
  }

  /** Takes health from an actor's legs not yet destroyed, shared between them, as a hit there would. */
  injureLegs(id: EntityId, damage: number): void {
    const actor = this.store.get(id);
    if (!actor || damage <= 0) {
      return;
    }
    const legs = this.liveLegs(actor);
    for (const region of legs) {
      if (this.store.get(id) === actor) {
        this.resolveRegionDamage(id, actor, region, this.damageRegion(actor, region, damage / legs.length));
      }
    }
  }

  cutFoot(id: EntityId, amount: number, kind: DamageKind, roll: number): void {
    const actor = this.store.get(id);
    if (!actor) {
      return;
    }
    const legs = this.liveLegs(actor);
    const region = legs[Math.floor(roll * legs.length)];
    if (!region) {
      return;
    }
    const damage = damageToActor(actor.type, amount, kind, actorRegionClass(region) as BodyRegion);
    if (damage > 0) {
      this.resolveRegionDamage(id, actor, region, this.damageRegion(actor, region, damage));
    }
  }

  private damageRegion(actor: Actor, region: ActorHitRegion, damage: number): number {
    const healthAfter = Math.max(0, actor.regions[region]! - damage);
    if (healthAfter === 0 && lethalRegion(actor.type, region)) {
      this.assertDeathAllowed(actor);
    }
    actor.regions[region] = healthAfter;
    return healthAfter;
  }

  private resolveRegionDamage(id: EntityId, actor: Actor, region: ActorHitRegion, healthAfter: number): boolean {
    const killed = healthAfter === 0 && lethalRegion(actor.type, region);
    const incapacitated =
      actor.type.model !== 'fused-mass' && region === 'torso' && healthAfter === 0 && actor.regions.head! > 0;
    if (incapacitated && !actor.incapacitated) {
      this.incapacitate(id, actor);
    }
    if (killed) {
      this.die(id, actor);
    }
    return incapacitated;
  }

  /**
   * The one way play puts an actor down; the debug ragdoll sweep sets the flag on its hordeless props itself. The
   * body stays in the store with its identity and kit, but stops and leaves its horde's decisions, which a restore
   * rebuilds by the same rule.
   */
  private incapacitate(id: EntityId, actor: Actor): void {
    actor.incapacitated = true;
    actor.horizontalSpeed = 0;
    actor.attackWait = 0;
    actor.attackWindup = 0;
    actor.body.vel[0] = 0;
    actor.body.vel[2] = 0;
    this.agentHorde.leave(id, actor);
    this.options.onIncapacitated?.(id, actor);
  }

  /**
   * Ends a downed actor as a kill does: its head is destroyed, it leaves the store and onDeath fires, so its
   * body sinks as a corpse. Dismembering first cuts off whichever arms are still on, and the head. Returns why
   * not for an actor that isn't lying downed.
   */
  finishDowned(id: EntityId, dismember: boolean): string | undefined {
    const actor = this.store.get(id);
    if (!actor?.incapacitated) {
      return "It isn't lying there any more";
    }
    this.assertDeathAllowed(actor);
    if (dismember) {
      const hit: HitImpulse = { point: copy(actor.body.pos), direction: [0, -1, 0], impulse: 0 };
      const { body } = this.figureFor(actor.type, actor.figureSeed);
      for (const region of ['leftArm', 'rightArm', 'head'] as const) {
        const part = regionCut(body, region);
        if (part !== undefined && !actor.severed.includes(part)) {
          this.sever(id, actor, part, hit);
        }
      }
    }
    actor.regions.head = 0;
    this.die(id, actor);
    return undefined;
  }

  /** The one way an actor leaves the store, so the inventory retires its items and its horde loses the member. */
  private die(id: EntityId, actor: Actor): void {
    this.options.inventory?.retireActor(id, actor);
    this.store.remove(id);
    this.agentHorde.leave(id, actor);
    this.options.onDeath?.(id, actor);
  }

  private assertDeathAllowed(actor: Actor): void {
    if (hasEquipment(actor) && !this.options.inventory) {
      throw new Error('Equipped actor death requires an inventory owner');
    }
  }

  /** Records `part` as severed (cumulative, saved) and tells the renderer; a part already cut is a no-op. */
  private sever(id: EntityId, actor: Actor, part: string, hit: HitImpulse): void {
    if (actor.severed.includes(part)) {
      return;
    }
    actor.severed.push(part);
    this.options.onSever?.(id, actor, part, { ...hit, impulse: hit.impulse * actor.type.severedImpulseScale });
  }

  /** Independent rolls for this hit: type.dismember.chance for a random not-yet-severed arm part (skipping
   * one already implied by a containing part — see availableArmParts), and, only on a killing blow,
   * type.dismember.headOnKillChance for the head too. Uses actor.dismemberRng, not behaviorRng — see
   * Actor.dismemberRng's own doc comment. */
  private rollDismember(id: EntityId, actor: Actor, killed: boolean, hit: HitImpulse): void {
    const { dismember } = actor.type;
    const { body } = this.figureFor(actor.type, actor.figureSeed);
    if (actor.dismemberRng.chance(dismember.chance)) {
      const available = availableArmParts(actor, body);
      if (available.length > 0) {
        const part = available[actor.dismemberRng.int(0, available.length - 1)]!;
        this.sever(id, actor, part, hit);
      }
    }
    const head = regionCut(body, 'head');
    if (
      killed &&
      head !== undefined &&
      !actor.severed.includes(head) &&
      actor.dismemberRng.chance(dismember.headOnKillChance)
    ) {
      this.sever(id, actor, head, hit);
    }
  }
}
