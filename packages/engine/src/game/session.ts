// The simulation half of a play session, without the DOM: the clock and scheduler, the
// player's body, inventory, needs, rest, the actors and their spawns. `startPlay`
// (the game) and the snapshot tests build the same object from here, so what a save
// captures is what the game runs. Sounds, notices and debug tools reach in through
// callbacks; nothing here draws or listens.

import type { StartDef } from '../content.ts';
import { actionText, fillText } from '../core/actionText.ts';
import { type ActorFigureFiles, actorFigure } from '../core/actorFigureFiles.ts';
import type { LightPlace, LightPlaceQuery, PlayerMovement, WorldNoise } from '../core/actorSense.ts';
import { ActorSpawner } from '../core/actorSpawns.ts';
import { type Actor, PLAYER_ARM_REACH_M } from '../core/actorState.ts';
import {
  type AcidGroundImpact,
  ActorSystem,
  BACKGROUND_ACTOR_RATE,
  BACKGROUND_ACTOR_SLICE_COUNT,
  BACKGROUND_ACTOR_SLICE_RATE,
  type HitImpulse,
  type MeleeResult,
  type MeleeWeapon,
  type ObstacleBlow,
} from '../core/actorSystem.ts';
import { loweredStanceTuning } from '../core/agentPerception.ts';
import {
  AimController,
  type AimWobbleNoiseTuning,
  aimDirection,
  breathSteadying,
  NEUTRAL_AIM,
  playerAimTuning,
} from '../core/aim.ts';
import { apertureShapes } from '../core/apertureCollision.ts';
import { BearTraps } from '../core/bearTrap.ts';
import { worldCellRepair } from '../core/blockDamage.ts';
import {
  type BashOutcome,
  BlockEntities,
  type BlockEntity,
  bodyInTheWay,
  boxIntersectsBody,
  searchTime,
} from '../core/blockEntities.ts';
import { blockRayQuery } from '../core/blockRay.ts';
import type { Blow } from '../core/blow.ts';
import { type BodyPointRole, clearBodyPoint } from '../core/bodyPointClearance.ts';
import { bodySkeleton } from '../core/bones.ts';
import { bookReadingHooks } from '../core/bookReading.ts';
import { assertCableReferences } from '../core/cableState.ts';
import type { CanonicalTerrain } from '../core/canonicalTerrain.ts';
import { claimed, claimedId } from '../core/capabilities.ts';
import type { CastShotEnd } from '../core/castVolleys.ts';
import { cellCutPlan, strikesToCut } from '../core/cellCutting.ts';
import { Character, dominantSide, offSide } from '../core/character.ts';
import { practiseClimb } from '../core/climbPractice.ts';
import { type ClockSettings, continueClock, hourOfDay } from '../core/clock.ts';
import { collapseBlockingCells, reachableCollapseExit, refreshBurial } from '../core/collapse.ts';
import {
  type LightBlocking,
  lineSolid,
  terrainSolid,
  withLightVehicles,
  withWindowBoxes,
  worldMeleeBlocker,
  worldSoundBlocking,
} from '../core/collision.ts';
import { createColumnSupply } from '../core/columnSupply.ts';
import { consumableCovers, consumableRefusal, spendConsumable } from '../core/consumableSlot.ts';
import { type RecipeDef, type Registry, requireDayCycle } from '../core/content.ts';
import type { ConvexPiece } from '../core/convexQuery.ts';
import { boxCentre, CHUNK, toChunk, type Vec3 } from '../core/coords.ts';
import { type ActionRefusal, coreMessage } from '../core/coreText.ts';
import { CraftCommands } from '../core/craftCommands.ts';
import { type CraftPreference, planCraft } from '../core/crafting.ts';
import { craftActionHooks } from '../core/craftWork.ts';
import { dayPhaseAt } from '../core/dayPhase.ts';
import { worldDigging } from '../core/diggingWorld.ts';
import { type EntityId, MapEntityStore } from '../core/entities.ts';
import { advanceEventRules } from '../core/eventRules.ts';
import {
  blastMaterialTargets,
  blastShare,
  bodyCentre,
  type ExplosiveSpec,
  Fuses,
  fragmentDirections,
  fragmentHitsOnBody,
  inSight,
} from '../core/explosive.ts';
import { type FacePosition, solidPiecesInCell } from '../core/faceAnchor.ts';
import { worldFelling } from '../core/fellingWorld.ts';
import { fenceRun } from '../core/fenceRun.ts';
import { isLongGun } from '../core/firearmFitting.ts';
import {
  type FirearmsCombatTuning,
  type FirearmsSkillShotKind,
  type FirearmsSkillZeroHandling,
  firearmsSkillEffects,
  longGunTuning,
  sameFirearmsSkillZeroHandling,
} from '../core/firearmsSkill.ts';
import { foliageRustle, initialRustleClock } from '../core/foliageRustle.ts';
import { FOOD_EXPOSURE_DENOMINATOR, foodMillisecondsAt } from '../core/food.ts';
import { advanceFootsteps, footstepEventAt, initialFootstepClock, isHardLanding } from '../core/footsteps.ts';
import {
  advanceFloorLockedPlacement,
  type FurnitureMover,
  type FurnitureSlideWay,
  floorLockedPlacement,
  furnitureMoveStamina,
  liftFurniture,
  placeFurniture,
  placement,
  releaseEndpoints,
  releaseFaceSupports,
  releaseFurniture,
  removalRefusal,
  removeFurniture,
  ruinFurniture,
  shoveFurniture,
  slideDestination,
  slideFurniture,
  spreadActorDrop,
  tipCarried,
  turnCarried,
} from '../core/furnitureMove.ts';
import { type FurniturePart, pickFurniture, pickFurnitureHit } from '../core/furniturePick.ts';
import type { GlassPulse } from '../core/glassHearing.ts';
import { type GroundLie, groundLie, LEVEL_LIE } from '../core/groundLie.ts';
import { HandlingQueue, type Job, type MoveStart, type TickResult } from '../core/handling.ts';
import { settleFires } from '../core/heat.ts';
import { housingPartHosts } from '../core/housingPartJob.ts';
import { type IlluminationScene, illuminationAt, readingLightRefusal } from '../core/illumination.ts';
import type { InteractionTarget } from '../core/interactionPick.ts';
import type { VehicleTransfer } from '../core/inventory.ts';
import { dropSpots, type HandHold, type HandSide, Inventory, keptByVersion, type Location } from '../core/inventory.ts';
import { defOf, type Item, type PartJobSite, takesBothHands } from '../core/items.ts';
import { settleCell } from '../core/itemThrow.ts';
import { climb, LadderHold } from '../core/ladders.ts';
import { LampReachCache } from '../core/lampReach.ts';
import { advanceLean, createLeanGuard, leanFrame } from '../core/lean.ts';
import { playerLeanBoxes } from '../core/leanCollision.ts';
import type { LedgeFound } from '../core/ledge.ts';
import {
  fixedLightSenseSourceFor,
  inventoryLightSources,
  type LightSenseSource,
  lightSkyPoint,
  SunExposureCache,
} from '../core/lights.ts';
import { type LiquidSurfaceView, liquidSurfaceLoss, pickLiquidSurface } from '../core/liquidSurfacePick.ts';
import { corpseLootPoint, rollLoot } from '../core/loot.ts';
import { type BlockJolt, blockJolt, meleeBlock } from '../core/meleeCombat.ts';
import { type Modifier, modified, type SkilledActor } from '../core/modifiers.ts';
import { addNoise, liveNoises } from '../core/noise.ts';
import { freshDropTarget } from '../core/options.ts';
import { partHostsBySite } from '../core/partService.ts';
import {
  type Body,
  bodyOverlapsPieces,
  bodyOverlapsTerrain,
  bodyOverlapsVehicles,
  CONTACT_SKIN,
  observeGroundEntries,
  type PhysicsParams,
  stepBody,
  terrainHits,
} from '../core/physics.ts';
import { playerAdsPose } from '../core/playerAdsPose.ts';
import { PlayerCombat } from '../core/playerCombat.ts';
import {
  figureStancePose,
  playerEyePosition,
  playerHeading,
  playerHeldSeatFrame,
  playerLookPose,
  settledEyeMetres,
} from '../core/playerLookPose.ts';
import type { PlayerStance, StanceToggle } from '../core/playerStance.ts';
import type { StanceTransitionState } from '../core/playerState.ts';
import { playerTuning } from '../core/playerTuning.ts';
import { assertProcessesPending, bindProcesses } from '../core/processors.ts';
import { pryPlan } from '../core/prying.ts';
import { RampGround, slopeRays } from '../core/rampGround.ts';
import { Rng } from '../core/random.ts';
import {
  type BoxesIn,
  faceCell,
  nearerRays,
  type Obstacles,
  type RayAt,
  raycast,
  type SolidAt,
} from '../core/raycast.ts';
import {
  bindReach,
  pileDistance as distanceToPile,
  furnitureDistance,
  reachOrigin,
  reachTuning,
  stanceChests,
  vehicleDistance,
} from '../core/reach.ts';
import type { ReadRequest } from '../core/readable.ts';
import { standingRubble, worldRubbleClearing } from '../core/rubble.ts';
import {
  assertLivePartReferences,
  restorePlayerAudioState,
  type SaveSnapshot,
  snapshotSession,
} from '../core/saveState.ts';
import type { Scale } from '../core/scale.ts';
import { nearDiscoveryBox, type ScenarioDiscovery } from '../core/scenarioDiscovery.ts';
import { ScenarioRun } from '../core/scenarioRun.ts';
import type { ActorBody } from '../core/schema/actors.ts';
import type { BlowSounds } from '../core/schema/blowSounds.ts';
import type { EventRuleDef, PlayerDef } from '../core/schema.ts';
import type { SeatAim } from '../core/seatAim.ts';
import { severedItem } from '../core/severedItem.ts';
import { sharpGroundContact, soleLeg } from '../core/sharpGround.ts';
import { type ShotTrace, traceShot } from '../core/shotTrace.ts';
import { chunkLegs } from '../core/siegeLegs.ts';
import { type HitEffects, type SimEvent, Simulation, type Timed } from '../core/sim.ts';
import type { SimulationWorld } from '../core/simulationTerrain.ts';
import type { ColumnSource } from '../core/site.ts';
import { siteGenerationOf } from '../core/sitePalette.ts';
import {
  type CableOperation,
  type PlacedPowerDevice,
  type PowerControl,
  type PowerRegion,
  SitePower,
} from '../core/sitePower.ts';
import { onOriginalFloor, type SiteSpill } from '../core/siteSpill.ts';
import {
  firearmShotPracticeSkill,
  firearmSteadinessSkill,
  firearmsCombatTuning as readFirearmsCombatTuning,
  meleeCombatTuning as readMeleeCombatTuning,
  skillActivityPractice,
  skillActivityPracticeRate,
} from '../core/skillTraining.ts';
import { type SkyFieldOwner, SkyFields } from '../core/skyField.ts';
import { freezeSnapshot } from '../core/snapshotData.ts';
import { type SolidBricks, worldBricks } from '../core/solidBricks.ts';
import type { SoundId } from '../core/soundEvents.ts';
import { type SoundEmission, type SoundEmissionMeta, SoundPicker } from '../core/soundPicker.ts';
import { applyPersonalStartState, applyStartState } from '../core/startState.ts';
import { type Placement, placedPieces } from '../core/templates.ts';
import { NOT_LOADED } from '../core/terrainRead.ts';
import {
  type CrowdBlow,
  cascadeSupport,
  releaseRestingOn,
  type StrikeOrigin,
  strikeTerrain,
  type TerrainStrikeResult,
} from '../core/terrainStrike.ts';
import { gameSecondsOver, PHYSICS_RATE, simSeconds, simTimestamp } from '../core/time.ts';
import { Turrets } from '../core/turret.ts';
import { assertSavedVehicleState } from '../core/vehicleInstances.ts';
import { KeptGeometry } from '../core/vehicleKept.ts';
import { groundOf } from '../core/vehicleLie.ts';
import type { VehicleMotionPort } from '../core/vehicleMotionPort.ts';
import { VehicleObstacles } from '../core/vehicleObstacles.ts';
import { VehicleOccupancy } from '../core/vehicleOccupancy.ts';
import { vehicleOpeningPlan } from '../core/vehicleOpening.ts';
import { type SettleJob, vehiclePartHosts } from '../core/vehiclePartJob.ts';
import { VehicleParts } from '../core/vehicleParts.ts';
import { applyPose } from '../core/vehiclePose.ts';
import { buildFramePose, seatedKitHulls } from '../core/vehicleProjection.ts';
import { completeVehiclePart } from '../core/vehicleRemoval.ts';
import { planSettling } from '../core/vehicleSettling.ts';
import { vehicleInCells, vehicleRays, vehicleSolids } from '../core/vehicleSolids.ts';
import { deepWater, type LiquidAt, waterAtFeet, waterMotion } from '../core/water.ts';
import { playerWearHooks, wearMeleeWeaponOnHit } from '../core/wear.ts';
import { blowLandsOnPane, strikeWindowPane } from '../core/windowImpact.ts';
import { createWorldPlacement } from '../core/worldPlacement.ts';
import { wornSoleLiftMetres } from '../core/wornFigure.ts';
import { actorVoiceLaw, type VoicePitchOverrides } from './actorAudio.ts';
import { applyActorPlayerHit } from './actorPlayerHit.ts';
import { firearmShotSound } from './audioPresentation.ts';
import { interruptDisarm, registerTrapActions } from './bearTrapActions.ts';
import { createCableJobs } from './cableJobs.ts';
import { createCableSpans } from './cableSpans.ts';
import { CastCharge, type CastStart } from './castCharge.ts';
import {
  type CastAttempt,
  type CastCommitPorts,
  type CastRefusal,
  type CastResult,
  castingAbility,
  castPrecheck,
  commitCast,
  PLAYER_CASTER_ID,
} from './castCommit.ts';
import type { DebugNoclipStep } from './debugNoclipStep.ts';
import { registerDoorAction } from './doorAction.ts';
import {
  type DownedBodyWay,
  downedBodyPlan,
  queueDownedBody,
  queueDownedSearch,
  registerDownedBodyAction,
} from './downedBody.ts';
import type { DriveKeys } from './driverControls.ts';
import { createFacePlacement, createPlacedPin } from './facePlacement.ts';
import { FirearmAttachmentHandling, isAttachmentWorkAction } from './firearmAttachmentHandling.ts';
import {
  FirearmMechanics,
  type FirearmOutcome,
  type FirearmPoseInput,
  type FirearmShotEffect,
  type FirearmShotInput,
  type FirearmTrajectory,
  heldFirearms,
  isFirearmTrainingAction,
  isPressCheck,
} from './firearmHandling.ts';
import { obstructionAlong } from './interactionRay.ts';
import { type JumpGesture, type LedgeHint, LedgeInput, type LedgeStanding, type LedgeTick } from './ledgeInput.ts';
import { MagazineHandling } from './magazineHandling.ts';
import type { TerrainEditSource } from './meshSources.ts';
import { OutwardSearch } from './outwardSearch.ts';
import {
  createPlayerBody,
  loadPace,
  type MoveIntent,
  movementPace,
  physicsFor,
  playerSenseTuning,
  restorePlayer,
  snapshotPlayer,
  steer,
} from './player.ts';
import { type DoorOutcome, type LeaveOutcome, PlayerSeat, type SeatDoorway, type SitOutcome } from './playerSeat.ts';
import { createPourJobs } from './pourJobs.ts';
import { selectPrimaryAction } from './primaryAction.ts';
import { Quickbar } from './quickbar.ts';
import { RestController } from './rest.ts';
import { type SeatAdmission, type SeatRefusal, seatRefusalText } from './seatAdmission.ts';
import { Sharpening } from './sharpening.ts';
import { ACTIVE_ACTOR_RATE } from './simulationRates.ts';
import { StanceController } from './stance.ts';
import { Survival } from './survival.ts';
import { ThrowCharge } from './throwCharge.ts';
import { UNPACK_ACTION, Unpacking } from './unpacking.ts';
import { type DriveView, VehicleMotion } from './vehicleMotion.ts';
import {
  partOperating,
  registerVehiclePartAction,
  VEHICLE_PART_ACTION,
  type VehiclePartWorld,
  vehiclePartJob,
} from './vehiclePartAction.ts';
import { vehicleStanding } from './vehicleStanding.ts';
import { registerWindowAction } from './windowAction.ts';

/** Absorbs the rounding of step times when an advance is cut at them. */
const FRAME_SLACK_SIM_SECONDS = 1e-9;
export const HANDLING_RATE = 20;
const sessionFirearmsTuning = (
  mechanics: FirearmMechanics,
  tuning: FirearmsCombatTuning,
  firearmUid: number | undefined,
): FirearmsCombatTuning =>
  firearmUid === undefined ? tuning : { ...tuning, skillZeroHandling: mechanics.skillZeroHandlingFor(firearmUid) };
const sessionFirearmsSkillZeroHandling = (
  mechanics: FirearmMechanics,
  firearmUid: number | undefined,
  shared: FirearmsSkillZeroHandling,
): FirearmsSkillZeroHandling => (firearmUid === undefined ? shared : mechanics.skillZeroHandlingSettingFor(firearmUid));
const sessionFirearmsShotKind = (
  mechanics: FirearmMechanics,
  firearmUid: number | undefined,
  timeSimSeconds: number,
): FirearmsSkillShotKind =>
  firearmUid === undefined ? 'singleShot' : mechanics.handlingShotKind(firearmUid, timeSimSeconds);
const sessionFirearmTargetName = (registry: Registry, firearmType: string | undefined): string | undefined =>
  firearmType === undefined ? undefined : registry.items.get(firearmType)?.name;
const isInventoryPracticeAction = (job: Job): boolean =>
  job.kind === 'action' && (job.jobType === UNPACK_ACTION || job.jobType === 'furniture.search');
/** The firearms tuning for what is in hand: a long gun answers to its own steadiness feeds. */
const heldFirearmTuning = (registry: Registry, tuning: FirearmsCombatTuning, firearm: Item | undefined) =>
  firearm && isLongGun(defOf(registry, firearm.type)) ? longGunTuning(tuning) : tuning;

const initialAimVariance = (
  registry: Registry,
  character: Character,
  tuning: FirearmsCombatTuning,
  firearm: Item | undefined,
): number =>
  firearmsSkillEffects(character, {
    ...heldFirearmTuning(registry, tuning, firearm),
    skillZeroHandling: firearm
      ? (defOf(registry, firearm.type).firearm?.skillZeroHandling ?? tuning.skillZeroHandling)
      : tuning.skillZeroHandling,
  }).variance;

const validateSnipingAdsFirearm = (registry: Registry, firearm: Item | undefined, uid: number | undefined): void => {
  if (
    uid !== undefined &&
    (!firearm ||
      firearm.uid !== uid ||
      firearmSteadinessSkill(registry, defOf(registry, firearm.type)) ===
        claimed(registry.skills, 'firearmsCombat')?.id)
  ) {
    throw new Error('Invalid saved Sniping acquisition firearm');
  }
};

const advanceSnipingPractice = ({
  registry,
  character,
  firearms,
  firearm,
  ready,
  aiming,
  previousUid,
  dt,
}: {
  registry: Registry;
  character: Character;
  firearms: FirearmMechanics;
  firearm: Item | undefined;
  ready: boolean;
  aiming: boolean;
  previousUid: number | undefined;
  dt: number;
}): number | undefined => {
  const skillId = firearmSteadinessSkill(registry, firearm ? defOf(registry, firearm.type) : undefined);
  if (
    skillId === undefined ||
    !(ready && aiming && firearm && firearms.isReady(firearm.uid)) ||
    skillId === claimed(registry.skills, 'firearmsCombat')?.id
  ) {
    return undefined;
  }
  if (firearm.uid !== previousUid) {
    const training = skillActivityPractice(registry, skillId, 'acquisition');
    character.awardPractice(skillId, training.practice, training.tier);
  }
  const training = skillActivityPracticeRate(registry, skillId, 'ads');
  character.awardPractice(skillId, dt * training.practicePerSecond, training.tier);
  return firearm.uid;
};

const createSessionAim = ({
  registry,
  tuning,
  seed,
  restored,
  variance,
  wobbleFlatOverride,
  wobbleNoiseScaleOverride,
}: {
  registry: Registry;
  tuning: FirearmsCombatTuning;
  seed: number;
  restored: SaveSnapshot | undefined;
  variance: number;
  wobbleFlatOverride: number | undefined;
  wobbleNoiseScaleOverride: number | undefined;
}): AimController => {
  const footstepClock = restored?.character.playerAudio.footstepClock ?? initialFootstepClock();
  const wobbleSeed = Rng.stream(restored?.character.simulation.seed ?? seed, 'player-aim-wobble').int(0, 0xff_ff_ff_ff);
  return new AimController({
    tuning: playerAimTuning(registry),
    wobbleLimitRadians: tuning.wobbleLimitRadians,
    wobbleShape: {
      verticalToHorizontalRatio: wobbleFlatOverride ?? tuning.wobbleVerticalToHorizontalRatio,
      archPower: tuning.wobbleLuneArchPower,
      phaseOffsetRadians: tuning.wobbleLunePhaseOffsetRadians,
    },
    wobbleSeed,
    wobbleNoise: {
      reversionRatePerSimSecond: tuning.wobbleNoiseReversionRatePerSimSecond,
      sigmaRadiansPerSqrtSecond: tuning.wobbleNoiseSigmaRadiansPerSqrtSecond,
      smoothingSimSeconds: tuning.wobbleNoiseSmoothingSimSeconds,
    } satisfies AimWobbleNoiseTuning,
    wobbleNoiseStrengthScale: wobbleNoiseScaleOverride ?? 1,
    breathHold: tuning.breathHold,
    ...(restored
      ? {
          state: restored.character.aim,
          wobbleNoiseState: restored.character.aim.wobbleNoise,
          breathHoldState: restored.character.aim.breath,
        }
      : {}),
    variance,
    stridePhase: footstepClock.stridePhase,
  });
};

const advanceSessionAim = ({
  aim,
  firearms,
  tuning,
  skills,
  firearmUid,
  timeSimSeconds,
  dt,
  velocity,
  blockSize,
  yaw,
  pitch,
  aimSway,
  stanceDriftScale,
  firing,
  stridePhase,
  breath,
}: {
  aim: AimController;
  firearms: FirearmMechanics;
  tuning: FirearmsCombatTuning;
  skills: SkilledActor;
  firearmUid: number | undefined;
  timeSimSeconds: number;
  dt: number;
  velocity: Vec3;
  blockSize: number;
  yaw: number;
  pitch: number;
  aimSway: number;
  stanceDriftScale: number;
  firing: boolean;
  stridePhase: number;
  breath: {
    readonly wanted: boolean;
    readonly stamina: number;
    readonly windedBelow: number;
    readonly painRatio: number;
  };
}): void => {
  const shotKind = sessionFirearmsShotKind(firearms, firearmUid, timeSimSeconds);
  const skill = firearmsSkillEffects(skills, sessionFirearmsTuning(firearms, tuning, firearmUid), shotKind);
  aim.advance({
    breath: {
      wanted: breath.wanted,
      stamina: breath.stamina,
      windedBelow: breath.windedBelow,
      steadying: breathSteadying(skill.breathSteadying, breath.painRatio, tuning.breathHold),
    },
    dt,
    velocity,
    blockSize,
    yaw,
    pitch,
    variance: skill.variance * aimSway,
    stanceDriftScale,
    firing,
    recoilRecoveryRate: skill.recoilRecoveryRate,
    stridePhase,
  });
};
const setSessionFirearmsSkillZeroHandling = (
  mechanics: FirearmMechanics,
  firearmUid: number | undefined,
  value: FirearmsSkillZeroHandling,
): void => {
  if (firearmUid !== undefined) {
    mechanics.setSkillZeroHandlingFor(firearmUid, value);
  }
};
export const IDLE: MoveIntent = { forward: 0, right: 0, jump: false, sprint: false, walk: false, useDominant: false };

/** A look direction as yaw and pitch. */
export interface PlayerLook {
  readonly yaw: number;
  readonly pitch: number;
}

/** How a live cast release reaches the player tick, where a replayed commit also lands. */
export interface CastReleasePort {
  readonly enqueue: (commit: () => void) => void;
  /** Called at release, before the commit runs, so a replay commits on the same tick. */
  readonly record: (attempt: CastAttempt) => void;
  readonly onResult: (result: CastResult, attempt: CastAttempt) => void;
}

/** A cast press: the charge's own start, or why the caster cannot cast this now. */
export type CastBegin = CastStart | { readonly kind: 'unable'; readonly refusal: CastRefusal };

/** What the player is doing with the keyboard and mouse, read each tick. */
export interface PlayerInputSample {
  readonly freeLooking?: boolean;
  readonly active: boolean;
  readonly inputLocked: boolean;
  readonly intent: MoveIntent;
  readonly yaw: number;
  readonly pitch: number;
  readonly walking: boolean;
  readonly descending: boolean;
  readonly worldReady: boolean;
  /** The driving keys held, which a player at a wheel drives by; none held when absent. */
  readonly drive?: DriveKeys;
}

export interface SessionControls {
  freeLooking?: () => boolean;
  /** True when input reaches the world: the pointer is locked and no menu has it. */
  active: () => boolean;
  intent: () => MoveIntent;
  /** Recording and replay meet at the fixed player-tick boundary, never at a DOM timestamp. */
  sampleAtPlayerTick?: (tick: number, live: PlayerInputSample, time: number, compression: number) => PlayerInputSample;
  /** The driving keys held, which a player at a wheel drives by. */
  drive?: () => DriveKeys | undefined;
  /** Clears edge-triggered intents after the player tick samples them. */
  consumeDominantUse?: () => void;
  consumeOffUse?: () => void;
  consumeStanceToggle?: () => StanceToggle | undefined;
  consumeJumpEdges?: () => void;
  /** Runs dominant use on the player-tick boundary, with that tick's aim/state. */
  useDominant?: () => void;
  /** Held-trigger sampling, including release/inactive ticks, for debug firearm cadence. */
  heldDominantUse?: (time: number, pressed: boolean, held: boolean) => void;
  /** A climb has taken its grip: end every gesture still held, so letting go of it part way does nothing. */
  gripTaken?: () => void;
  /** Right mouse requests firearm readiness; input gates this while a menu or lock owns the pointer. */
  readyHeld?: () => boolean;
  /** Whether this firearm may fire now: raised, and input reaches the world. Absent, a raised gun is ready. */
  firearmReady?: (uid: number) => boolean;
  /** True only while the player is in the melee en-garde stance. */
  blocking?: () => boolean;
  /** Sights are toggled on; the session still requires a ready firearm. */
  aimingDownSights?: () => boolean;
  /** True only while an automatic firearm is selected and its trigger is held. */
  automaticFireHeld?: () => boolean;
  /** Applies a requested camera-pitch shift and returns the amount accepted by its pitch limits. */
  adjustPitch?: (delta: number) => number;
  /** Runs off-hand use on the player-tick boundary, with that tick's aim/state. */
  useOff?: () => void;
  /** Radians; 0 looks down -z. */
  yaw: () => number;
  pitch: () => number;
  /** Walk instead of jog (the Z toggle). */
  walking: () => boolean;
  /** R held: descend while in noclip. */
  descending: () => boolean;
}

const heldDrive = (controls: SessionControls): { drive?: DriveKeys } => {
  const drive = controls.drive?.();
  return drive ? { drive } : {};
};

/** Sound output. Positions are in blocks; the game converts to metres for playback. */
export interface SessionAudio {
  /** One-way playback of an admitted choice; unavailable output cannot undo hearing or picker state. */
  play: (sound: Readonly<SoundEmission>) => void;
  /** Presentation cue selectors; selected cues use the session picker without adding a noise actors hear. */
  onMoveStart?: (move: MoveStart, ownerLocation: Location | undefined, chest: Vec3, time: number) => void;
  onMoveComplete?: (move: MoveStart, time: number) => void;
}

/** The part of the debug tools that changes what the simulation does. */
interface SessionDebug {
  readonly noclip: boolean;
  stepNoclip: (step: DebugNoclipStep) => void;
}

/** A committed round with its segments traced against the world its hits resolve in (`packages/deadvox/DESIGN.md`, "Shot impacts"). */
export interface ResolvedFirearmTrajectory extends FirearmTrajectory {
  readonly traces: readonly ShotTrace[];
}

/** The two actor ticks the session schedules: the near actors every step, and a slice of the far ones. */
export type ActorTickPhase = 'active' | 'background';

export interface SessionOptions {
  /** The physics that moves a driven vehicle; without it no vehicle starts. */
  vehicleMotion?: {
    readonly port: VehicleMotionPort;
    /** Whether the chunk column is there to be read, which a vehicle's step waits for. */
    readonly columnPublished: (cx: number, cz: number) => boolean;
  };
  startState?: {
    def: StartDef;
    compoundChild?: (ask: string, child: string) => Placement | undefined;
    debugStartKit?: boolean;
    loseSupport?: (cell: Vec3) => void;
  };
  powerDevices?: readonly PlacedPowerDevice[];
  powerRegions?: readonly PowerRegion[];
  siteSpills?: readonly SiteSpill[];
  registry: Registry;
  /** The registry's figure rows decoded, every one resolved before the first tick. */
  actorFigureFiles: ActorFigureFiles;
  scenario?:
    | Readonly<{ id: string; body: string; compression: string; eventRules?: readonly EventRuleDef[] }>
    | undefined;
  objective?: Readonly<Vec3> | undefined;
  discovery?: Readonly<ScenarioDiscovery> | undefined;
  /** Resolves a released event horde's mix at the point it appears. */
  outfitMixAt?: ((position: Vec3) => string | undefined) | undefined;
  world: SimulationWorld;
  terrainDestruction?: { terrain: CanonicalTerrain; source: ColumnSource };
  isSolid: SolidAt;
  isOpaque: SolidAt;
  isLightBlocking?: LightBlocking;
  scale: Scale;
  /** Immutable choice for a new actor; saved progression wins on restore. */
  handedness?: Character['handedness'] | undefined;
  /** The world's seed. */
  seed: number;
  /** Calendar seconds at the start of day 1. Ignored when restoring. */
  start: number;
  /** Player feet, in blocks, when starting fresh. Ignored when restoring. */
  spawn: Vec3;
  /** The game's shared block entities; restore populates this same object in place. */
  entities?: Inventory['entities'];
  /** The site's sky field cache over this world and these entities, shared with the renderer; none leaves every point open. */
  skyFields?: SkyFields;
  /** Deterministic scenario registrations run after restore, before world consumers. */
  registerVehicles?: ((inventory: Inventory) => void) | undefined;
  terrainFloor?: (x: number, z: number) => number;
  /** Whether the world under (x, z), in blocks, is loaded enough to stand on. */
  ready: (x: number, z: number) => boolean;
  /** Optional replayed terrain readiness used only to classify actor tiers. */
  actorReady?: ((x: number, z: number) => boolean) | undefined;
  controls: SessionControls;
  audio: SessionAudio;
  /** A message that isn't an interruption, such as a completion notice. */
  notice: (refusal: ActionRefusal) => void;
  /** Presentation cue for an action the handling queue refused. */
  refusal?: ((text: string) => void) | undefined;
  /** A held paper request selected by a live domain command; presentation owns its view. */
  onRead: (request: ReadRequest) => void;
  /** Invalid saved overlay entries are discarded before simulation resumes. */
  onRestoreIssue?: (issue: string) => void;
  /** Observational hook for actual handling completion/failure outcomes. */
  onHandlingOutcomes?: (result: TickResult) => void;
  onConsumed?: ((type: string) => void) | undefined;
  onHandlingOutcome?: (item: Item, outcome: FirearmOutcome) => void;
  onDischarge?: (item: Item, sighted: boolean) => void;
  onCompletedSwing?: (isFist: boolean) => void;
  onConsumableSwapped?: ((deviceType: string) => void) | undefined;
  /** An unpack opened a container in place; called with the container's type. */
  onOpened?: ((type: string) => void) | undefined;
  /** An unpack delivered its contents; called with their item type. */
  onUnpacked?: ((type: string) => void) | undefined;
  /** Output only, called after the simulation has committed the case transition. */
  onFirearmEjection?: (effect: FirearmShotEffect) => void;
  /** Output only, after the simulation inserts an ejected item into its landing pile. */
  onFirearmCaseLanded?: (seed: number, item: Item, instanceIndex: number, time: number) => void;
  /** Presentation-only trajectory for every committed round, including virtual automatic fire. */
  onFirearmTrajectory?: (trajectory: ResolvedFirearmTrajectory, time: number) => void;
  /** Output only, after admitted terrain removal; includes neighbouring chunks whose meshes read the edited cells. */
  onTerrainEdited?: (chunks: Vec3[], source: TerrainEditSource) => void;
  /** Presentation-only: an explosive went off here, with this blast radius, both in metres. */
  onDetonation?: (at: Vec3, radiusMetres: number) => void;
  /**
   * Output only: called just before and after each actor tick, for its caller to time. The simulation reads no clock
   * and allocates nothing for it, so it runs the tick the same way whether or not anyone times it.
   */
  aroundActorTick?: {
    readonly begin: (phase: ActorTickPhase) => void;
    readonly end: (phase: ActorTickPhase) => void;
  };
  /** Presentation-only: a turret fired a beam of this colour between these points, in metres. */
  onTurretShot?: (shot: { entityUid: number; from: Vec3; to: Vec3; color: string }) => void;
  /** Presentation-only: a released explosive's fuse lit, so it sheds its lever (`packages/deadvox/DESIGN.md`, "Hand grenade"). */
  onFuseLit?: (item: Item) => void;
  /** Presentation-only: a melee block absorbed damage. */
  onBlock?: (jolt: BlockJolt, full: boolean) => void;
  onAcidImpact?: (position: Vec3, type: Actor['type']) => void;
  onAcidGroundImpact?: (impact: AcidGroundImpact) => void;
  /** Presentation-only: a cast shot ended, including one that ended in the step it launched. */
  onCastShotEnd?: (end: CastShotEnd) => void;
  /** Presentation hooks for what the actors' rules decide; they only draw, and change no state. */
  actorEffects?: {
    /** A hit drew blood: where it struck, along which line, and how hard. */
    onWound?: (id: EntityId, actor: Actor, hit: HitImpulse, damage: number) => void;
    /** A part was cut off (the actor's `severed` already lists it). Fires before onDeath on a killing blow. */
    onSever?: (id: EntityId, actor: Actor, part: string, hit: HitImpulse) => void;
    /** A hit knocked flesh out of a fused-mass body (its `carved` already lists `cells`). */
    onCarve?: (id: EntityId, actor: Actor, cells: readonly number[], hit: HitImpulse) => void;
    /** An actor became incapacitated but remains in the store and may be revived later. */
    onIncapacitated?: (id: EntityId, actor: Actor) => void;
    /** An actor died: it is already out of the store, and its loot is already dropped. */
    onDeath?: (id: EntityId, actor: Actor) => void;
    /** The actual result of the player's last swing, for debug-only presentation. */
    onMeleeResult?: (result: MeleeResult) => void;
    /** Presentation-only first-person recoil for a confirmed hit. */
    onMeleeContact?: (impulse: number) => void;
  };
  /** Debug tools, once attached; read each time they matter. */
  debug?: () => SessionDebug | undefined;
  /** The voice-size probe's actor voice-pitch overrides; a headless caller omits them and gets none. */
  voicePitchOverrides?: VoicePitchOverrides | undefined;
  /** Debug-only vertical/horizontal ratio override for the walking lune. */
  wobbleFlatOverride?: number | undefined;
  /** Debug-only multiplier for authored OU noise strength. */
  wobbleNoiseScaleOverride?: number | undefined;
  /**
   * Continue from a save. Inventory and block-entity state are restored into the
   * game's shared `entities` object. Re-streamed columns are safe: entity anchors and
   * the actor-spawn ledger prevent resetting existing furniture or respawning actors.
   */
  restore?: Readonly<SaveSnapshot>;
}

export interface SessionSnapshotIds {
  worldId: string;
  characterId: string;
}

/** Where the player was looking when a save was taken; the caller applies it to its input. */
interface RestoredLook {
  yaw: number;
  pitch: number;
  walk: boolean;
}

const movementIntent = (refusal: string | undefined, intent: MoveIntent): MoveIntent => (refusal ? IDLE : intent);

const playerMovementForIntent = (moving: MoveIntent, stance: PlayerStance, sprinting: boolean): PlayerMovement => {
  if (moving.forward === 0 && moving.right === 0) {
    return 'still';
  }
  if (stance !== 'standing') {
    return 'walking';
  }
  if (sprinting) {
    return 'sprinting';
  }
  return moving.walk ? 'walking' : 'jogging';
};

const createSessionCharacter = (
  registry: Registry,
  handedness: SessionOptions['handedness'],
  restored: Readonly<SaveSnapshot> | undefined,
  modifierSource: () => readonly Modifier[],
): Character =>
  restored
    ? Character.restoreState(registry, restored.character.progression, { modifierSource })
    : new Character(registry, { handedness, modifierSource });

const playerBodyTuning = (registry: Registry, id: string = claimedId(registry.body, 'player')) => {
  const tuning = registry.body.get(id);
  if (!tuning) {
    throw new Error('Missing player body tuning');
  }
  return tuning;
};

const playerCompressionCaps = (registry: Registry, id: string = claimedId(registry.compression, 'player')) => {
  const tuning = registry.compression.get(id);
  if (!tuning) {
    throw new Error('Missing player compression tuning');
  }
  return tuning.caps;
};

const playerTreatmentHooks = (
  inventory: Inventory,
  sim: Simulation,
): NonNullable<Simulation['actions']['treatment']> => ({
  validate: (region, itemUid, itemType) => {
    const text = actionText(inventory.registry).treatment;
    const item = inventory.itemByUid(itemUid);
    const treatment = item?.type === itemType ? defOf(inventory.registry, itemType).treatment : undefined;
    if (!(item && treatment)) {
      return text.gone;
    }
    const stowed = inventory.loadMovingRefusal(item);
    if (stowed) {
      return stowed;
    }
    return sim.body.canTreat(region, treatment) ? undefined : text.doesNotApply;
  },
  finish: (region, itemUid, itemType) => {
    const text = actionText(inventory.registry).treatment;
    const item = inventory.itemByUid(itemUid);
    const treatment = item?.type === itemType ? defOf(inventory.registry, itemType).treatment : undefined;
    if (!(item && treatment)) {
      return text.gone;
    }
    if (!sim.body.canTreat(region, treatment)) {
      return text.doesNotApply;
    }
    if (!inventory.consume(item)) {
      return text.gone;
    }
    const roll = sim.rng(`treatment:${region}:${itemUid}:${sim.time}`);
    if (!sim.body.treat(region, treatment, () => roll.next())) {
      throw new Error('Body treatment changed during completion');
    }
    return true;
  },
});

const restoreSessionAudio = (restored: Readonly<SaveSnapshot> | undefined, soundPicker: SoundPicker) => {
  if (!restored) {
    return {
      playerAudio: {
        glassPulses: [] as GlassPulse[],
        noiseId: 0,
        noises: [] as WorldNoise[],
      },
      footstepClock: initialFootstepClock(),
      rustleClock: initialRustleClock(),
    };
  }
  const saved = restorePlayerAudioState(restored.character.playerAudio);
  soundPicker.restoreState(structuredClone(saved.soundPicker));
  return {
    playerAudio: {
      glassPulses: structuredClone(saved.glassPulses),
      noiseId: saved.noiseId,
      noises: structuredClone(saved.noises),
    },
    footstepClock: saved.footstepClock,
    rustleClock: { cells: new Set(saved.rustleClock.cells), nextSimTimestamp: saved.rustleClock.nextSimTimestamp },
  };
};

const restorePlayerSessionLatches = (player: ReturnType<typeof restorePlayer> | undefined) => ({
  sprinting: player?.sprinting ?? false,
  firearmReadyWalking: player?.firearmReadyWalking ?? false,
  handlingPausedForKnockout: player?.handlingPausedForKnockout ?? false,
});

const actorReadinessFor = (options: SessionOptions) => options.actorReady ?? options.ready;

/** Physical bricks share the parked-vehicle occupancy projection with the cell collision path. */
const solidBricksFor = (
  world: SimulationWorld,
  registry: Registry,
  inventory: Inventory,
  blockSize: number,
): SolidBricks => worldBricks(world, registry, inventory.entities, { vehicles: inventory.vehicles, blockSize });

const scenarioRunSnapshot = (run: ScenarioRun | undefined) => run?.snapshot() ?? null;
const scenarioRunWon = (run: ScenarioRun | undefined): boolean => run?.won ?? false;

const restoreScenarioRun = (options: SessionOptions, sim: Simulation): ScenarioRun | undefined => {
  const restored = options.restore;
  if (restored?.character.scenarioRun && !options.scenario) {
    throw new Error('Unexpected scenario run');
  }
  const run = options.scenario
    ? new ScenarioRun(
        options.scenario.id,
        sim.calendar,
        restored ? (restored.character.scenarioRun ?? null) : undefined,
        {
          rules: options.scenario.eventRules?.map((rule) => rule.id) ?? [],
          dead: sim.dead !== undefined,
        },
      )
    : undefined;
  if (run?.won) {
    sim.paused = true;
  }
  return run;
};

const observeScenarioMovement = (
  run: ScenarioRun | undefined,
  {
    before,
    after,
    blockSize,
    climbing,
    calendar,
  }: {
    before: Vec3;
    after: Vec3;
    blockSize: number;
    climbing: boolean;
    calendar: number;
  },
): void => {
  run?.moved(before, after, blockSize);
  if (climbing) {
    run?.entered(calendar);
  }
};

/** A restored world keeps its date and takes the running pace from there. */
const sessionClock = ({ restore, start }: SessionOptions, ratio: number): ClockSettings => {
  const saved = restore?.character.simulation;
  return saved ? continueClock(saved.clock, saved.time, ratio) : { ratio, start };
};

const createSessionPower = (
  options: SessionOptions,
  sim: Simulation,
  inventory: Inventory,
  columnSupply: ReturnType<typeof createColumnSupply>,
): SitePower | undefined => {
  const saved = options.restore?.world.power;
  // A site without authored power still has it where its content has powered pieces, since the player can build one,
  // and where a recipe needs heat, since the power network's time is what moves such work.
  const powered = [...options.registry.furniture.values()].some((def) => def.power !== undefined);
  if (!(powered || [...options.registry.recipes.values()].some((recipe) => recipe.heat !== undefined))) {
    if (saved) {
      throw new Error('Saved power has no powered pieces');
    }
    return undefined;
  }
  if (options.restore && !saved) {
    throw new Error('Save is missing power state');
  }
  const power = new SitePower({
    registry: options.registry,
    inventory,
    arrived: columnSupply.arrived,
    devices: options.powerDevices ?? [],
    regions: options.powerRegions ?? [],
    clock: sim.clock,
    blockSize: options.scale.blockSize,
    cycle: requireDayCycle(options.registry),
    ...(saved ? { saved } : {}),
  });
  sim.scheduler.register({
    id: 'power',
    rate: 1 / claimed(options.registry.powerTuning, 'power')!.tickSimSeconds,
    tick: (_dt, time) => power.advance(simTimestamp(time)),
  });
  inventory.entities.aroundPartsChange = (entity, change) => power.aroundChange(simTimestamp(sim.time), entity, change);
  inventory.machineRefusal = (entity) => power.machineRefusal(entity);
  inventory.settleMachines = () => power.advance(simTimestamp(sim.time));
  inventory.settlePower = () => power.catchUp(simTimestamp(sim.time));
  inventory.foodRate = (root) =>
    root.kind === 'furniture' ? power.foodRate(root.entity.uid) : FOOD_EXPOSURE_DENOMINATOR;
  inventory.machinesSettledAt = () => power.network.time;
  power.bindMachineJob(() => {
    const { job } = sim.actions;
    if (job?.jobType !== 'craft' || job.stopped || !(sim.compression.active || sim.actions.runsUncompressed('craft'))) {
      return;
    }
    const work = inventory.itemByUid(job.workUid)?.work;
    return work?.kind === 'craft' ? work : undefined;
  });
  columnSupply.bindFound({
    job: (entity) => power.startFoundJob(simTimestamp(sim.time), entity),
    stored: (spec, share) => power.expectStored(spec, share),
  });
  return power;
};

const sessionSkyFields = (shared: SkyFields | undefined, owner: SkyFieldOwner, scale: Scale, top: number) =>
  shared?.fork(owner) ?? new SkyFields(owner, { bottom: scale.minCy * CHUNK, top });

/** Housing baselines derive from the world seed, so a new game's entities carry it. */
const newGameEntities = ({ entities, registry, seed }: SessionOptions): BlockEntities =>
  entities ?? new BlockEntities(registry, seed);

/** A save that decoded but cannot be restored, apart from a session that fails to start for any other reason. */
export class SessionRestoreError extends Error {
  override name = 'SessionRestoreError';
}

const restoreRefused = (error: unknown): SessionRestoreError =>
  new SessionRestoreError(error instanceof Error ? error.message : String(error), { cause: error });

const restoreInventory = (
  restored: Readonly<SaveSnapshot>,
  { registry, entities }: SessionOptions,
  character: Character,
): Inventory => {
  try {
    // What a save refuses, a session does not start from: the inventory alone keeps a moving build, for planning copies.
    assertSavedVehicleState(restored.world.vehicles, restored.world.vehicleMotion?.vehicleId);
    const inventory = Inventory.restoreState(registry, restored.character.inventory, entities, {
      character,
      vehicles: restored.world.vehicles,
      actors: restored.world.actors.actors,
      rubble: restored.world.rubble,
    });
    // Only now are the parts the save left out there to be checked.
    assertLivePartReferences(restored, inventory.vehicles);
    assertCableReferences(inventory, restored);
    return inventory;
  } catch (error) {
    throw restoreRefused(error);
  }
};

/** A moving build the physics cannot take up again refuses its save, and holds nothing of the solver's. */
const resumeVehicleMotion = (...args: ConstructorParameters<typeof VehicleMotion>): VehicleMotion => {
  try {
    return new VehicleMotion(...args);
  } catch (error) {
    args[0].port?.release();
    throw restoreRefused(error);
  }
};

const prepareSessionResources = (
  inventory: Inventory,
  start: SessionOptions['startState'],
  context: Parameters<typeof applyStartState>[2],
  restored: boolean,
): void => {
  if (restored) {
    if (context.character.poolAmount(context.body.tuning.resources.exertion) === undefined) {
      throw new Error('Saved character is missing its body resource');
    }
    return;
  }
  if (start) {
    applyStartState(inventory, start.def, {
      ...context,
      debugStartKit: start.debugStartKit ?? false,
      ...(start.loseSupport ? { loseSupport: start.loseSupport } : {}),
    });
  } else {
    context.character.initializeMagic({ abilities: [], pools: [{ pool: context.body.tuning.resources.exertion }] });
  }
};

/** How often the climb hint asks the geometry again, and how long it trusts an answer for an unmoved look. */
const HINT_QUERY_SIM_SECONDS = 0.1;
const HINT_REUSE_SIM_SECONDS = 0.5;

/** A session given no terrain owner fells no tree and digs nothing. */
const overTerrain = <T>(
  owner: SessionOptions['terrainDestruction'],
  bind: (owner: NonNullable<SessionOptions['terrainDestruction']>) => T,
): T | undefined => owner && bind(owner);

export const createSession = (options: SessionOptions) => {
  const { registry, world, isSolid, scale, seed, controls, audio, debug, actorFigureFiles } = options;
  const text = actionText(registry);
  const dayCycle = requireDayCycle(registry);
  // Built on the first actor voice, so a stack without humanoid figures can run a session that voices no actor.
  let actorVoice: ReturnType<typeof actorVoiceLaw> | undefined;
  const actorVoiceFor = () => {
    actorVoice ??= actorVoiceLaw(
      [...actorFigureFiles.values()].flatMap((figure) => (figure.body.model === 'humanoid' ? [figure.body] : [])),
      claimed(registry.senses, 'player')!.actorVoice,
    );
    return actorVoice;
  };
  const actorBody = (actor: Actor): ActorBody => actorFigure(actorFigureFiles, actor.type, actor.figureSeed).body;
  const s = scale.blockSize;
  const skyTop = (scale.maxCy + 1) * CHUNK - 1;
  const Player = playerTuning(registry);
  const physics: PhysicsParams = physicsFor(scale, Player);
  const restored = options.restore;
  const rolledColumns = new Set(restored?.world.rolledColumns);

  let physicalSolid = isSolid;
  const restoredPlayer = restored ? restorePlayer(restored.character.player) : undefined;
  const senseTuning = playerSenseTuning(registry);
  let playerStance: PlayerStance = restoredPlayer?.stance ?? 'standing';
  let body: Body = restoredPlayer?.body ?? createPlayerBody(scale, options.spawn, Player);
  const chests = stanceChests(registry);
  /** The chest the stance holds, resolved whenever the stance moves so every reach and noise reads it for free. */
  let playerChestMetres = chests[playerStance];
  const createStanceController = (settled: PlayerStance, restoredTransition: StanceTransitionState | null = null) =>
    new StanceController(
      settled,
      {
        heights: {
          standing: Player.height / s,
          crouching: Player.crouch.bodyHeightMetres / s,
          prone: Player.prone.bodyHeightMetres / s,
        },
        durationSimSeconds: (from, to) =>
          modified(
            'movement.stanceChangeSimSeconds',
            (Player.stanceChange[from] as Partial<Record<PlayerStance, number>>)[to]!,
            character,
            Player.stanceChange,
          ),
        clear: (height) => {
          const candidate = { ...body, height };
          const shape = physics.shapeOf?.(candidate) ?? physics.terrainShapeOf?.(candidate);
          return !(
            (shape?.overlapsTerrain(candidate.pos) ?? bodyOverlapsTerrain(candidate, isSolid)) ||
            bodyOverlapsVehicles(candidate, physics.vehicles)
          );
        },
        apply: (height, at) => {
          body.height = height;
          playerChestMetres = at((stance) => chests[stance]);
        },
        blocked: (to) =>
          (options.refusal ?? options.notice)(to === 'standing' ? text.play.noRoomToStand : text.play.noRoomToCrouch),
      },
      restoredTransition,
    );
  let stanceController = createStanceController(playerStance, restoredPlayer?.stanceTransition);
  const updateStance = (): void => {
    const toggle = controls.consumeStanceToggle?.();
    if (sim.body.unconscious) {
      stanceController.collapse();
      playerStance = stanceController.settled;
    } else if (toggle && !debug?.()?.noclip && !playerSeat.occupied) {
      stanceController.request(
        toggle,
        traps.holds(undefined) || ladderHold.on || ledge.climbing || sim.body.actionRefusal !== undefined,
      );
    }
  };
  /**
   * A seat holds the body upright whatever stance it got in from, and the seat follows standing hips, so a crouched or
   * prone body that sits is stood up at once: otherwise its hit box and chest would sit below the seated figure.
   */
  const uprightIfSeated = (outcome: SitOutcome): SitOutcome => {
    if (outcome === 'seated') {
      playerStance = 'standing';
      stanceController = createStanceController(playerStance);
      body.height = Player.height / s;
      playerChestMetres = chests.standing;
      settleBurial();
    }
    return outcome;
  };
  /** A seat is reached by itself, not by way of a nearer part of its build. */
  const seatInReach = (vehicleId: number, fittingId: string): boolean =>
    inventory.canReachVehicle(vehicleId, fittingId);
  /**
   * Whether the player may get into seat `fittingId` of build `vehicleId` from where they stand: the one answer the
   * offer, the held choices and the command read, so they cannot disagree. Only the driver's seat and a seat with a way
   * in are targets; it is admitted when the player is on foot, within reach of the seat itself, and the way in is open
   * and clear.
   */
  const seatRefusal = (vehicleId: number, fittingId: string): SeatRefusal | undefined => {
    if (playerSeat.occupied) {
      return 'alreadySeated';
    }
    // Getting in would carry the player off from the trap that holds them.
    if (traps.holds(undefined)) {
      return 'trapped';
    }
    if (ledge.climbing) {
      return 'climbing';
    }
    if (!seatInReach(vehicleId, fittingId)) {
      return 'tooFar';
    }
    return playerSeat.entryRefusal(vehicleId, fittingId, body);
  };
  const seatAdmission = (vehicleId: number, fittingId: string): SeatAdmission => {
    const fitting = inventory.vehicles.get(vehicleId)?.fittings.find(({ id }) => id === fittingId);
    // The driver's seat is a target without one too, so that it says why it cannot be got into.
    if (!fitting?.wayIn?.length && playerSeat.driverSeat(vehicleId)?.fittingId !== fittingId) {
      return { kind: 'noWayIn' };
    }
    const cause = seatRefusal(vehicleId, fittingId);
    return cause === undefined
      ? { kind: 'admitted' }
      : { kind: 'refused', cause, reason: seatRefusalText(registry, cause) };
  };
  const advanceStance = (dt: number): void => {
    stanceController.advance(dt, traps.holds(undefined) || ladderHold.on || ledge.climbing);
    playerStance = stanceController.settled;
  };
  const stancePose = () => {
    const figure = claimed(registry.figures, 'player')!;
    const ads = aimingDownSights();
    const from = figureStancePose(figure, playerStance, ads);
    return Object.fromEntries(
      Object.keys(from).map((key) => [
        key,
        stanceController.value((stance) => figureStancePose(figure, stance, ads)[key as keyof typeof from]),
      ]),
    ) as typeof from;
  };
  const restoredLook: RestoredLook | undefined = restoredPlayer && {
    yaw: restoredPlayer.yaw,
    pitch: restoredPlayer.pitch,
    walk: restoredPlayer.walk,
  };

  let character = createSessionCharacter(registry, options.handedness, restored, () => inventory.itemModifiers());
  const firearmsCombatTuning = readFirearmsCombatTuning(registry);
  const currentFirearmsCombatTuning = (): FirearmsCombatTuning => firearmsCombatTuning;
  const meleeCombatTuning = readMeleeCombatTuning(registry);
  const firearmsSkillId = claimed(registry.skills, 'firearmsCombat')?.id;
  const meleeSkillId = claimed(registry.skills, 'meleeCombat')?.id;
  const inventorySkillId = claimed(registry.skills, 'inventoryManagement')?.id;
  const inventory = restored
    ? restoreInventory(restored, options, character)
    : new Inventory(registry, undefined, newGameEntities(options), character);
  options.registerVehicles?.(inventory);
  const vehicleOccupancy = VehicleOccupancy.of(registry, inventory.vehicles, s);
  const vehicleSight = VehicleOccupancy.of(registry, inventory.vehicles, s, 'sight');
  const vehicleLight = VehicleOccupancy.of(registry, inventory.vehicles, s, 'light');
  // Bodies meet vehicles by their convex pieces, so what they walk against is the terrain alone; `physicalSolid` stays
  // the conservative cells every other reader of the physical channel uses.
  const vehicleBodies = vehicleSolids(vehicleOccupancy, s, Player.walkableSlopeDegrees);
  physics.vehicles = vehicleBodies;
  physicalSolid = (x, y, z) => isSolid(x, y, z) || vehicleOccupancy.isSolid(x, y, z);
  // Everything that touches the ground meets its slopes; grid systems stay on its blocks.
  const ground = new RampGround(world, registry.blocks);
  physics.slopes = ground.slopeAt;
  const groundRays = (occupied: SolidAt, partial?: BoxesIn): RayAt => {
    const cells = blockRayQuery(registry, (x, y, z) => world.getBlock(x, y, z), occupied);
    const surfaced = slopeRays(cells, ground);
    return partial ? withWindowBoxes(surfaced, partial) : surfaced;
  };
  const meleeRays = new Map<Parameters<typeof meleeBlocker>[0]['motion'], RayAt>();
  const meleeRayCells = (motion: Parameters<typeof meleeBlocker>[0]['motion']) => {
    let query = meleeRays.get(motion);
    if (!query) {
      query = groundRays(meleeBlocker({ kind: 'player', motion }));
      meleeRays.set(motion, query);
    }
    return query;
  };
  const terrainRayCells = groundRays(isSolid);
  const apertureTerrain = terrainSolid(world, registry);
  inventory.faceEnvironment = { blockSize: s, isTerrain: apertureTerrain };
  const apertureRay = groundRays(apertureTerrain);
  const terrainWithoutWindows: SolidAt = (x, y, z) =>
    (!inventory.entities.isSolid(x, y, z) && isSolid(x, y, z)) ||
    apertureTerrain(x, y, z) ||
    inventory.entities.nonWindowSolid(x, y, z);
  physics.terrainShapeOf = apertureShapes(inventory.entities, terrainWithoutWindows, s);
  // What keeps a point, the camera or a lean off a wall: terrain and furniture here, vehicles by their pieces.
  const lineBlocked = lineSolid(isSolid, inventory.entities, terrainWithoutWindows);
  const windowBoxes: BoxesIn = (low, high) => inventory.entities.windowBoxesIn(low, high);
  // A shot meets a vehicle where its convex pieces are, not in the cells they fill.
  const vehicleHulls = vehicleRays(vehicleOccupancy, s);
  const rayCells = nearerRays(
    groundRays(lineSolid(isSolid, inventory.entities, terrainWithoutWindows), windowBoxes),
    vehicleHulls,
  );
  const isOpaque = (x: number, y: number, z: number) => options.isOpaque(x, y, z) || vehicleSight.isSolid(x, y, z);
  const { isLightBlocking: furnitureLight = options.isOpaque } = options;
  const isLightBlocking = withLightVehicles(furnitureLight, vehicleLight);
  const columnSupply = createColumnSupply({
    inventory,
    consumed: rolledColumns,
    seed,
    blockSize: scale.blockSize,
    kind: 'live',
  });
  /** The supply a command plans on and publishes: power is brought to now first, so both see one food rate. */
  const commandSupply = (source: ColumnSource) => {
    inventory.settleStanding();
    return columnSupply.project(source);
  };
  /** Whether such a projection would have nothing to furnish in a column, with power brought to now just the same. */
  const commandColumnTakenIn = (source: ColumnSource, cx: number, cz: number): boolean => {
    inventory.settleStanding();
    return columnSupply.takenIn(cx, cz, source);
  };
  inventory.burial = world.rubble;
  const fuses = new Fuses(
    registry,
    {
      items: () => Array.from(inventory.items(), ({ item }) => item),
      resolve: (uid) => inventory.itemByUid(uid),
    },
    () => {
      inventory.version += 1; // The item now draws with or without its pin.
    },
  );
  const primaryFirearm = () => {
    const selected = selectPrimaryAction(inventory);
    return selected.kind === 'firearm' ? selected.item : undefined;
  };
  const makeAim = (restore?: Readonly<SaveSnapshot>) =>
    createSessionAim({
      registry,
      tuning: currentFirearmsCombatTuning(),
      seed,
      restored: restore,
      variance: initialAimVariance(registry, character, currentFirearmsCombatTuning(), primaryFirearm()),
      wobbleFlatOverride: options.wobbleFlatOverride,
      wobbleNoiseScaleOverride: options.wobbleNoiseScaleOverride,
    });
  let aim = makeAim(restored);
  const { entities } = inventory;
  const sunExposureCache = new SunExposureCache(skyTop, scale.minCy * CHUNK, isLightBlocking, {
    world,
    entities,
    occluders: vehicleLight,
  });
  // Rebuilt from restored world state and never saved, so a reload answers the same at the same position.
  const skyFields = sessionSkyFields(options.skyFields, { world, entities, registry }, scale, skyTop);
  skyFields.setOccluders(vehicleLight);
  const isSunExposedAt = (pos: Vec3, hour: number): boolean => sunExposureCache.isExposedAt(pos, hour, dayCycle);
  let quickbar = new Quickbar();
  const spawner = new ActorSpawner();
  const actorStore = new MapEntityStore<Actor>();

  /** The air block at the player's feet, where drops land. */
  const feet = (): Vec3 => [Math.floor(body.pos[0]), Math.floor(body.pos[1] + 0.01), Math.floor(body.pos[2])];
  const reachPlayer = {
    inventory,
    blockSize: s,
    get position() {
      return body.pos;
    },
    get clock() {
      return sim.clock;
    },
    get chestHeightMetres() {
      return playerChestMetres;
    },
    obstacles: {
      isSolid: (x: number, y: number, z: number) => isSolid(x, y, z),
      hulls: vehicleHulls,
      hullsExcept: (vehicleId: number) => vehicleRays(vehicleOccupancy, s, vehicleId),
      get version() {
        return world.version + vehicleOccupancy.version;
      },
    },
  };
  const vehicleParts = VehicleParts.of(registry, inventory.vehicles, s);
  const reach = bindReach(reachPlayer);
  const otherBuildOverlaps = (piece: ConvexPiece, vehicleId: number, margin?: number): boolean =>
    vehicleOccupancy.piecesOverlap(piece, vehicleId, margin);
  const vehicleObstacles = (): VehicleObstacles =>
    new VehicleObstacles({ registry, entities: inventory.entities, vehicles: inventory.vehicles, blockSize: s });
  /** Asked only for what stands near, which leaves the moving car's own reader to hear of every change. */
  const obstaclesForParts = vehicleObstacles();
  const playerSeat = new PlayerSeat(
    {
      registry,
      vehicles: inventory.vehicles,
      blockSize: s,
      hipHeightMetres: claimed(registry.figures, 'player')!.hipHeightMetres,
      standingEyeMetres: settledEyeMetres(claimed(registry.figures, 'player')!, registry.models, 'standing'),
      solid: isSolid,
      vehicleBodies,
      vehicleRays: (vehicleId) => vehicleRays(vehicleOccupancy, s, vehicleId),
      otherBuildOverlaps,
      operating: (vehicleId, fittingId) =>
        partOperating({ queue, vehicles: inventory.vehicles }, vehicleId, fittingId, sim.time),
      swingClocks: (vehicleId) => inventory.vehicles.swingClocks(vehicleId, sim.time),
      stepMetres: reachTuning(registry).reachMetres,
    },
    restoredPlayer?.seat,
  );
  const vehicleMotion = resumeVehicleMotion(
    {
      registry,
      vehicles: inventory.vehicles,
      blockSize: s,
      stepSimSeconds: 1 / PHYSICS_RATE,
      seat: playerSeat,
      occupantKg: () => Player.bodyMassKg + inventory.carriedWeight() / 1000,
      body: () => body,
      port: options.vehicleMotion?.port,
      obstacles: vehicleObstacles(),
      dead: () => sim.dead !== undefined,
      unconscious: () => sim.body.unconscious,
      compressed: () => compression.active || compression.c > 1,
      cellsOf: (vehicleId) => vehicleOccupancy.cellsOf(vehicleId),
      vacated: (cells) => {
        world.support.lostTogether(registry, cells, s);
        releaseRestingOn(furnitureMover(), cells);
      },
      notice: (message) => options.notice(message),
      refuse: (message) => (options.refusal ?? options.notice)(message),
    },
    { motion: restored?.world.vehicleMotion, driver: restoredPlayer?.driver },
  );
  /** Whether the columns the next step of a vehicle may read have all been published. */
  const vehicleGroundPublished = (): boolean =>
    vehicleMotion.groundNeeded().every(([cx, cz]) => options.vehicleMotion!.columnPublished(cx, cz));
  /**
   * Advances by `dt`, or to `until`, one vehicle step at a time, so a car never reads ground that is not there yet: a
   * step waiting on a column holds the simulation, and what is left of the advance is dropped.
   */
  const advanceOnPublishedGround = (dt: number, until?: number): void => {
    if (!options.vehicleMotion) {
      rest.frame(dt, until);
      return;
    }
    const end = Math.min(sim.time + Math.min(dt, compression.limits.maxSimPerFrame), until ?? Number.POSITIVE_INFINITY);
    while (!sim.paused && end - sim.time > FRAME_SLACK_SIM_SECONDS && vehicleGroundPublished()) {
      // A halt can leave a step due now: it runs alone, so that the one after it has its own ground check.
      const due = Math.max(sim.scheduler.nextTickEnd('vehicle-motion', compression.c), sim.time);
      const target = Math.min(end, due);
      rest.frame(target - sim.time, target);
      // A death or an interruption drops the rest of a frame.
      if (sim.halted) {
        return;
      }
    }
  };
  /** The player's body as other bodies and shutting parts meet it: none while it rides a seat inside its build. */
  const bodyAmongBodies = (): Body | undefined => (playerSeat.occupied ? undefined : body);
  /** What a vehicle part's swing is judged against, for its operation and for a seated driver's choice of door. */
  const vehiclePartWorld = (): VehiclePartWorld => ({
    inventory,
    blockSize: s,
    solid: isSolid,
    slope: ground.slopeAt,
    standingPieces: (bounds, vehicleId) => [
      ...obstaclesForParts.swungNear(bounds),
      ...vehicleOccupancy.hullsWithin(bounds.min, bounds.max, vehicleId),
    ],
    seatClosures: (at) => playerSeat.doorway(at)?.closures,
    player: bodyAmongBodies,
    others: standingActorBodies,
  });
  inventory.landing = (pos) => settleCell(pos, s, scale.minCy * CHUNK, physicalSolid);
  inventory.dropFeet = feet;
  inventory.underVehicle = ([x, , z]) =>
    [...inventory.vehicles.records].some(([id]) =>
      vehicleOccupancy.cellsOf(id).some((cell) => cell[0] === x && cell[2] === z),
    );
  inventory.foodClock = () => foodMillisecondsAt(sim.calendar);
  bindProcesses(inventory);
  inventory.simTimestamp = () => sim.time;
  inventory.cellRepair = worldCellRepair(world, registry);
  const bindWorldPlacement = () => {
    if (!options.terrainDestruction) {
      return;
    }
    inventory.worldPlacement = createWorldPlacement({
      inventory,
      terrain: options.terrainDestruction.terrain,
      player: body,
      bodies: () => [body, ...[...actorStore.entries()].map(([, actor]) => actor.body)],
      supply: { owner: columnSupply, source: options.terrainDestruction.source },
      occupied: (cell) => vehicleOccupancy.isSolid(...cell),
      onTerrainEdited: (edited) => options.onTerrainEdited?.(edited, 'worldPlacement'),
    });
  };
  bindWorldPlacement();
  /** Why something resting on a rubble cell blocks clearing it: the piece or pile would lose its floor. */
  const restingOnRubble = (cell: Readonly<Vec3>): string | undefined => {
    const above: Vec3 = [cell[0], cell[1] + 1, cell[2]];
    const piece = inventory.entities.filling(...above);
    if (piece && piece.pos[1] === above[1]) {
      return coreMessage(registry, 'rubbleBlocked');
    }
    return inventory.pileAt(above) ? coreMessage(registry, 'rubbleBlocked') : undefined;
  };
  const rubbleClearing = worldRubbleClearing(world, registry, restingOnRubble, (cell) =>
    options.terrainDestruction?.terrain.ensureCell(...cell),
  );
  inventory.rubble = rubbleClearing;
  /** What a protected removal needs of the world, asked fresh each time. */
  const removalContext = (terrainOwner: NonNullable<SessionOptions['terrainDestruction']>) => () => ({
    terrain: terrainOwner.terrain,
    project: () => commandSupply(terrainOwner.source),
    mover: furnitureMover(),
    obstructed: (x: number, y: number, z: number) => vehicleOccupancy.isSolid(x, y, z),
  });
  inventory.felling = overTerrain(options.terrainDestruction, (terrainOwner) =>
    worldFelling(registry, removalContext(terrainOwner), (edited) => options.onTerrainEdited?.(edited, 'felling')),
  );
  inventory.digging = overTerrain(options.terrainDestruction, (terrainOwner) =>
    worldDigging(registry, removalContext(terrainOwner), (edited) => options.onTerrainEdited?.(edited, 'digging')),
  );
  /** Clears a pinned rubble episode's cell once its yield is planned; a refusal keeps the job paused. */
  const clearRubbleCell = (cell: Readonly<Vec3>): string | undefined => {
    const edited = world.setBlock(cell[0], cell[1], cell[2], 0);
    if (edited.length === 0) {
      return coreMessage(registry, 'noRoom');
    }
    world.rubble.release(cell);
    world.support.lost(registry, [...cell], s);
    options.onTerrainEdited?.(edited, 'rubbleClearing');
    return undefined;
  };
  const pileDistance = (pos: Vec3) => distanceToPile(body.pos, pos, s);
  const chest = (): Vec3 => reachOrigin(reachPlayer);
  const entityDistance = (entity: BlockEntity) => furnitureDistance(reachPlayer, entity);

  const bodyTuning = playerBodyTuning(registry, options.scenario?.body);
  const simulationOptions = (): ConstructorParameters<typeof Simulation>[0] => ({
    seed,
    registry,
    bodyTuning,
    effects: character,
    resources: character.resources,
    onSleepingRecovery: (before, after) => character.convertSleepingRecovery(before, after),
    ...playerWearHooks(inventory, bodyTuning),
    analgesics: (item) => registry.items.get(item)?.analgesic,
    compressionCaps: playerCompressionCaps(registry, options.scenario?.compression),
    compressionHold: () =>
      vehicleMotion.movingId === undefined ? undefined : actionText(registry).vehicleParts.stillMoving,
    clock: sessionClock(options, dayCycle.clockRatio),
  });
  const sim = new Simulation(simulationOptions());
  const { compression } = sim;
  let scenarioRun: ScenarioRun | undefined;
  const audioEvents = sim.events.reader();
  const trapInterrupts = sim.events.reader();
  const soundPicker = new SoundPicker(seed, registry.sounds);

  // The player's own noise, which actors can hear. Saved with the character.
  const {
    playerAudio,
    footstepClock: savedFootstepClock,
    rustleClock: restoredRustleClock,
  } = restoreSessionAudio(restored, soundPicker);

  const makeNoise = (position: Vec3, radiusMetres: number, nowSimSeconds: number): WorldNoise => {
    playerAudio.noiseId += 1;
    const expiresAt = nowSimSeconds + senseTuning.noiseLifetimeSimSeconds;
    return { id: playerAudio.noiseId, pos: [...position], radiusMetres, expiresAt };
  };
  const emitNoise = (event: SoundId, time: number, { id, pos, radiusMetres, expiresAt }: WorldNoise): void => {
    sim.events.emit({ kind: 'noise', event, position: [...pos], time, id, radiusMetres, expiresAt });
  };
  const admitSound = (
    event: SoundId,
    position: Vec3,
    time: number,
    {
      player,
      sourceLabel = null,
      listenerRelative = false,
      noiseRadiusScale = 1,
      body: mobBody,
      noiseRadiusMetres,
      soundPitchMultiplier,
      minimumIntervalSimSeconds,
      glassPulse,
    }: SoundEmissionMeta & {
      glassPulse?: GlassPulse;
      player: boolean;
      body?: ActorBody;
      minimumIntervalSimSeconds?: number;
    },
  ): boolean => {
    const selected = soundPicker.pick(event, time, minimumIntervalSimSeconds);
    if (!selected) {
      return false;
    }
    const definition = registry.sounds.get(event)!;
    const bodyPitch =
      soundPitchMultiplier ?? (mobBody ? actorVoiceFor().bodyPitch(mobBody, options.voicePitchOverrides) : 1);
    const pitch = selected.pitch * bodyPitch;
    const pick = { ...selected, pitch };
    const emittedAsNoise = noiseRadiusMetres !== undefined || (player && definition.noise.enabled);
    const emittedNoiseRadius = noiseRadiusMetres ?? definition.noise.radiusMetres * noiseRadiusScale;
    const sound = freezeSnapshot({
      event,
      position: [...position] as Vec3,
      time,
      pick,
      emittedAsNoise: emittedAsNoise || glassPulse !== undefined,
      sourceLabel,
      listenerRelative,
    });
    // Commit gameplay before calling the output adapter, regardless of device/assets/volume.
    const noise = emittedAsNoise ? makeNoise(position, emittedNoiseRadius, time) : undefined;
    if (noise) {
      playerAudio.noises = addNoise(playerAudio.noises, noise, time);
    }
    sim.events.emit({ kind: 'sound', ...sound });
    if (noise) {
      emitNoise(event, time, noise);
    }
    audio.play(sound);
    return true;
  };
  const playWorldSound = (
    event: SoundId,
    position: Vec3,
    time = sim.time,
    meta: SoundEmissionMeta & { body?: ActorBody } = {},
  ): boolean => admitSound(event, position, time, { ...meta, player: false });
  const playPlayerSound = (event: SoundId, time = sim.time, meta: SoundEmissionMeta = {}): boolean =>
    admitSound(event, chest(), time, { ...meta, listenerRelative: meta.listenerRelative ?? true, player: true });
  const playDamageSound = (event: Timed<Extract<SimEvent, { kind: 'damage' }>>): void => {
    if (event.continuous) {
      const continuous = bodyTuning.sounds.continuousDamage;
      admitSound(continuous.event, chest(), event.time, {
        player: true,
        listenerRelative: true,
        minimumIntervalSimSeconds: continuous.minIntervalSimSeconds,
      });
    } else {
      playPlayerSound(
        bodyTuning.sounds.hurt[event.amount >= bodyTuning.sounds.hurt.heavyAtDamage ? 'heavy' : 'light'],
        event.time,
      );
    }
  };
  const awardInventoryPractice = (): void => {
    if (inventorySkillId !== undefined) {
      const training = skillActivityPractice(registry, inventorySkillId, 'handling');
      character.awardPractice(inventorySkillId, training.practice, training.tier);
    }
  };
  /** What of a melee blow gets past the en-garde guard; acid and a pounce never come through here. */
  const blockedDamage = (damage: number, attacker: EntityId): number => {
    if (!controls.blocking?.() || meleeCombatTuning === undefined) {
      return damage;
    }
    const block = meleeBlock(
      {
        skills: character,
        damage,
        roll: sim.rng(`block:${attacker}:${sim.time}`).next(),
        stamina: sim.body.exertion.amount,
        windedBelow: sim.body.windedBelow,
      },
      meleeCombatTuning,
    );
    if (block.absorbed <= 0) {
      return damage;
    }
    sim.body.spendExertion(sim.needs, block.staminaCost, 'partial');
    if (meleeSkillId !== undefined) {
      const training = skillActivityPractice(registry, meleeSkillId, 'block');
      character.awardPractice(meleeSkillId, training.practice * block.absorbed, training.tier);
    }
    playPlayerSound(bodyTuning.sounds.block[block.full ? 'full' : 'partial']);
    options.onBlock?.(blockJolt(block.absorbed, meleeCombatTuning), block.full);
    return damage - block.absorbed;
  };
  const makeQueue = () =>
    new HandlingQueue(
      inventory,
      (move) =>
        options.audio.onMoveStart?.(
          move,
          move.from.kind === 'pocket' ? inventory.locate(move.from.owner) : undefined,
          chest(),
          sim.time,
        ),
      (move) => {
        awardInventoryPractice();
        let source: Readonly<Vec3> | undefined;
        if (move.from.kind === 'pile') {
          source = move.from.pile.pos;
        } else if (move.from.kind === 'furniture') {
          source = move.from.entity.pos;
        }
        const { target } = move;
        const carriedPocket =
          target.kind === 'pocket' && [...inventory.carriedTree()].some(({ item }) => item === target.owner);
        const acquired = target.kind === 'hand' || target.kind === 'worn' || carriedPocket;
        if (
          source &&
          registry.items.get(move.item.type)?.readable &&
          acquired &&
          options.discovery?.clues.some((at) => at.every((value, axis) => value === source[axis]))
        ) {
          scenarioRun?.discover('clueRead', sim.calendar);
        }
        options.audio.onMoveComplete?.(move, sim.time);
      },
    );

  let queue = makeQueue();
  /** Starts opening a shut vehicle part or shutting an open one, as handling named by its own verb; returns why not. */
  const queueVehiclePart = (vehicleId: number, fittingId: string, doorway?: SeatDoorway): string | undefined => {
    const plan = vehicleOpeningPlan(inventory, vehicleId, fittingId, { onTheMove: doorway !== undefined });
    if (plan.ok) {
      const job = vehiclePartJob(vehicleId, fittingId, doorway);
      queue.enqueueAction(VEHICLE_PART_ACTION, plan.label, plan.durationSimSeconds, job);
    }
    return plan.ok ? undefined : plan.reason;
  };
  const operateVehiclePart = (vehicleId: number, fittingId: string): string | undefined =>
    queueVehiclePart(vehicleId, fittingId);
  // Where bodies stopped the committed shot's pellets: `onShot` resolves them just before `onTrajectory` traces.
  let bodyStops: readonly (number | undefined)[] = [];
  const makeFirearms = (): FirearmMechanics =>
    new FirearmMechanics(inventory, queue, {
      blockSize: s,
      isSolid: physicalSolid,
      rays: rayCells,
      clearMuzzle: (muzzle) => clearPlayerPoint(muzzle, 'held'),
      pose: (uid) => firearmPose(uid),
      shotInput: (uid, atSimSeconds) => firearmShotInput(uid, atSimSeconds),
      onEjection: (effect) => options.onFirearmEjection?.(effect),
      onCaseLanded: (caseSeed, item, instanceIndex, time) =>
        options.onFirearmCaseLanded?.(caseSeed, item, instanceIndex, time),
      onTrajectory: (trajectory, time) => {
        const stops = bodyStops;
        bodyStops = [];
        const range = currentFirearmsCombatTuning().shotTraceRangeBlocks;
        options.onFirearmTrajectory?.(
          {
            ...trajectory,
            // A pellet a body stopped ends at that body, so no wall behind it is marked.
            traces: trajectory.directions.flatMap((direction, index) =>
              traceShot(trajectory.origin, [direction], Math.min(stops[index] ?? range, range), rayCells),
            ),
          },
          time,
        );
      },
      skills: character,
      firearmsSkillZeroHandling: () => currentFirearmsCombatTuning().skillZeroHandling,
      handlingSlowdown: () => sim.body.pain.effects.handlingSlowdown,
      onCommittedShot: (shotSeed, recoilKickRadians, shotKind, firearmUid) => {
        const tuning = sessionFirearmsTuning(firearms, currentFirearmsCombatTuning(), firearmUid);
        aim.recordShot(
          shotSeed,
          recoilKickRadians,
          firearmsSkillEffects(character, tuning, shotKind).recoilKickScale * firearms.recoilScaleFor(firearmUid),
        );
      },
      onHandlingOutcome: (item, outcome) => options.onHandlingOutcome?.(item, outcome),
      onShot: (shot, time, firearm, sighted) => {
        options.onDischarge?.(firearm, sighted);
        const skillId = firearmShotPracticeSkill(registry, defOf(registry, firearm.type), sighted);
        if (skillId !== undefined) {
          const shotTraining = skillActivityPractice(registry, skillId, 'shot');
          character.awardPractice(skillId, shotTraining.practice, shotTraining.tier);
        }
        const { hits, stops } = actorSystem.firePellets(shot);
        bodyStops = stops;
        if (skillId !== undefined && hits > 0 && (skillId !== firearmsSkillId || firearmReadyWalking)) {
          const training = skillActivityPractice(registry, skillId, 'hit');
          character.awardPractice(skillId, training.practice, training.tier);
        }
        const sound = firearmShotSound(registry, firearm);
        playPlayerSound(sound.event, time, {
          sourceLabel: sound.sourceLabel,
          noiseRadiusScale: firearms.noiseFactorFor(firearm),
        });
        if (sound.bodyEvent !== undefined) {
          playPlayerSound(sound.bodyEvent, time, { sourceLabel: sound.sourceLabel });
        }
      },
      onSound: (event, position, time) =>
        position ? playWorldSound(event, position, time) : playPlayerSound(event, time),
    });

  let firearms = makeFirearms();
  let firearmAttachments = new FirearmAttachmentHandling(inventory, queue, feet);

  const makeMagazines = () =>
    new MagazineHandling(inventory, queue, {
      feet,
      reloadFactor: () =>
        firearmsSkillEffects(character, currentFirearmsCombatTuning()).reloadFactor *
        sim.body.pain.effects.handlingSlowdown,
      onSound: (event, time) => playPlayerSound(event, time),
    });

  let magazines = makeMagazines();
  let tickLights: (elapsed: ReturnType<typeof gameSecondsOver>) => void;
  const makeSurvival = () =>
    new Survival(sim, inventory, queue, {
      scheduleLights: (tick) => {
        tickLights = tick;
      },
      reach,
      feet: (item) => freshDropTarget(inventory, item, feet()),
      pour: (sourceUid, receiverUid) => pours.pour(sourceUid, receiverUid),
      notice: options.notice,
      read: options.onRead,
      readingLight: () => readingLight(),
      consumed: options.onConsumed,
      consumableSwapped: options.onConsumableSwapped,
      bookRead: (bookUid) => {
        const item = inventory.itemByUid(bookUid);
        const book = item && registry.items.get(item.type)?.book;
        return Boolean(book?.recipes.every((recipe) => character.knownRecipes.has(recipe)));
      },
    });
  let survival = makeSurvival();
  sim.scheduler.register({
    id: 'lights',
    rate: 1,
    maxStep: 30,
    tick: (dt, time) => tickLights(gameSecondsOver(sim.clock, dt, time)),
  });
  sim.scheduler.register({
    id: 'heat',
    rate: 1,
    tick: () => {
      settleFires(inventory);
      inventory.settleProcesses();
    },
  });
  const makeUnpacking = () =>
    new Unpacking(inventory, queue, feet, {
      calendar: () => sim.calendar,
      opened: (type) => options.onOpened?.(type),
      unpacked: (type) => options.onUnpacked?.(type),
    });
  let unpacking = makeUnpacking();
  const makeSharpening = () =>
    new Sharpening(inventory, queue, {
      character,
      reach: () => reach(),
      clockRatio: sim.clock.ratio,
    });
  let sharpening = makeSharpening();
  /** A player's finished vehicle work moves its part, laying what that disturbs. */
  const transferVehiclePart = (request: VehicleTransfer): string | undefined => {
    const context = options.terrainDestruction;
    if (!context) {
      return inventory.vehicleTransfer(request);
    }
    return completeVehiclePart(
      {
        terrain: context.terrain,
        supply: commandSupply(context.source),
        blockSize: s,
        feet: inventory.dropFeet()!,
        reachable: (pos) => inventory.canReach(pos),
      },
      request,
    );
  };
  const terrainAlone = (x: number, y: number, z: number): boolean =>
    isSolid(x, y, z) && !inventory.entities.isSolid(x, y, z);
  /** The shapes of the jobs on the car being worked, judged again on every step taken beside it. */
  const jobShapes = new KeptGeometry();
  /** A car loses its wheels down onto the ground, and takes one up off it. */
  const settleVehicleJob: SettleJob = (vehicleId, after, ending) =>
    planSettling(
      inventory,
      {
        solid: isSolid,
        floorY: scale.minCy * CHUNK,
        terrain: terrainAlone,
        ground: groundOf(terrainAlone, ground.slopeAt, s),
        slopes: ground.slopeAt,
        loaded: (x, z) => options.vehicleMotion?.columnPublished(toChunk(x), toChunk(z)) ?? true,
        otherBuildOverlaps,
        player: bodyAmongBodies,
        others: standingActorBodies,
        seatedIn: () => playerSeat.occupied?.vehicleId,
      },
      // As a job ends over terrain, the transfer lays things and answers for the room itself.
      { vehicleId, after, blockSize: s, laidByTransfer: ending && options.terrainDestruction !== undefined },
      jobShapes,
    );
  const bindPersonalActions = () => {
    sim.actions.craft = craftActionHooks(inventory, character, reach, {
      feet,
      calendar: () => sim.calendar,
      pieces: {
        removalRefusal: (entity) => removalRefusal(furnitureMover(), entity),
        remove: (entity) => removePiece(entity),
      },
      parts: partHostsBySite({
        slot: housingPartHosts(inventory),
        vehicle: vehiclePartHosts(inventory, transferVehiclePart, settleVehicleJob),
      }),
      rubble: { clear: clearRubbleCell },
      handle: (piece) => handlePiece(piece),
    });
    sim.actions.reading = bookReadingHooks(inventory, character, () => readingLight());
    sim.actions.treatment = playerTreatmentHooks(inventory, sim);
  };
  bindPersonalActions();
  const makeRest = () =>
    new RestController(sim, {
      furniture: (uid) => {
        const entity = entities.byUid(uid);
        const restDef = entity && !entities.useRefusal(entity) && entities.defOf(entity).rest;
        return restDef ? { quality: restDef.quality, sleepable: restDef.sleep === true } : undefined;
      },
      withinReach: (uid) => {
        const entity = entities.byUid(uid);
        return entity !== undefined && inventory.canReachEntity(entity);
      },
      notice: options.notice,
      hasAlarm: () => [...inventory.carriedTree()].some(({ item }) => registry.items.get(item.type)?.alarm === true),
      text,
    });

  let rest = makeRest();
  const {
    sprinting: restoredSprinting,
    firearmReadyWalking: restoredFirearmReadyWalking,
    handlingPausedForKnockout: restoredHandlingPause,
  } = restorePlayerSessionLatches(restoredPlayer);
  let sprinting = restoredSprinting;
  let leanAmount = 0;
  const currentLean = () => leanFrame(leanAmount, Player.lean);
  let firearmReadyWalking = restoredFirearmReadyWalking;
  let snipingAdsUid = restoredPlayer?.snipingAdsUid;
  validateSnipingAdsFirearm(registry, primaryFirearm(), snipingAdsUid);
  /**
   * Effective ADS: the sights are wanted and a held long gun's acquisition has completed. Other
   * firearms aim as soon as they are ready, so acquisition never delays them (`packages/deadvox/DESIGN.md`, "Combat and noise").
   */
  const aimingDownSights = (): boolean => {
    const held = primaryFirearm();
    return held !== undefined && Boolean(controls.aimingDownSights?.()) && firearms.isAdsAcquired(held.uid);
  };
  const soleLiftMetres = (): number =>
    stanceController.value((stance) => wornSoleLiftMetres(registry, inventory.worn, stance));
  /** Knockout drops the body prone, so it sees from the settled prone eye whatever the look last held. */
  const unconsciousEyeMetres = settledEyeMetres(claimed(registry.figures, 'player')!, registry.models, 'prone');
  const playerEyeHeightMetres = (): number =>
    sim.body.unconscious ? unconsciousEyeMetres : (playerEye()[1] - body.pos[1]) * s;
  /** Where the player's figure stands: its body's feet raised by the worn soles. */
  const figureFeet = (): Vec3 => [body.pos[0], body.pos[1] + soleLiftMetres() / s, body.pos[2]];
  /** The sampled input's look at the player tick. */
  const playerLook = (): PlayerLook => {
    const { yaw, pitch } = sampledInput();
    return { yaw, pitch };
  };
  const playerLookDirection = (look: PlayerLook = playerLook()): Vec3 =>
    aimDirection(look.yaw, look.pitch, NEUTRAL_AIM);
  /** Keeps a point riding the player's body out of walls, unless noclip lifts the body's rules. */
  const clearPlayerPoint = (point: Vec3, role: BodyPointRole): Vec3 =>
    debug?.()?.noclip
      ? point
      : clearBodyPoint({
          body,
          point,
          marginBlocks: claimed(registry.figures, 'player')!.clearanceMetres[role] / s,
          isSolid: lineBlocked,
          partial: windowBoxes,
          vehicles: physics.vehicles,
          slopes: ground.slopeAt,
        });
  /**
   * The ground a prone player turned to `yaw` lies along, or nothing while the body is upright, in the air or on ground
   * with no slopes. The body lies from its hips, legs behind and the rest ahead, as wide as it stands. The lie is read
   * from where the box rests, not from the figure's soles, so worn soles raise a lying figure as they do a standing one.
   */
  const playerLie = (yaw: number): GroundLie | undefined => {
    const proneWeight = stanceController.value((stance) => (stance === 'prone' ? 1 : 0));
    if (proneWeight === 0 || !world.ramps.on || !body.onGround) {
      return undefined;
    }
    const { hipHeightMetres } = claimed(registry.figures, 'player')!;
    const lie = groundLie({ isSolid: physicalSolid, slopes: ground.slopeAt }, body.pos, playerHeading(yaw), {
      ahead: (Player.height - hipHeightMetres) / s,
      behind: hipHeightMetres / s,
      halfWidth: Player.halfWidth / s,
    });
    // Level ground is no lie at all, so a body on it is posed exactly as it is with slopes off.
    return lie === LEVEL_LIE
      ? undefined
      : {
          gradient: [lie.gradient[0] * proneWeight, lie.gradient[1] * proneWeight],
          lift: lie.lift * proneWeight,
        };
  };
  /** The eye the simulation aims and picks from; the drawn view's ADS blend never moves it. */
  const playerEye = (look: PlayerLook = playerLook()): Vec3 =>
    clearPlayerPoint(
      playerEyePosition({
        feet: figureFeet(),
        blockSize: s,
        yaw: look.yaw,
        pitch: look.pitch,
        stance: playerStance,
        stancePose: stancePose(),
        stanceValue: (read) => stanceController.value(read),
        lean: currentLean(),
        figure: claimed(registry.figures, 'player')!,
        models: registry.models,
        ads: playerAdsPose(inventory, aimingDownSights(), aim.frame),
        lie: playerLie(look.yaw),
      }),
      'eye',
    );
  let footstepClock = savedFootstepClock;
  let rustleClock = restoredRustleClock;
  /** `packages/deadvox/DESIGN.md`, "Ladders and hatches". */
  const makeLadderHold = (saved?: ConstructorParameters<typeof LadderHold>[0]['restored']) =>
    new LadderHold({
      entities,
      body,
      inventory,
      collides: (at) => terrainHits(at, { ...physics, isSolid }),
      reachBelow: physics.stepHeight,
      reach: Player.reach / s,
      bodyMassKg: Player.bodyMassKg,
      restored: saved,
    });
  let ladderHold = makeLadderHold(restoredPlayer?.ladder);
  const ledge = new LedgeInput({
    tuning: () => Player.ledge,
    blockSize: s,
    stepHeight: physics.stepHeight,
    heights: { standing: Player.height / s, crouching: Player.crouch.bodyHeightMetres / s },
    jumpSpeedMetres: () =>
      modified('movement.jumpSpeed', Player.jump, character, {
        ...Player.jumpEffects,
        maximum: Player.jumpEffects?.maximumMetresPerSimSecond,
      }),
    body: () => body,
    around: () => ({ isSolid, slopes: physics.slopes, vehicles: physics.vehicles, shapeOf: actorSystem.shapeOf }),
    others: () => standingActorBodies(),
    actor: () => ({
      carriedKg: inventory.carriedWeight() / 1000,
      bodyMassKg: Player.bodyMassKg,
      loadPace: loadPace(inventory.carriedWeight(), Player.load),
      injuryPace: sim.body.consequences.movementSpeed,
      speedFactor: modified('movement.climbSpeedFactor', 1, character, Player.ledge.speedEffects),
      effortFactor: modified('movement.climbEffortFactor', 1, character, Player.ledge.effortEffects),
    }),
    handFree: () => {
      const held = inventory.hands[dominantSide(character)];
      // A swing in the air is a hand's work; a held charge is only a gesture, which taking the grip ends.
      const swing = playerCombat.activeMeleeAction;
      return !(
        inventory.hands[offSide(character)] ||
        (held && takesBothHands(registry, held)) ||
        (swing && swing.chargeHeldSimSeconds === undefined) ||
        entities.carrying() ||
        traps.holds(undefined) ||
        queue.busy ||
        firearms.busy ||
        throwCharge.active ||
        castCharge.active
      );
    },
    stamina: () => {
      const { amount, maximum } = sim.body.exertion;
      return { amount, maximum, mayStart: sim.body.canExert() };
    },
    spend: (amount) => sim.body.spendExertion(sim.needs, amount, 'full'),
    crouch: () => {
      stanceController.request('crouch', false);
      return stanceController.transition?.durationSimSeconds ?? 0;
    },
    grip: () => {
      playerCombat.cancelCharge();
      controls.gripTaken?.();
      playLedgeNoise(Player.ledge.noise.grip);
    },
    settle: (route, paid) => {
      playLedgeNoise(Player.ledge.noise.settle);
      practiseClimb({ registry, tuning: Player.ledge, blockSize: s }, character, { ...route, paid });
    },
    refused: (reason) => (options.refusal ?? options.notice)(text.climb.refused[reason]),
  });
  const playLedgeNoise = ({ sound, radiusMetres }: PlayerDef['ledge']['noise']['grip']): void => {
    playPlayerSound(sound, lastPlayerStep, { noiseRadiusMetres: radiusMetres });
  };
  /** Both hands are the climb's while it lasts; otherwise the ladder's hold answers. */
  const handHold: HandHold = {
    moveRefusal: (item, from, to) =>
      ledge.climbing ? text.climb.refused.noHand : ladderHold.moveRefusal(item, from, to),
    liftRefusal: () => (ledge.climbing ? text.climb.refused.noHand : ladderHold.liftRefusal()),
  };
  inventory.handHold = handHold;
  let throwCharge = new ThrowCharge(inventory, ladderHold);
  // A throw held when the ladder takes its hand ends there, so it is never released from the hand on the ladder.
  const refuseThrowForLadder = (): void => {
    const reason = throwCharge.refuseForLadder();
    if (reason) {
      (options.refusal ?? options.notice)(reason);
    }
  };
  let castCharge = new CastCharge(registry, inventory, ladderHold);
  const refuseCastForLadder = (): void => {
    const reason = castCharge.refuseForLadder();
    if (reason) {
      (options.refusal ?? options.notice)(reason);
    }
  };
  const currentIntent = (): MoveIntent => {
    const input = sampledInput();
    return input.active && !input.inputLocked ? input.intent : IDLE;
  };
  const playerMovement = (): PlayerMovement =>
    playerMovementForIntent(movementIntent(sim.body.actionRefusal, currentIntent()), playerStance, sprinting);
  const updateAim = (dt: number, firing: boolean, breathWanted: boolean): void => {
    const firearm = primaryFirearm();
    const tuning = heldFirearmTuning(registry, currentFirearmsCombatTuning(), firearm);
    advanceSessionAim({
      aim,
      firearms,
      tuning,
      skills: character,
      firearmUid: firearm?.uid,
      timeSimSeconds: sim.time,
      dt,
      velocity: body.vel,
      blockSize: s,
      yaw: sampledInput().yaw,
      pitch: sampledInput().pitch,
      aimSway: sim.body.consequences.aimSway * sim.body.pain.effects.aimSway,
      stanceDriftScale: stanceController.value((stance) => tuning.wobbleStanceDriftScale[stance]),
      firing,
      stridePhase: footstepClock.stridePhase,
      breath: {
        wanted: breathWanted,
        stamina: sim.body.exertion.amount,
        windedBelow: sim.body.windedBelow,
        painRatio: sim.body.pain.ratio,
      },
    });
    const cue = aim.breathCue;
    if (cue) {
      playPlayerSound(bodyTuning.sounds.breath[cue]);
    }
  };
  /** `packages/deadvox/DESIGN.md`, "Holding breath": staying still lets breath steady the body. */
  const breathHoldWanted = (intent: MoveIntent, readyGait: boolean): boolean => {
    const heldFirearm = primaryFirearm();
    return (
      readyGait &&
      intent.sprint &&
      heldFirearm !== undefined &&
      firearms.isReady(heldFirearm.uid) &&
      aimingDownSights() &&
      !ladderHold.on &&
      body.onGround &&
      intent.forward === 0 &&
      intent.right === 0 &&
      !intent.jump
    );
  };
  const applyAimViewPitchShift = (): void => {
    const requested = aim.pendingViewPitchShift;
    if (requested !== 0) {
      aim.applyViewPitchShift(requested, controls.adjustPitch?.(requested) ?? 0);
    }
  };
  const updatePlayerSounds = (
    wasGrounded: boolean,
    previousPosition: Vec3,
    time: number,
    landingSpeedMetres: number,
  ) => {
    // The impact that injures, as the free fall that gives it: the feet may since have walked down a step.
    const fallMetres = landingSpeedMetres ** 2 / (2 * Player.gravityMetresPerSimSecondSquared);
    if (!wasGrounded && isHardLanding(fallMetres, senseTuning.footsteps)) {
      playPlayerSound(bodyTuning.sounds.landing, time);
    }
    const travelled =
      wasGrounded && body.onGround
        ? Math.hypot(body.pos[0] - previousPosition[0], body.pos[2] - previousPosition[2]) * s
        : 0;
    const footsteps = advanceFootsteps(
      footstepClock,
      travelled > 0 ? playerMovement() : 'still',
      travelled,
      senseTuning.footsteps,
    );
    footstepClock = footsteps.clock;
    for (let i = 0; i < footsteps.steps; i++) {
      const event = footstepEventAt(body.pos, body, (x, y, z) => world.getBlock(x, y, z), {
        blocks: registry.blocks,
        footstepSounds: registry.footstepSounds,
        family: senseTuning.footsteps.family,
      });
      if (event) {
        playPlayerSound(event, time);
      }
    }
  };
  const lightPlaceAt = ({ pos: [x, y, z], heightMetres }: Parameters<LightPlaceQuery>[0]): LightPlace => {
    const fixed = power?.lampPlace([x, y, z]) ?? { kind: 'dark' };
    if (fixed.kind !== 'dark') {
      return fixed;
    }
    const source = options.terrainDestruction?.source;
    if (!(source && actorReadinessFor(options)(x, z) && columnSupply.furnishedAt(x, z, source))) {
      return { kind: 'unknown' };
    }
    // The sight ray never tests the cell it ends in, so a block put there would pass for a clear view of the place.
    const cell = [x, y + heightMetres / s, z].map(Math.floor) as Vec3;
    const { body: fixture } = fixed;
    const inFixture = fixture && cell.every((value, axis) => value >= fixture.min[axis]! && value < fixture.max[axis]!);
    return isOpaque(...cell) && !inFixture ? { kind: 'unknown' } : fixed;
  };
  /** Answers each place once per sense, so every agent in a pass reads one settled fact. */
  const lightPlaceQuery = (sources: readonly LightSenseSource[]): LightPlaceQuery => {
    const lit = new Set(sources.map(({ pos }) => pos.join()));
    const places = new Map<string, LightPlace>();
    return (place) => {
      if (lit.has(place.pos.join())) {
        return { kind: 'lit' };
      }
      const key = [...place.pos, place.heightMetres].join();
      const known = places.get(key) ?? lightPlaceAt(place);
      places.set(key, known);
      return known;
    };
  };
  const playerSense = () => {
    playerAudio.glassPulses = playerAudio.glassPulses.filter((pulse) => pulse.expiresAt >= sim.time);
    playerAudio.noises = liveNoises(playerAudio.noises, sim.time);
    const { yaw } = sampledInput();
    const eyeHeightMetres = playerEyeHeightMetres();
    const hour = hourOfDay(sim.calendar);
    const lightSources = [
      ...inventoryLightSources(inventory, body.pos, eyeHeightMetres),
      // Operating fixed lamps join the same sense, their switch and producing state already settled by the grid.
      ...(power?.lights() ?? []).flatMap((light) => {
        const source = fixedLightSenseSourceFor(light);
        return source ? [source] : [];
      }),
    ].map((source) => ({ ...source, sunlit: isSunExposedAt(lightSkyPoint(source, s), hour) }));
    const playerLightHeight: Vec3 = [body.pos[0], body.pos[1] + eyeHeightMetres / s, body.pos[2]];
    const [carriedLight] = lightSources.filter((source) => source.carried).sort((a, b) => b.seenFrom - a.seenFrom);
    return {
      pos: [body.pos[0], body.pos[1], body.pos[2]] as Vec3,
      body: sim.dead || debug?.()?.noclip ? undefined : body,
      seated: playerSeat.occupied !== undefined,
      facing: [-Math.sin(yaw), 0, -Math.cos(yaw)] as Vec3,
      movement: playerMovement(),
      stance: playerStance,
      hearingRangeFactors: Object.fromEntries(
        (['walk', 'jog', 'sprint'] as const).map((range) => [
          range,
          stanceController.value((stance) => {
            const movement = playerMovementForIntent(
              movementIntent(sim.body.actionRefusal, currentIntent()),
              stance,
              sprinting,
            );
            const selected = { walk: 'walking', jog: 'jogging', sprint: 'sprinting' }[range];
            return movement === selected
              ? (loweredStanceTuning(senseTuning, stance) ?? senseTuning.standing).hearingRangeScale
              : 0;
          }),
        ]),
      ) as { walk: number; jog: number; sprint: number },
      stanceScales: {
        sightRangeScale: stanceController.value(
          (stance) => (loweredStanceTuning(senseTuning, stance) ?? senseTuning.standing).sightRangeScale,
        ),
      },
      glassPulses: playerAudio.glassPulses.slice(),
      noises: playerAudio.noises,
      lit: carriedLight !== undefined,
      lightSeenFrom: carriedLight?.seenFrom ?? 40,
      eyeHeightMetres,
      chestHeightMetres: playerChestMetres,
      sunlit: isSunExposedAt(playerLightHeight, hour),
      lightSources,
      lightPlace: lightPlaceQuery(lightSources),
      soundSources: power
        ?.heardSounds()
        .map(({ key, pos, radiusMetres, start, attack }) => ({ key, pos, radiusMetres, start, attack })),
    };
  };
  // A spawn batch and its active actor step read the same inputs; outside that step commands read live state.
  let actorTickPlayerSense: ReturnType<typeof playerSense> | undefined;
  const heldItemUids = () => ({
    right: inventory.hands.right?.uid ?? null,
    left: inventory.hands.left?.uid ?? null,
  });
  /** The one body pose a held firearm's shot, strike and ejection are placed from, read at the player tick. */
  const firearmPose = (uid: number): FirearmPoseInput | undefined => {
    if (inventory.hands.right?.uid !== uid && inventory.hands.left?.uid !== uid) {
      return;
    }
    const { yaw, pitch } = sampledInput();
    const look = playerLookPose({
      figure: claimed(registry.figures, 'player')!,
      models: registry.models,
      pitch,
      stance: playerStance,
      stancePose: stancePose(),
      stanceValue: (read) => stanceController.value(read),
      lean: currentLean(),
      ads: playerAdsPose(inventory, aimingDownSights(), aim.frame),
      lying: { lie: playerLie(yaw), yaw },
    });
    return {
      feet: feet(),
      eye: playerEye(),
      stockSeat: look.stockSeats[inventory.hands.right?.uid === uid ? 'right' : 'left'],
      seatFrame: playerHeldSeatFrame(look),
      leanRollRadians: currentLean().rollRadians,
      adsEyes: look.eyes,
      yaw,
      pitch,
      blockSize: s,
    };
  };
  const firearmShotInput = (uid: number, atSimSeconds: number): FirearmShotInput | undefined => {
    const item = inventory.itemByUid(uid);
    const pose = firearmPose(uid);
    if (!(item && pose)) {
      return;
    }
    return {
      ...pose,
      aimFrame: aim.frame,
      aimingDownSights: aimingDownSights(),
      ready: controls.firearmReady ? controls.firearmReady(uid) : firearms.isReady(uid),
      sprinting,
      item,
      seed,
      simTime: atSimSeconds,
    };
  };
  const meleeBlocker = worldMeleeBlocker(world, registry, {
    entities: inventory.entities,
    physical: physicalSolid,
    vehicles: inventory.vehicles,
    blockSize: s,
  });
  /**
   * A pane has its own strike sound; other blows use their material's sound for whether the blow recorded damage.
   */
  const worldSoundFor = (sound: boolean): ((event: SoundId, position: Vec3) => void) =>
    sound ? playNoisyWorldSound : () => undefined;
  const blowSound = (sounds: BlowSounds, recordedDamage: boolean): SoundId =>
    recordedDamage ? sounds.damage : sounds.noDamage;
  const bashPieceSound = (target: BlockEntity, outcome: BashOutcome, sound: boolean): void => {
    if (sound) {
      playNoisyWorldSound(
        blowSound(registry.furnitureMaterials.get(entities.defOf(target).material)!.blowSounds, outcome !== 'resisted'),
        boxCentre(target.pos, target.size),
      );
    }
  };
  const bashPiece = (
    target: BlockEntity | undefined,
    blow: Blow,
    part?: FurniturePart,
    sound = true,
  ): BashOutcome | undefined => {
    if (target && blowLandsOnPane(entities, target, part)) {
      const position = boxCentre(target.pos, target.size);
      return strikeWindowPane(
        {
          entities,
          sound: worldSoundFor(sound),
          emitItem: (type, count) => {
            const alongX = target.facing === 'n' || target.facing === 's';
            const normal = alongX ? 2 : 0;
            const floor: Vec3 = [...position];
            floor[1] = target.pos[1];
            floor[normal] = target.pos[normal] - 1;
            placeActorDrop(inventory.create(type, count), floor);
          },
        },
        target,
        { force: blow.strength, continuation: 0 },
        position,
      );
    }
    return target && settlePiece(target, entities.bash(target, blow), sound);
  };
  const settlePiece = (
    target: BlockEntity,
    outcome: BashOutcome | undefined,
    sound: boolean,
  ): BashOutcome | undefined => {
    if (!outcome) {
      return undefined;
    }
    bashPieceSound(target, outcome, sound);
    if (outcome === 'ruined') {
      for (const piece of ruinFurniture(furnitureMover(), target) ?? []) {
        forgetPiece(piece);
      }
    }
    return outcome;
  };
  /** A powered device's shock. Power is asked at each blow, never kept with the run. */
  const poweredShock = (piece: BlockEntity) => {
    const id = registry.furniture.get(piece.type)!.power?.device;
    const device = id === undefined ? undefined : registry.powerDevices.get(id);
    return device?.kind === 'consumer' && power?.control(piece)?.supply === 'powered' ? device.shock : undefined;
  };
  /** The shock a blow on `target`, or the player's hands on it, takes from a powered device in its fence run. */
  const fenceShock = (target: BlockEntity) =>
    fenceRun(entities, target)
      .map(poweredShock)
      .find((shock) => shock !== undefined);
  /** A live fence's shock to the player, on either arm. */
  const shockPlayer = (shock: NonNullable<ReturnType<typeof fenceShock>>, effects: HitEffects = {}): void => {
    const arm = sim.rng(`fence-shock-arm:${sim.time}`).next() < 0.5 ? 'leftArm' : 'rightArm';
    sim.hit(shock.damage, text.causes.fence, arm, { ...effects, kind: shock.kind });
  };
  /**
   * The player takes hold of a piece to repair, move or take it apart, which a live one shocks once. Returns why they
   * can't go on: the shock killed them or knocked them out.
   */
  const handlePiece = (piece: BlockEntity): string | undefined => {
    const shock = fenceShock(piece);
    if (!shock) {
      return undefined;
    }
    playNoisyWorldSound(shock.sound, boxCentre(piece.pos, piece.size));
    // An interrupt would pause the very job taken up, and Continue would shock again, without end.
    shockPlayer(shock, { interrupts: false });
    return sim.dead?.cause ?? sim.body.actionRefusal;
  };
  /**
   * A direct blow on a piece, the player's strike or an actor's bash: its damage, then apart from it a shove of the
   * piece the damage left standing (`packages/deadvox/DESIGN.md`, "A blow shoves"), and a live fence's shock to the
   * striker. Blasts and tearing have no striker to shove away from or shock, so they stay with `bashPiece`.
   */
  const strikeStandingPiece = (target: BlockEntity, blow: Blow, striker: Body): ObstacleBlow | undefined => {
    // Asked before the blow lands, so the blow that breaks the run is punished too.
    const shock = fenceShock(target);
    const outcome = bashPiece(target, blow);
    if (!outcome) {
      return undefined;
    }
    const shoved = entities.byUid(target.uid) === target && shoveFurniture(furnitureMover(), target, blow, striker);
    if (!shock) {
      return { outcome, shoved };
    }
    playNoisyWorldSound(shock.sound, boxCentre(target.pos, target.size));
    if (striker !== body) {
      return { outcome, shoved, harm: { damage: shock.damage, kind: shock.kind } };
    }
    shockPlayer(shock);
    return { outcome, shoved };
  };
  /** A climber a piece can't bear tears it off: the load decides it, so it ruins with no blow, as loud as one. */
  const tearPiece = (piece: BlockEntity): void => {
    settlePiece(piece, entities.ruin(piece), true);
  };
  /** Lands one blow on a terrain cell; undefined when nothing there takes it. */
  const applyTerrainStrike = (
    cell: Vec3,
    blow: CrowdBlow,
    origin: StrikeOrigin,
    { sound = true }: { readonly sound?: boolean } = {},
  ): TerrainStrikeResult | undefined => {
    const context = options.terrainDestruction;
    if (!context) {
      return undefined;
    }
    const block = registry.blocks[context.terrain.getBlock(...cell)];
    const result = strikeTerrain(
      {
        terrain: context.terrain,
        project: () => commandSupply(context.source),
        takenIn: (cx, cz) => commandColumnTakenIn(context.source, cx, cz),
        mover: furnitureMover(),
        obstructed: (x, y, z) => vehicleOccupancy.isSolid(x, y, z),
      },
      cell,
      blow,
      origin,
    );
    if (!result) {
      return undefined;
    }
    if (result.cause === 'canopy') {
      return result;
    }
    if (result.outcome === 'broken') {
      options.onTerrainEdited?.(result.edited, 'terrainDamage');
    }
    for (const destroyed of result.destroyed) {
      forgetPiece(destroyed);
    }
    if (block?.solid && sound) {
      playNoisyWorldSound(
        blowSound(registry.blockMaterials.get(block.material)!.blowSounds, result.recordedDamage),
        boxCentre(cell, [1, 1, 1]),
      );
    }
    return result;
  };
  /** The player's terrain blow, or a blast's; only the player hears why a trunk holding canopy refuses it. */
  const strikeTerrainCell = (
    cell: Vec3,
    blow: Blow,
    origin: StrikeOrigin,
    { sound = true, refusal = true }: { readonly sound?: boolean; readonly refusal?: boolean } = {},
  ): boolean => {
    const result = applyTerrainStrike(cell, blow, origin, { sound });
    if (refusal && result?.cause === 'canopy') {
      (options.refusal ?? options.notice)(coreMessage(registry, 'trunkHoldsCanopy'));
    }
    return result !== undefined;
  };
  /** The first solid, non-rubble terrain cell touching an actor's obstacle probe. */
  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: The body-volume scan must examine every cell on three axes.
  const terrainCellTouching = (probe: Body): Vec3 | undefined => {
    const context = options.terrainDestruction;
    if (!context) {
      return undefined;
    }
    const halfDepth = probe.halfDepth ?? probe.halfWidth;
    for (let x = Math.floor(probe.pos[0] - probe.halfWidth); x <= Math.floor(probe.pos[0] + probe.halfWidth); x++) {
      for (let y = Math.floor(probe.pos[1]); y <= Math.floor(probe.pos[1] + probe.height); y++) {
        for (let z = Math.floor(probe.pos[2] - halfDepth); z <= Math.floor(probe.pos[2] + halfDepth); z++) {
          const cell: Vec3 = [x, y, z];
          const block = registry.blocks[context.terrain.getBlock(...cell)];
          if (block?.solid && !standingRubble(world, registry, cell) && boxIntersectsBody(cell, [1, 1, 1], probe)) {
            return cell;
          }
        }
      }
    }
    return undefined;
  };
  inventory.buried = () => body.buried !== undefined;
  /** Whether burial holds the player still and suffocates them: noclip lifts the body's rules, this one too. */
  const pinned = (): boolean => body.buried !== undefined && !debug?.()?.noclip;
  /**
   * Ends the player's burial as the blocks that hold them go, and on noclip also once they are clear of those blocks,
   * however they got there, so that neither turning noclip off nor a save finds them held by blocks they have left.
   */
  const settleBurial = (): void => {
    if (
      refreshBurial(body, collapseSolid) &&
      debug?.()?.noclip &&
      !body.buried!.some((cell) => boxIntersectsBody(cell, [1, 1, 1], body))
    ) {
      body.buried = undefined;
    }
  };
  /** Flies the player for one noclip step and settles their burial where it left them, so that they are free at once. */
  const flyNoclip = (flight: Omit<DebugNoclipStep, 'body' | 'scale'>): void => {
    debug?.()?.stepNoclip({ body, scale, ...flight });
    settleBurial();
  };
  const collapseSolid = (x: number, y: number, z: number): boolean =>
    (options.terrainDestruction
      ? registry.blocks[options.terrainDestruction.terrain.getBlock(x, y, z)]!.solid
      : physicalSolid(x, y, z)) ||
    entities.isSolid(x, y, z) ||
    vehicleOccupancy.isSolid(x, y, z);
  /**
   * A crushed body that is neither pushed out nor buried: an actor the blow killed, or the player's body in a seat, which
   * the build it rides in holds where the seat is.
   */
  const staysPut = (victim: Body, actorId: EntityId | undefined): boolean =>
    (actorId !== undefined && !actorSystem.store.get(actorId)) ||
    (victim === body && playerSeat.occupied !== undefined);
  const crushBodies = (path: Vec3, pathSize: Vec3, landing: Vec3, size: Vec3): void => {
    const tuning = claimed(registry.supportTuning, 'support');
    if (!tuning) {
      throw new Error('A collapse needs support tuning');
    }
    const victims = [...actorSystem.store.entries()];
    const bodies = [body, ...victims.map(([, actor]) => actor.body)];
    for (const victim of bodies.filter((candidate) => boxIntersectsBody(path, pathSize, candidate))) {
      const actor = victims.find(([, candidate]) => candidate.body === victim);
      if (actor) {
        actorSystem.injureVitals(actor[0], tuning.crushDamage, 'crush');
      } else {
        sim.hit(tuning.crushDamage, tuning.crushCause, 'torso', { kind: 'crush' });
      }
      if (staysPut(victim, actor?.[0])) {
        continue;
      }
      const exit =
        !victim.buried &&
        reachableCollapseExit({
          body: victim,
          path,
          size: pathSize,
          solid: collapseSolid,
          others: bodies.filter((other) => other !== victim),
          stride: tuning.pushStepMetres / s,
          budget: tuning.pushSearchCells,
        });
      if (exit) {
        victim.pos = exit;
        victim.vel = [0, 0, 0];
        continue;
      }
      victim.pos[1] = Math.min(victim.pos[1], landing[1]);
      victim.buried = [...(victim.buried ?? []), ...collapseBlockingCells(landing, size)];
      victim.vel = [0, 0, 0];
    }
  };
  const igniteTerrainCell = (cell: Vec3, strength: number): boolean => {
    const context = options.terrainDestruction;
    if (!context) {
      return false;
    }
    const supply = commandSupply(context.source);
    supply.readColumn(toChunk(cell[0]), toChunk(cell[2]));
    let ignited = false;
    supply.publish(
      supply.revision,
      (cx, cz) => context.terrain.ensureColumn(cx, cz),
      () => {
        ignited = world.fire.ignite(context.terrain, registry, cell, strength);
      },
    );
    return ignited;
  };
  sim.scheduler.register({
    id: 'fire',
    rate: PHYSICS_RATE,
    enabled: () => world.fire.burning,
    tick: (dt, time) => {
      const context = options.terrainDestruction;
      const tuning = claimed(registry.fireTuning, 'fire');
      if (!(context && tuning)) {
        throw new Error('A fire needs terrain destruction and fire tuning');
      }
      const result = world.fire.tick(
        context.terrain,
        registry,
        gameSecondsOver(sim.clock, dt, time),
        tuning.cellsPerTick,
      );
      if (result.edited.length > 0) {
        options.onTerrainEdited?.(result.edited, 'fire');
      }
    },
  });
  /** Runs the saved support cascade up to its per-tick cap; the rest continues next tick. */
  const cascadeTick = (): void => {
    const context = options.terrainDestruction;
    const tuning = claimed(registry.supportTuning, 'support');
    if (!(context && tuning)) {
      throw new Error('A support cascade needs a terrain destruction owner and support tuning');
    }
    const result = cascadeSupport(
      {
        terrain: context.terrain,
        project: () => commandSupply(context.source),
        mover: furnitureMover(),
        obstructed: (x, y, z) => vehicleOccupancy.isSolid(x, y, z),
      },
      tuning.cascadeCellsPerTick,
    );
    if (result.edited.length > 0) {
      options.onTerrainEdited?.(result.edited, 'supportCascade');
    }
    for (const destroyed of result.destroyed) {
      forgetPiece(destroyed);
    }
  };
  sim.scheduler.register({
    id: 'support',
    rate: PHYSICS_RATE,
    enabled: () => world.support.cascading,
    tick: cascadeTick,
  });
  /** Entity contact takes precedence over a terrain blow. */
  const strikePiece = (origin: Vec3, direction: Vec3, weapon: MeleeWeapon): boolean => {
    const reachBlocks = (PLAYER_ARM_REACH_M + weapon.reach) / s;
    const picked = pickFurnitureHit({
      entities,
      origin,
      direction,
      maxDistance: reachBlocks,
      blockSize: s,
      isSolid: rayCells,
    });
    const blow: Blow = { strength: weapon.impulse, kind: weapon.type };
    if (picked?.entity.window) {
      return bashPiece(picked.entity, blow, picked.part) !== undefined;
    }
    const hit = raycast(origin, direction, reachBlocks, meleeRayCells(weapon.motion));
    const piece = hit && entities.at(...hit.block);
    if (piece && entities.isSolid(...hit.block)) {
      return strikeStandingPiece(piece, blow, body) !== undefined;
    }
    return hit ? strikeTerrainCell(hit.block, blow, 'work') : false;
  };
  /** Records authored start damage on a cell, admitted like a strike's retained damage: the column's supply is
   * read and published before the damage lands, so the damaged world survives streaming and saves. */
  const damageTerrainCell = (cell: Vec3, damage: number): void => {
    const context = options.terrainDestruction;
    if (!context) {
      throw new Error('Start damaged a cell with no terrain destruction owner');
    }
    const supply = commandSupply(context.source);
    const ensure = (cx: number, cz: number): void => context.terrain.ensureColumn(cx, cz);
    supply.readColumn(toChunk(cell[0]), toChunk(cell[2]));
    supply.publish(supply.revision, ensure, () => {
      world.blockDamage.record(context.terrain, registry, cell, damage);
    });
  };
  const actorReady = actorReadinessFor(options);
  const traps = new BearTraps(inventory);
  const turrets = new Turrets(inventory.entities);
  const standingEnemy = (id: EntityId): Body | undefined => {
    const actor = actorStore.get(id);
    return actor && !actor.incapacitated ? actor.body : undefined;
  };
  const stepTurrets = (dt: number, time: number): void => {
    const shots = turrets.step(dt, {
      nowSimSeconds: time,
      blockSize: s,
      player: body,
      ready: ({ pos }) => actorReady(pos[0] + 0.5, pos[2] + 0.5),
      powered: (piece) => power?.control(piece)?.supply === 'powered',
      enemies: () =>
        [...actorStore.entries()]
          .filter(([, actor]) => !actor.incapacitated)
          .map(([id, actor]) => [id, actor.body] as const),
      enemy: standingEnemy,
      sight: (from, id, look) => actorSystem.sightLine(from, id, look),
      fire: ({ from, rangeBlocks, kind, ...line }) =>
        actorSystem.fireBeam({ ...line, origin: from, damageKind: kind, rangeMetres: rangeBlocks * s }),
    });
    const metres = (point: Vec3): Vec3 => [point[0] * s, point[1] * s, point[2] * s];
    for (const { entityUid, from, to, beam } of shots) {
      playNoisyWorldSound(beam.sound, from);
      options.onTurretShot?.({ entityUid, from: metres(from), to: metres(to), color: beam.color });
    }
  };
  const placeActorDrop = (item: Item, pos: Vec3): 'placed' | 'discarded' => {
    const landed = freshDropTarget(inventory, item, pos);
    if (!landed) {
      return 'discarded';
    }
    inventory.settleStanding();
    if (inventory.planAdd(item, landed).ok) {
      inventory.add(item, landed);
      return 'placed';
    }
    if (!actorReady(pos[0], pos[2])) {
      return 'discarded';
    }
    const landings = dropSpots(pos).flatMap((spot) => {
      const floor = inventory.landing(spot);
      return floor ? [floor] : [];
    });
    for (const cell of spreadActorDrop(inventory, physicalSolid, pos, landings)) {
      const target = { kind: 'pile' as const, pos: cell };
      if (inventory.planAdd(item, target).ok) {
        inventory.add(item, target);
        return 'placed';
      }
    }
    return 'discarded';
  };
  const liquid: LiquidAt = (x, y, z) => {
    const id = world.getBlock(x, y, z);
    return typeof id === 'number' ? registry.blocks[id]?.liquid : undefined;
  };
  const enterGround = (cell: Vec3, actor?: EntityId): void => {
    if (!actorReady(cell[0], cell[2]) || (actor === undefined && sim.dead)) {
      return;
    }
    const { damage, kind, cause, crunch } = bodyTuning.sharpGround;
    const roll = sharpGroundContact({
      inventory,
      tuning: bodyTuning,
      cell,
      seed: sim.seed,
      entry: playerAudio.noiseId + 1,
      actor,
      crunch: (position) => {
        const pulse: GlassPulse = {
          ...makeNoise(position, registry.sounds.get(crunch)!.noise.radiusMetres, sim.time),
          emitter: actor ?? null,
          group: actor === undefined ? null : (actorSystem.store.get(actor)?.agent?.hordeId ?? null),
          quietUntilSimSeconds: sim.time + bodyTuning.sharpGround.quietSimSeconds,
        };
        playerAudio.glassPulses.push(pulse);
        emitNoise(crunch, sim.time, pulse);
        admitSound(crunch, position, sim.time, {
          player: false,
          glassPulse: pulse,
          listenerRelative: actor === undefined,
        });
      },
    });
    if (roll === undefined) {
      return;
    }
    if (actor === undefined) {
      sim.hit(damage, cause, soleLeg(roll), { kind, touch: 'sole' });
    } else {
      actorSystem.cutFoot(actor, damage, kind, roll);
    }
  };
  const actorSystem = new ActorSystem({
    liquid,
    attributes: registry.attributes,
    inventory,
    rayCells,
    meleeClasses: registry.meleeClasses,
    damageKinds: registry.damageKinds,
    siteSpills: options.siteSpills ?? [],
    spillSupported: (spill) => onOriginalFloor(spill, world, registry),
    activeActorRadiusMetres: siteGenerationOf(registry).activeActorRadiusMetres,
    actorFigureFiles,
    store: actorStore,
    restrained: (id) => traps.holds(id),
    seed: sim.seed,
    isLoaded: actorReady,
    terrainFloor: options.terrainFloor,
    heightRange: [scale.minCy * CHUNK, (scale.maxCy + 1) * CHUNK],
    isSolid: physicalSolid,
    bodySolid: isSolid,
    solidBricks: solidBricksFor(world, registry, inventory, s),
    isOpaque,
    sightCells: slopeRays(isOpaque, ground),
    isSoundBlocking: worldSoundBlocking(world, registry, {
      entities: inventory.entities,
      physical: physicalSolid,
      vehicles: inventory.vehicles,
      blockSize: s,
    }),
    meleeBlocker,
    bashObstacle: (ahead, blow, striker) => {
      const piece = entities.pieceTouching(ahead);
      if (piece) {
        return strikeStandingPiece(piece, blow, striker);
      }
      const cell = terrainCellTouching(ahead);
      if (!cell) {
        return;
      }
      const outcome = applyTerrainStrike(cell, blow, 'force')?.outcome;
      // A refused terrain break leaves the obstacle intact without a landed blow, so the actor keeps looking for a way.
      return outcome === undefined || outcome === 'refused' ? undefined : { outcome, shoved: false };
    },
    strikePiece: (cell, blow, striker) => {
      const piece = entities.at(...cell);
      return piece && strikeStandingPiece(piece, blow, striker);
    },
    strikeLeg: (cell, blow, together) => {
      // The horde remembers a cell; only what stands in it now says whether it is still a leg.
      const at = world.getBlock(...cell);
      if (at === NOT_LOADED || !registry.blocks[at]?.siegeLeg) {
        return;
      }
      const outcome = applyTerrainStrike(cell, { ...blow, together }, 'force')?.outcome;
      return outcome === undefined || outcome === 'refused' ? undefined : { outcome, shoved: false };
    },
    legTerrain: {
      kind: (cell) => {
        const id = world.getBlock(...cell);
        const block = id === NOT_LOADED ? undefined : registry.blocks[id];
        if (!block) {
          return;
        }
        if (block.siegeLeg) {
          return 'leg';
        }
        return block.solid && !standingRubble(world, registry, cell) ? 'footing' : 'other';
      },
      damage: (cell) => world.blockDamage.get(cell)?.damage ?? 0,
      mayHoldLeg: chunkLegs(world, registry),
    },
    bashableAhead: (ahead) => entities.pieceTouching(ahead) !== undefined || terrainCellTouching(ahead) !== undefined,
    standingChanges: {
      mark: () => entities.standing,
      changesSince: (mark) => entities.standingChangesSince(mark),
    },
    watchChunks: (changed) => world.watchChunks(changed),
    vehicleObstruction: vehicleOccupancy,
    blockSize: s,
    physics,
    tuning: senseTuning,
    player: () => actorTickPlayerSense ?? playerSense(),
    dayPhase: () => dayPhaseAt(dayCycle, sim.calendar),
    isSunExposedAt: (position) => isSunExposedAt(position, hourOfDay(sim.calendar)),
    hurtPlayer: ({ damage: amount, hitRegions, attacker, kind, guardable }) => {
      if (sim.dead) {
        return;
      }
      const source = actorStore.get(attacker);
      const dealt = source ? modified('attack.damage', amount, source) : amount;
      const damage = guardable ? blockedDamage(dealt, attacker) : dealt;
      if (damage <= 0) {
        return;
      }
      playerCombat.cancelCharge();
      applyActorPlayerHit(sim, {
        damage,
        cause: source?.type.cause ?? text.causes.actor,
        regionRoll: sim.rng(`player-hit-region:${attacker}:${sim.time}`).next(),
        hitRegions,
        kind,
      });
    },
    onAcidPlayerHit: (hit) => {
      playerCombat.cancelCharge();
      applyActorPlayerHit(sim, hit);
    },
    onPlayerExposure: (contact) => sim.expose(contact),
    onPlayerLeaveExposure: (source) => sim.leaveExposure(source),
    onAcidImpact: (position, type) => options.onAcidImpact?.(position, type),
    onAcidGroundImpact: (impact) => options.onAcidGroundImpact?.(impact),
    onCastShotEnd: (end) => options.onCastShotEnd?.(end),
    onSound: (event, position, actor, playerMelee) => {
      if (playerMelee) {
        playWorldSound(event, position, sim.time, {
          listenerRelative: true,
          sourceLabel: 'player melee',
          ...(actor ? { body: actorBody(actor) } : {}),
        });
        return;
      }
      playWorldSound(
        event,
        position,
        sim.time,
        actor
          ? {
              body: actorBody(actor),
              ...(actor.type.soundPitchMultiplier === undefined
                ? {}
                : { soundPitchMultiplier: actor.type.soundPitchMultiplier }),
            }
          : {},
      );
    },
    onGroundEntry: enterGround,
    onFootstep: (position, id, actor) => {
      const family = actor.type.footstepSound;
      if (family === undefined) {
        return;
      }
      const event = footstepEventAt(position, actor.body, (x, y, z) => world.getBlock(x, y, z), {
        blocks: registry.blocks,
        footstepSounds: registry.footstepSounds,
        family,
      });
      if (!event) {
        return;
      }
      playWorldSound(event, position, sim.time, {
        sourceLabel: `${actor.type.name.toLowerCase()} #${id}${actor.agent ? ` · ${actor.agent.mode}` : ''}`,
        body: actorBody(actor),
      });
    },
    onWound: (id, actor, hit, damage) => options.actorEffects?.onWound?.(id, actor, hit, damage),
    onSever: (id, actor, part, hit) => {
      const item = severedItem(actor.type.severedItems, bodySkeleton(actorBody(actor)), actor.severed, part);
      if (item !== undefined) {
        const pos: Vec3 = [Math.floor(actor.body.pos[0]), Math.floor(actor.body.pos[1]), Math.floor(actor.body.pos[2])];
        placeActorDrop(inventory.create(item), pos);
      }
      options.actorEffects?.onSever?.(id, actor, part, hit);
    },
    onCarve: (id, actor, cells, hit) => options.actorEffects?.onCarve?.(id, actor, cells, hit),
    onIncapacitated: (id, actor) => options.actorEffects?.onIncapacitated?.(id, actor),
    ...(options.actorEffects?.onMeleeResult ? { onMeleeResult: options.actorEffects.onMeleeResult } : {}),
    ...(options.actorEffects?.onMeleeContact ? { onMeleeContact: options.actorEffects.onMeleeContact } : {}),
    onDeath: (id, actor) => {
      const table = actor.type.loot;
      if (table) {
        const pos: Vec3 = [Math.floor(actor.body.pos[0]), Math.floor(actor.body.pos[1]), Math.floor(actor.body.pos[2])];
        for (const drop of rollLoot(registry, corpseLootPoint(table, id, pos), sim.rng(`actor-loot:${id}`))) {
          placeActorDrop(inventory.createRolled(drop), pos);
        }
      }
      options.actorEffects?.onDeath?.(id, actor);
    },
  });
  inventory.actorItems = () => actorSystem.itemOwners();
  inventory.downedBodyProxy = (actor) => actorSystem.searchBody(actor);
  inventory.actorById = (id) => actorSystem.store.get(id);
  inventory.deadBodyProxy = (record) => actorSystem.deadBodySearch(record);
  const makePlayerCombat = () =>
    new PlayerCombat(
      {
        playPlayerMeleeSwing: (origin, weapon) => actorSystem.playPlayerMeleeSwing(origin, weapon),
        resolvePlayerMelee: (origin, direction, weapon, { isFist }) => {
          const picked = pickFurnitureHit({
            entities,
            origin,
            direction,
            maxDistance: (PLAYER_ARM_REACH_M + weapon.reach) / s,
            blockSize: s,
            isSolid: rayCells,
          });
          const stopAt = picked?.entity.window ? picked.distanceBlocks : Number.POSITIVE_INFINITY;
          return (
            actorSystem.resolvePlayerMelee(origin, direction, weapon, { isFist, stopAtBlocks: stopAt }) ||
            strikePiece(origin, direction, weapon)
          );
        },
      },
      character,
      {
        onWeaponHit: (uid) => wearMeleeWeaponOnHit(inventory, uid),
        onLandedHit: () => {
          if (meleeSkillId !== undefined) {
            const training = skillActivityPractice(registry, meleeSkillId, 'hit');
            character.awardPractice(meleeSkillId, training.practice, training.tier);
          }
        },
        onCompletedSwing: (isFist) => options.onCompletedSwing?.(isFist),
        payChargeStamina: (wanted) => {
          const paid = sim.body.spendExertion(sim.needs, wanted, 'partial');
          return paid;
        },
      },
    );
  let playerCombat = makePlayerCombat();
  let lastActorStep = 0;
  let lastBackgroundStep = 0;
  let backgroundSliceIndex = 0;
  let lastPlayerStep = 0;
  let playerTick = 0;
  let playerInput: PlayerInputSample | undefined;
  /** The last tick's jump binding, for a driver that gives no edges of its own. */
  let jumpWasHeld = false;
  const jumpGesture = (intent: MoveIntent): JumpGesture => {
    const held = intent.jump;
    const gesture = {
      held,
      pressed: intent.jumpPressed ?? (held && !jumpWasHeld),
      released: intent.jumpReleased ?? (!held && jumpWasHeld),
      cancelled: intent.jumpCancelled ?? false,
    };
    jumpWasHeld = held;
    return gesture;
  };
  const ledgeStanding = (look: { yaw: number; pitch: number }, freeLooking: boolean): LedgeStanding => ({
    yaw: look.yaw,
    pitch: look.pitch,
    stance: playerStance,
    mayClimb: !(freeLooking || stanceController.transition),
  });
  const sampledInput = (): PlayerInputSample =>
    playerInput ?? {
      active: controls.active(),
      inputLocked: compression.locksInput,
      intent: controls.intent(),
      yaw: controls.yaw(),
      pitch: controls.pitch(),
      walking: controls.walking(),
      descending: controls.descending(),
      worldReady: false,
    };
  const dispatchPlayerActions = (moving: boolean, intent: MoveIntent): void => {
    // On a ladder, a hand that holds it, or an item that needs it too, refuses its use.
    const dominantRefusal = ladderHold.refusal(dominantSide(character));
    const dominantFree = moving && dominantRefusal === undefined;
    controls.heldDominantUse?.(
      sim.time,
      dominantFree && Boolean(intent.useDominant),
      dominantFree && Boolean(intent.useDominantHeld),
    );
    if (!moving) {
      return;
    }
    const use = (refusal: string | undefined, act: (() => void) | undefined): void => {
      if (refusal) {
        (options.refusal ?? options.notice)(refusal);
      } else {
        act?.();
      }
    };
    if (intent.useDominant) {
      use(dominantRefusal, controls.useDominant);
    }
    if (intent.useOff) {
      playerCombat.cancelCharge();
      use(ladderHold.refusal(offSide(character)), controls.useOff);
    }
  };
  /**
   * Where an explosive goes off, in blocks: its support face, its pile, its dead body or waiting kit, its standing
   * furniture, its vehicle part's place, or the player carrying it or its piece.
   */
  const detonationPoint = (item: Item): Vec3 | undefined => {
    let location = inventory.locate(item);
    while (location?.kind === 'pocket' || location?.kind === 'slot' || location?.kind === 'work') {
      location = inventory.locate(location.owner);
    }
    return location && rootDetonationPoint(location);
  };
  /** A point of a vehicle's own frame, in blocks, wherever the vehicle is. */
  const vehiclePoint = (vehicleId: number, at: Vec3): Vec3 =>
    applyPose(buildFramePose(inventory.vehicles, s, vehicleId), at).map((value) => value / s) as Vec3;
  const rootDetonationPoint = (location: Location): Vec3 | undefined => {
    switch (location.kind) {
      case 'face': {
        const position = inventory.resolveFace(location.mounted.anchor);
        return position?.point.map((value, axis) => value + position.normal[axis]! * 1e-6) as Vec3 | undefined;
      }
      case 'buried':
      case 'pendingPile':
        return location.cell.map((value) => value + 0.5) as Vec3;
      case 'bodyWorn':
      case 'bodyCarry':
        return bodyCentre(inventory.deadBodies.get(location.bodyId)!.body);
      case 'pile': {
        const [x, y, z] = location.pile.pos;
        return [x + 0.5, y + 0.25, z + 0.5];
      }
      case 'vehicle': {
        const fitting = inventory.vehicles
          .get(location.vehicleId)!
          .fittings.find(({ id }) => id === location.fittingId);
        return vehiclePoint(location.vehicleId, fitting!.at);
      }
      case 'vehicleWork': {
        // What a vehicle job holds is at the site it works on, fitted there or not.
        const { site } = inventory.vehicles.get(location.vehicleId)!.work!.work as {
          site: Extract<PartJobSite, { kind: 'vehicle' }>;
        };
        return vehiclePoint(location.vehicleId, site.target.at);
      }
      case 'furniture':
      case 'pieceWork':
      case 'housing':
      case 'cable': {
        const [x, y, z] = location.entity.pos;
        return location.entity.carried ? bodyCentre(body) : [x + 0.5, y + 0.5, z + 0.5];
      }
      default:
        return bodyCentre(body);
    }
  };
  const explosiveTerrainTargets = (
    at: Vec3,
    spec: ExplosiveSpec,
    directions: readonly Vec3[],
    support?: FacePosition,
  ) => {
    const leaves = new Set<BlockEntity>();
    if (support?.piece && entities.breachable(support.piece)) {
      leaves.add(support.piece);
    }
    const material = blastMaterialTargets({
      origin: at,
      blast: spec.blast,
      blockSize: s,
      isTerrain: apertureTerrain,
      pieces: [...entities.all].map((piece) => ({ piece, centre: boxCentre(piece.pos, piece.size) })),
      pieceVisible: (piece) =>
        inSight(at, boxCentre(piece.pos, piece.size), (x, y, z) =>
          entities.at(x, y, z) === piece ? false : physicalSolid(x, y, z),
        ),
      piecesInCell: (cell) => {
        const pieces = solidPiecesInCell(cell, entities, s);
        for (const piece of pieces) {
          if (entities.breachable(piece)) {
            leaves.add(piece);
          }
        }
        return pieces;
      },
      ...(support ? { support } : {}),
    });
    const fragments = directions.flatMap((direction) => {
      const hit = raycast(at, direction, spec.fragments.rangeMetres / s, apertureRay);
      return hit ? [{ cell: hit.block, blow: { strength: spec.fragments.damage, kind: 'fragment' } }] : [];
    });
    return { cells: [...material.cells, ...fragments], pieces: material.pieces, leaves };
  };
  const strikeExplosivePiece = (
    { piece, blow }: { piece: BlockEntity; blow: Readonly<Blow> },
    leaves: ReadonlySet<BlockEntity>,
    sound: boolean,
  ): BashOutcome | undefined => {
    if (entities.byUid(piece.uid) !== piece) {
      return undefined;
    }
    return leaves.has(piece)
      ? settlePiece(piece, entities.bash(piece, blow, 'leaf'), sound)
      : bashPiece(piece, blow, undefined, sound);
  };
  const strikeExplosiveTerrain = (targets: ReturnType<typeof explosiveTerrainTargets>, soundLimit: number): void => {
    let sounds = 0;
    const sound = () => sounds < soundLimit;
    for (const { cell, blow } of targets.cells) {
      if (strikeTerrainCell(cell, blow, 'force', { sound: sound(), refusal: false }) && sound()) {
        sounds += 1;
      }
    }
    for (const contact of targets.pieces) {
      if (strikeExplosivePiece(contact, targets.leaves, sound()) && sound()) {
        sounds += 1;
      }
    }
  };
  /** The explosive is used up; the blast and its fragments hurt actors and the player alike (`packages/deadvox/DESIGN.md`, "Hand grenade"). */
  const detonate = (item: Item): void => {
    const spec = registry.items.get(item.type)?.explosive;
    const at = detonationPoint(item);
    if (!(spec && at)) {
      return;
    }
    const location = inventory.locate(item);
    const support = location?.kind === 'face' ? inventory.resolveFace(location.mounted.anchor) : undefined;
    const directions = fragmentDirections(sim.rng(`fragments:${item.uid}`), spec.fragments.count);
    const { damage, impulse, rangeMetres } = spec.fragments;
    const terrainTargets = explosiveTerrainTargets(at, spec, directions, support);
    const consumed = inventory.useUp(item);
    if (!consumed) {
      return;
    }
    actorSystem.detonate({
      blast: spec.blast,
      fragments: { origin: at, directions, damage, impulse, rangeMetres, damageKind: spec.fragments.damageKind },
    });
    const centre = bodyCentre(body);
    const blast =
      spec.blast.damage *
      blastShare(spec.blast, Math.hypot(centre[0] - at[0], centre[1] - at[1], centre[2] - at[2]) * s);
    if (blast > 0 && inSight(at, centre, physicalSolid)) {
      sim.hit(blast, text.causes.grenade, 'torso', { kind: spec.blast.damageKind });
    }
    for (const region of fragmentHitsOnBody({
      origin: at,
      directions,
      rangeBlocks: rangeMetres / s,
      body,
      isSolid: rayCells,
      regionHeights: bodyTuning.fragmentRegionHeights,
    })) {
      sim.hit(damage, text.causes.grenade, region, { kind: spec.fragments.damageKind });
    }
    strikeExplosiveTerrain(terrainTargets, spec.blast.strikeSoundLimit);
    options.onDetonation?.([at[0] * s, at[1] * s, at[2] * s], spec.blast.radiusMetres);
    // The blast is the player's doing, so it is heard as their noise, from where it went off.
    admitSound(spec.sound, at, sim.time, { player: true, sourceLabel: 'grenade' });
  };
  const fuseLit = (item: Item): void => {
    inventory.version += 1; // The item now draws without its lever.
    options.onFuseLit?.(item);
  };
  sim.scheduler.register({
    id: 'actors',
    rate: ACTIVE_ACTOR_RATE,
    tick: (dt, time) => {
      for (const item of fuses.advance(dt, (live) => inventory.locate(live)?.kind === 'hand', fuseLit)) {
        const current = inventory.itemByUid(item.uid);
        if (current) {
          detonate(current);
        }
      }
      const support = claimed(registry.supportTuning, 'support');
      for (const [id, actor] of [...actorStore.entries()]) {
        if (refreshBurial(actor.body, collapseSolid) && actor.type.breathes) {
          actorSystem.injureVitals(id, support!.suffocationDamagePerSimSecond * dt);
        }
      }
      actorTickPlayerSense = playerSense();
      try {
        spawner.advance({ calendar: sim.calendar, registry, actors: actorSystem });
        if (scenarioRun) {
          advanceEventRules({
            rules: options.scenario?.eventRules ?? [],
            run: scenarioRun,
            calendar: sim.calendar,
            dayPhase: dayPhaseAt(dayCycle, sim.calendar).phase,
            player: body.pos,
            registry,
            actors: actorSystem,
            outfitMixAt: options.outfitMixAt,
          });
        }
        inventory.rotDeadBodies(time, (cell) => actorReady(cell[0], cell[2]), placeActorDrop);
        options.aroundActorTick?.begin('active');
        actorSystem.tickActive(dt, time, heldItemUids());
        options.aroundActorTick?.end('active');
      } finally {
        actorTickPlayerSense = undefined;
      }
      traps.step(dt, {
        player: body.pos,
        playerOnFoot: playerSeat.occupied === undefined,
        actors: [...actorStore.entries()].map(([id, actor]) => [id, actor.body.pos] as const),
        blockSize: s,
        alive: (id) => actorStore.get(id) !== undefined,
        hurtPlayer: ({ region, damage, kind }) => sim.hit(damage, text.causes.bearTrap, region, { kind }),
        injureActor: (id, damage) => actorSystem.injureLegs(id, damage),
      });
      stepTurrets(dt, time);
      lastActorStep = time;
    },
  });
  sim.scheduler.register({
    id: 'actor-background',
    rate: BACKGROUND_ACTOR_SLICE_RATE,
    tick: (_dt, time) => {
      const sliceIndex = backgroundSliceIndex;
      backgroundSliceIndex = (backgroundSliceIndex + 1) % BACKGROUND_ACTOR_SLICE_COUNT;
      options.aroundActorTick?.begin('background');
      actorSystem.tickBackground(1 / BACKGROUND_ACTOR_RATE, time, sliceIndex, BACKGROUND_ACTOR_SLICE_COUNT);
      options.aroundActorTick?.end('background');
      if (sliceIndex === 0) {
        lastBackgroundStep = time;
      }
    },
  });

  /** A downed body lies on the floor: the player walks over it and a door closes on it, as actors already do. */
  const standingActorBodies = (): Body[] =>
    [...actorStore.entries()].filter(([, actor]) => !actor.incapacitated).map(([, actor]) => actor.body);

  inventory.stowingInTheWay = ({ vehicleId, ...seating }) => {
    // A build that does not stand blocks nothing, so its kit can trap no one.
    if (!inventory.vehicles.stands(vehicleId)) {
      return;
    }
    const pieces = seatedKitHulls(registry, inventory.vehicles, s, { vehicleId, ...seating });
    const blocker = bodyInTheWay(
      (standing) => bodyOverlapsPieces(standing, pieces, s),
      bodyAmongBodies(),
      standingActorBodies(),
    );
    return blocker && actionText(registry).vehicleParts.inTheWay[blocker];
  };

  // Before `vehicle-standing`, which finds a build parked on this step clear or waiting, and before `player`, so a
  // step is driven by what the step before sampled.
  sim.scheduler.register({ id: 'vehicle-motion', rate: PHYSICS_RATE, tick: () => vehicleMotion.tick() });

  sim.scheduler.register({
    id: 'vehicle-standing',
    rate: PHYSICS_RATE,
    enabled: () => inventory.vehicles.unsettled,
    tick: vehicleStanding({ inventory, blockSize: s, player: bodyAmongBodies, others: standingActorBodies }),
  });

  /** A world sound that actors hear when its content gives it a noise. */
  const playNoisyWorldSound = (event: SoundId, position: Vec3): void => {
    const noise = registry.sounds.get(event)?.noise;
    playWorldSound(event, position, sim.time, noise?.enabled ? { noiseRadiusMetres: noise.radiusMetres } : {});
  };

  // ---- moving furniture (`packages/deadvox/DESIGN.md`, "Moving furniture") ----

  const moveTerrain = terrainSolid(world, registry);
  const furnitureMover = (): FurnitureMover => ({
    inventory,
    terrainSolid: (x, y, z) => moveTerrain(x, y, z) || vehicleOccupancy.isSolid(x, y, z),
    blockSize: s,
    player: body,
    others: standingActorBodies(),
    stamina: sim.body.exertion.amount,
    crush: crushBodies,
    beforeRelocate: (entity) => power?.beforeRemove(simTimestamp(sim.time), entity),
  });
  inventory.releaseSupports = (loss) => releaseFaceSupports(furnitureMover(), loss);
  world.beforeReplaceBlock = (cell, id) =>
    releaseFaceSupports(
      {
        ...furnitureMover(),
        terrainSolid: (x, y, z) =>
          x === cell[0] && y === cell[1] && z === cell[2]
            ? registry.blocks[id]!.solid
            : moveTerrain(x, y, z) || vehicleOccupancy.isSolid(x, y, z),
      },
      { kind: 'cell', cell },
    );
  const liftPiece = (uid: number, floorLocked = false): string | undefined => {
    const entity = entities.byUid(uid);
    if (!entity) {
      return text.common.gone;
    }
    const centre = boxCentre(entity.pos, entity.size);
    const reason = liftFurniture(furnitureMover(), entity, floorLocked, () => handlePiece(entity));
    if (reason) {
      return reason;
    }
    sim.body.spendExertion(sim.needs, furnitureMoveStamina(inventory, entity, floorLocked ? 'drag' : 'lift'));
    const sound = entities.defOf(entity).moveSounds?.[floorLocked ? 'drag' : 'lift'];
    if (sound !== undefined) {
      playNoisyWorldSound(sound, centre);
    }
    return undefined;
  };
  const slideAction: Parameters<HandlingQueue['registerAction']>[1] = (params) => {
    const entity = typeof params.entityUid === 'number' ? entities.byUid(params.entityUid) : undefined;
    if (!entity) {
      return coreMessage(registry, 'gone');
    }
    if (
      params.way !== 'push' ||
      !Array.isArray(params.destination) ||
      params.destination.length !== 3 ||
      !params.destination.every(Number.isSafeInteger)
    ) {
      throw new Error('Invalid furniture slide');
    }
    const reason = slideFurniture(furnitureMover(), entity, params.way, { destination: params.destination as Vec3 });
    if (!reason) {
      sim.body.spendExertion(sim.needs, furnitureMoveStamina(inventory, entity, 'drag'));
      const sound = entities.defOf(entity).moveSounds?.drag;
      if (sound !== undefined) {
        playNoisyWorldSound(sound, boxCentre(entity.pos, entity.size));
      }
    }
    return reason;
  };
  const bindSlideAction = () => queue.registerAction('furniture.slide', slideAction);
  bindSlideAction();
  const slidePiece = (uid: number, way: FurnitureSlideWay): string | undefined => {
    const entity = entities.byUid(uid);
    if (!entity) {
      return coreMessage(registry, 'gone');
    }
    if (queue.busy) {
      return coreMessage(registry, 'handsBusy');
    }
    const reason = slideFurniture(furnitureMover(), entity, way, { commit: false }) ?? handlePiece(entity);
    if (reason) {
      return reason;
    }
    queue.enqueueAction('furniture.slide', 'Pushing', reachTuning(registry).furnitureMove.slide.stepSimSeconds, {
      entityUid: uid,
      way,
      destination: slideDestination(body, entity),
    });
    return undefined;
  };
  const placePiece = (aimed: Readonly<Vec3>): string | undefined => {
    const carried = entities.carrying();
    if (!carried) {
      return claimed(registry.ui, 'interface')!.furnitureMoveMessages.emptyHands;
    }
    const sound = entities.defOf(carried).moveSounds?.[carried.floorLocked ? 'drag' : 'lift'];
    const reason = placeFurniture(furnitureMover(), aimed);
    if (!reason && sound !== undefined) {
      playNoisyWorldSound(sound, boxCentre(carried.pos, carried.size));
    }
    return reason;
  };
  /** Sets the carried piece down in front of the player, or beside, wherever it first fits; false when nowhere does. */
  const setCarriedDownBeside = (): boolean => {
    const carried = entities.carrying()!;
    const [fx, , fz] = aimDirection(sampledInput().yaw, 0, NEUTRAL_AIM);
    const length = Math.hypot(fx, fz) || 1;
    const clear = body.halfWidth + Math.max(carried.size[0], carried.size[2]) / 2 + 0.5;
    const [, y] = feet();
    for (const turn of [0, 1, -1, 2, -2, 3, -3, 4]) {
      const angle = (turn * Math.PI) / 4;
      const dx = (fx * Math.cos(angle) - fz * Math.sin(angle)) / length;
      const dz = (fx * Math.sin(angle) + fz * Math.cos(angle)) / length;
      const aimed: Vec3 = [Math.floor(body.pos[0] + dx * clear), y, Math.floor(body.pos[2] + dz * clear)];
      if (!placePiece(aimed)) {
        return true;
      }
    }
    return false;
  };
  /**
   * Stands a dead character's piece at the first free spot an outward search from the body finds, at the body's
   * height so it settles onto whatever floor lies below; a piece the search finds no room for goes, with what it holds.
   */
  const releaseCarriedNearby = (dead: NonNullable<Simulation['dead']>, carried: BlockEntity): void => {
    const { radiusMetres, attempts } = reachTuning(registry).furnitureMove.deathRelease;
    const origin: Vec3 = [body.pos[0] * s, feet()[1] * s, body.pos[2] * s];
    const search = new OutwardSearch({
      origin,
      heightAt: () => origin[1],
      radiusMetres,
      rng: sim.rng(`death-release:${dead.time}`),
      candidateAt: (metres) => [Math.floor(metres[0] / s), Math.floor(metres[1] / s), Math.floor(metres[2] / s)],
    });
    const mover = furnitureMover();
    // Unloaded columns are skipped rather than awaited, since the release happens in one step.
    const found = search.advance(
      ([x, y, z]) => (options.ready(x, z) && !releaseFurniture(mover, [x, y, z]) ? 'clear' : 'blocked'),
      attempts,
    );
    if (!found) {
      releaseEndpoints(inventory, entities.planRelease(new Set([carried])));
      forgetPiece(carried);
      entities.destroy(carried);
    }
  };
  /**
   * The world lets go of a dead character as the next one is admitted: a trap stops holding its body, and a piece it
   * carried, which the world owns, never passes to the next character.
   */
  const releaseDeadCharacterHolds = (dead: NonNullable<Simulation['dead']>): void => {
    traps.releasePlayer();
    // The coil leaves the world with the dead character's hands, so its lead ends first.
    const plugged = entities.leadPiece();
    if (plugged) {
      entities.clearLead(plugged.entity);
      entities.emitCable('unplug', plugged.entity, plugged.lead.socket, inventory.itemByUid(plugged.lead.itemUid)!);
    }
    const carried = entities.carrying();
    if (!carried || (!carried.floorLocked && setCarriedDownBeside())) {
      return;
    }
    // A dragged piece stands where the drag left it, and a lifted one with no room beside goes back where it came
    // from; for one with room at neither, a bounded search looks for a free spot near the body.
    if (!entities.covered(carried.pos, carried.size)) {
      entities.place(carried, carried.pos);
      return;
    }
    releaseCarriedNearby(dead, carried);
  };
  const putDownWornOut = (): void => {
    if (setCarriedDownBeside()) {
      (options.refusal ?? options.notice)(claimed(registry.ui, 'interface')!.furnitureMoveMessages.wornOut);
    }
  };

  const dragAimedCell = (): Vec3 => {
    const input = sampledInput();
    const origin = playerEye();
    const direction = aimDirection(input.yaw, input.pitch, NEUTRAL_AIM);
    const reachBlocks = reachTuning(registry).useReachMetres / s;
    const hit = raycast(origin, direction, reachBlocks, rayCells);
    const cell = hit
      ? faceCell(hit)
      : origin.map((coordinate, axis) => Math.floor(coordinate + direction[axis]! * reachBlocks));
    return [cell[0]!, cell[1]!, cell[2]!];
  };

  const advanceFloorLockedDrag = (): void => {
    const carried = entities.carrying();
    if (!carried?.floorLocked) {
      return;
    }
    const result = advanceFloorLockedPlacement(furnitureMover(), dragAimedCell());
    if ('pos' in result) {
      entities.moveCarried(carried, result.pos);
    }
  };

  const cancelUnreachableDrag = (): void => {
    const carried = entities.carrying();
    if (carried?.floorLocked && !inventory.canReachEntity(carried)) {
      entities.place(carried, carried.pos);
    }
  };

  const observeEntry = (
    run: ScenarioRun,
    discovery: ScenarioDiscovery,
    climbing: boolean,
    before: Readonly<Vec3>,
  ): void => {
    if (!nearDiscoveryBox(body.pos, discovery.entrance, 0)) {
      return;
    }
    // Collision contact correction is not ladder travel.
    if (climbing && Math.hypot(...body.pos.map((value, axis) => value - before[axis]!)) > 2 * CONTACT_SKIN) {
      run.discover('entranceTravel', sim.calendar);
    }
    for (const entity of entities.near(discovery.entrance.min, discovery.entrance.max)) {
      if (
        entities.defOf(entity).door?.hatch &&
        nearDiscoveryBox(entity.pos, discovery.entrance, 0) &&
        inventory.canReachEntity(entity)
      ) {
        run.discover('hatchEncounter', sim.calendar);
        if (entity.open) {
          run.discover('hatchOpened', sim.calendar);
        }
      }
    }
  };
  const observeDiscovery = (climbing: boolean, before: Readonly<Vec3>): void => {
    const { discovery } = options;
    if (!(scenarioRun && discovery) || sim.dead || debug?.()?.noclip) {
      return;
    }
    if (discovery.landmarks.some((box) => nearDiscoveryBox(body.pos, box, 4 / s))) {
      scenarioRun.discover('landmarkArrival', sim.calendar);
    }
    if (nearDiscoveryBox(body.pos, discovery.building, 2 / s)) {
      scenarioRun.discover('buildingArrival', sim.calendar);
    }
    if (discovery.ports.some((box) => nearDiscoveryBox(body.pos, box, 0))) {
      scenarioRun.discover('sewerTravel', sim.calendar);
    }
    observeEntry(scenarioRun, discovery, climbing, before);
  };

  /** A held cast lasts only while its source stays in its hand and the hand stays free; waiting ends with handling. */
  const holdCast = (time: number): void => {
    if (sim.body.actionRefusal) {
      castCharge.cancel();
      return;
    }
    refuseCastForLadder();
    castCharge.cancelIfSourceLeft();
    if (castCharge.active && castCharge.startedAtSimSeconds === undefined && !(queue.busy || firearms.busy)) {
      castCharge.start(time);
    }
  };

  /** The piece the climber holds this step, unless it tears off under them. */
  const holdLadder = (letGo: boolean): BlockEntity | undefined => {
    const held = ladderHold.piece(letGo);
    const torn = held && ladderHold.overloaded();
    if (torn) {
      tearPiece(torn);
    }
    return torn ? undefined : held;
  };

  const resolvePlayerContacts = (contacts: Vec3[]): void => {
    for (const cell of contacts) {
      enterGround(cell);
    }
  };

  const canSwim = (): boolean =>
    !(sim.body.unconscious || entities.carrying()) && -inventory.carriedLift() <= Player.swim.pullLimitGrams;

  const supportMotion = (climbing: boolean, water: ReturnType<typeof waterAtFeet>, dt: number) => {
    if (climbing) {
      // A descent would otherwise step back onto the roof edge it is leaving.
      return { gravity: 0, braced: body.vel[1] >= 0 };
    }
    return water
      ? waterMotion(body, water, { swim: canSwim(), eyeHeight: playerEyeHeightMetres(), dt, blockSize: s })
      : {};
  };

  /**
   * What the jump binding does on foot. A ladder and water keep the held binding as it is; elsewhere one press jumps,
   * climbs, lets go or pushes off.
   */
  const ledgeStep = (
    dt: number,
    { gesture, admitted }: { readonly gesture: JumpGesture; readonly admitted: boolean },
    { held, water }: { readonly held: boolean; readonly water: boolean },
  ): LedgeTick => {
    if (!admitted || water || ladderHold.snapshotState()) {
      ledge.drop();
      return { jump: held, moved: false };
    }
    const look = sampledInput();
    // A climb sets the player down by its own movement, so walking's ground entry is watched around it.
    const contacts: Vec3[] = [];
    const entered = observeGroundEntries(body, isSolid, { ...physics, onGroundEntry: (cell) => contacts.push(cell) });
    const tick = ledge.tick(dt, gesture, ledgeStanding(look, look.freeLooking ?? false));
    if (tick.moved) {
      entered?.();
      resolvePlayerContacts(contacts);
    }
    return { ...tick, jump: tick.jump && !stanceController.transition && playerStance !== 'prone' };
  };

  /** `ledgeStep` for a body on its feet; one seated or flying is let go of by `moveBodyOffFoot`. */
  const ledgeStepOnFoot = (...args: Parameters<typeof ledgeStep>): LedgeTick =>
    playerSeat.occupied !== undefined || debug?.()?.noclip === true
      ? { jump: false, moved: false }
      : ledgeStep(...args);

  /** Where the body stood before the tick, and what the jump binding then did with it. */
  interface Footing {
    readonly wasGrounded: boolean;
    readonly previousPosition: Vec3;
    readonly ledgeTick: LedgeTick;
  }

  const advancePlayerBody = (
    dt: number,
    time: number,
    resolved: MoveIntent,
    { water, wasGrounded, previousPosition, ledgeTick }: Footing & { readonly water: ReturnType<typeof waterAtFeet> },
  ): void => {
    if (ledgeTick.moved) {
      footstepClock = advanceFootsteps(footstepClock, 'still', 0, senseTuning.footsteps).clock;
      refuseThrowForLadder();
      holdCast(time);
      observeScenarioMovement(scenarioRun, {
        before: previousPosition,
        after: body.pos,
        blockSize: s,
        climbing: false,
        calendar: sim.calendar,
      });
      observeDiscovery(false, previousPosition);
      return;
    }
    const pacedIntent = { ...resolved, jump: ledgeTick.jump };
    const jumpStarted = pacedIntent.jump && wasGrounded;
    // A climber uses its free hand standing still: the ladder holds it while an item action runs.
    const acting =
      queue.busy ||
      firearms.busy ||
      playerCombat.activeMeleeAction !== undefined ||
      throwCharge.active ||
      castCharge.active;
    const steered = ladderHold.on && acting ? { ...pacedIntent, forward: 0, right: 0 } : pacedIntent;
    const ladder = holdLadder(pacedIntent.jump || sim.body.actionRefusal !== undefined);
    steer(
      body,
      scale,
      { yaw: sampledInput().yaw, intent: { ...steered, onLadder: ladder !== undefined }, actor: character },
      Player,
    );
    if (ledgeTick.halt) {
      // Deciding about a climb down, the body does not walk on over the edge in the meantime.
      const [x, z] = ledgeTick.halt;
      const onward = Math.max(0, body.vel[0] * x + body.vel[2] * z);
      body.vel[0] -= onward * x;
      body.vel[2] -= onward * z;
    }
    if (jumpStarted) {
      playPlayerSound(bodyTuning.sounds.strain, time);
    }
    refuseThrowForLadder();
    holdCast(time);
    const climbing =
      ladder !== undefined &&
      climb(body, ladder, {
        speed: entities.defOf(ladder).climbable!.speedMetresPerSimSecond / s,
        dt,
        strafing: steered.right !== 0,
        grip: ladderHold.grip(ladder),
      });
    const contacts: Vec3[] = [];
    const landingSpeed = stepBody(body, dt, isSolid, {
      ...physics,
      onGroundEntry: (cell) => contacts.push(cell),
      ...supportMotion(climbing, water, dt),
      obstacles: standingActorBodies(),
      shapeOf: actorSystem.shapeOf,
    });
    sim.land(landingSpeed * s);
    resolvePlayerContacts(contacts);
    observeScenarioMovement(scenarioRun, {
      before: previousPosition,
      after: body.pos,
      blockSize: s,
      climbing,
      calendar: sim.calendar,
    });
    observeDiscovery(climbing, previousPosition);
    updatePlayerSounds(wasGrounded, previousPosition, time, landingSpeed * s);
    const rustle = foliageRustle(rustleClock, {
      body,
      world,
      registry,
      gait: playerMovement(),
      // Ignore contact-skin correction (even one skin on all three axes), not real brushing.
      moving:
        Math.hypot(
          body.pos[0] - previousPosition[0],
          body.pos[1] - previousPosition[1],
          body.pos[2] - previousPosition[2],
        ) >
        2 * CONTACT_SKIN,
      time,
    });
    rustleClock = rustle.clock;
    if (rustle.sound) {
      admitSound(rustle.sound.event, rustle.sound.position, time, {
        player: true,
        listenerRelative: true,
        sourceLabel: 'brushing foliage',
      });
    }
  };

  /**
   * The gun a running press check checks; its job names it, since either hand may hold a gun. Only a held gun counts,
   * so a gun that left the hand is never raised or drawn before the firearm tick ends its check.
   */
  const pressCheckedFirearm = (): Item | undefined => {
    const [job] = queue.jobs;
    return job !== undefined && isPressCheck(job)
      ? heldFirearms(inventory).find((item) => item.uid === job.params.uid)
      : undefined;
  };

  /** The gun the player would raise: the one a running press check checks, else the main hand's gun. */
  const raisableFirearm = (): Item | undefined => pressCheckedFirearm() ?? primaryFirearm();

  /** The raisable firearm, whether the player readies it by gait, and the one raised this step if any. */
  const raisedFirearm = (moving: boolean) => {
    const checked = pressCheckedFirearm();
    const heldFirearm = raisableFirearm();
    // A firearm is raised in the hand that holds it; on a ladder that hand must be free of it. Only a press check
    // raises a gun outside the main hand.
    const raisingHand =
      checked !== undefined && inventory.hands[offSide(character)] === checked
        ? offSide(character)
        : dominantSide(character);
    const canRaise = moving && heldFirearm !== undefined && ladderHold.refusal(raisingHand) === undefined;
    const readyInput = canRaise && Boolean(controls.readyHeld?.() && firearmsCombatTuning);
    const readyGait = readyInput && !queue.busy;
    const [activeJob] = queue.jobs;
    const preservingReady =
      readyInput &&
      queue.busy &&
      activeJob !== undefined &&
      isFirearmTrainingAction(activeJob) &&
      heldFirearm !== undefined &&
      firearms.isReady(heldFirearm.uid);
    // A press check plays at unsighted fire, so it raises the gun it checks whether or not the player readies it.
    const raisedForCheck = canRaise && checked !== undefined;
    const readyUid = readyGait || preservingReady || raisedForCheck ? heldFirearm?.uid : undefined;
    return { heldFirearm, readyGait, readyUid };
  };

  const advancePlayerReadiness = (dt: number, intent: MoveIntent, moving: boolean): boolean => {
    const { heldFirearm, readyGait, readyUid } = raisedFirearm(moving);
    const readinessHeld = readyUid !== undefined;
    firearms.advanceReadiness(dt, readyUid, readinessHeld);
    firearms.advanceAdsAcquisition(dt, heldFirearm?.uid, Boolean(controls.aimingDownSights?.()));
    const going = intent.forward !== 0 || intent.right !== 0;
    firearmReadyWalking = readyGait && going;
    if (
      firearmsSkillId !== undefined &&
      readyGait &&
      readyUid !== undefined &&
      (!firearms.isReady(readyUid) || going)
    ) {
      const training = skillActivityPracticeRate(registry, firearmsSkillId, 'readying');
      character.awardPractice(firearmsSkillId, dt * training.practicePerSecond, training.tier);
    }
    snipingAdsUid = advanceSnipingPractice({
      registry,
      character,
      firearms,
      firearm: heldFirearm,
      ready: readinessHeld,
      aiming: aimingDownSights(),
      previousUid: snipingAdsUid,
      dt,
    });
    return readyGait;
  };

  let guardPlayerLean = createLeanGuard();
  const limitLean = (amount: number): number => {
    if (amount === 0) {
      return 0;
    }
    const { yaw, pitch } = sampledInput();
    const progress = Object.values(inventory.hands).map((item) => (item ? firearms.readyProgress(item.uid) : 0));
    const ads = playerAdsPose(inventory, aimingDownSights(), aim.frame);
    const aiming = ads !== undefined || progress.some((value) => value >= 1);
    const { loweredPitchRadians } = currentFirearmsCombatTuning();
    return guardPlayerLean({
      poseKey: [
        yaw,
        pitch,
        playerStance,
        stanceController.transition?.progress,
        inventory.version,
        dominantSide(character),
        ...progress,
        ads !== undefined,
        aiming ? aim.frame.yaw : 0,
        aiming ? aim.frame.pitch : 0,
        loweredPitchRadians,
      ],
      spaceKey: [...body.pos, world.version, entities.version, vehicleOccupancy.version],
      offset: body.pos,
      amount,
      rollRadians: leanFrame(amount, Player.lean).rollRadians,
      boxesAt: (at) =>
        playerLeanBoxes({
          inventory,
          pose: playerLookPose({
            figure: claimed(registry.figures, 'player')!,
            models: registry.models,
            pitch,
            stance: playerStance,
            stancePose: stancePose(),
            stanceValue: (read) => stanceController.value(read),
            ads,
            lean: leanFrame(at, Player.lean),
          }),
          feet: [0, soleLiftMetres() / s, 0],
          blockSize: s,
          yaw,
          pitch,
          aimFrame: aim.frame,
          ads: ads !== undefined,
          progress: (uid) => firearms.readyProgress(uid),
          loweredPitchRadians,
        }),
      isSolid: lineBlocked,
      partial: windowBoxes,
      vehicles: physics.vehicles,
      marginBlocks: Player.lean.wallMarginMetres / s,
    });
  };

  const updateSprinting = (intent: MoveIntent, handling: boolean, readyGait: boolean, wet: boolean): void => {
    const carrying = entities.carrying() !== undefined;
    sprinting =
      !(
        wet ||
        stanceController.transition ||
        playerStance !== 'standing' ||
        ladderHold.on ||
        carrying ||
        ledge.climbing
      ) &&
      intent.sprint &&
      (intent.forward !== 0 || intent.right !== 0) &&
      !handling &&
      !readyGait &&
      sim.body.canExert(sprinting);
  };

  let warnedAboutLoad = false;
  const playerWater = () => {
    const water = playerSeat.occupied || debug?.()?.noclip ? undefined : waterAtFeet(body, liquid);
    if (!water || canSwim()) {
      warnedAboutLoad = false;
    } else if (!(warnedAboutLoad || deepWater(water.depth) || sim.body.unconscious)) {
      options.notice(coreMessage(registry, 'tooHeavyToSwim'));
      warnedAboutLoad = true;
    }
    return water;
  };

  /** What this tick's body and hands are free to do, and what the jump binding did. */
  const admitBody = (sampled: MoveIntent, moving: boolean) => {
    // A seated body rides its seat: it neither walks, jumps nor leans.
    const admitted = moving && !playerSeat.occupied;
    // Losing the body to anything else ends a press without it ever counting as a release.
    if (!admitted) {
      ledge.drop();
    }
    const intent = admitted ? sampled : IDLE;
    // Both hands are on the edge while the body climbs.
    const gripping = ledge.climbing;
    return {
      intent,
      gesture: jumpGesture(sampled),
      admitted,
      acting: moving && !gripping,
      lean: gripping ? 0 : (intent.lean ?? 0),
    };
  };

  const preparePlayerStep = (dt: number, time: number, compressionAtTick: number) => {
    const live: PlayerInputSample = {
      freeLooking: controls.freeLooking?.() ?? false,
      active: controls.active(),
      inputLocked: compression.locksInput,
      intent: controls.intent(),
      yaw: controls.yaw(),
      pitch: controls.pitch(),
      walking: controls.walking(),
      descending: controls.descending(),
      worldReady: options.ready(body.pos[0], body.pos[2]),
      ...heldDrive(controls),
    };
    const tick = playerTick;
    playerTick += 1;
    playerInput = controls.sampleAtPlayerTick?.(tick, live, time, compressionAtTick) ?? live;
    updateStance();
    const moving =
      playerInput.active && !playerInput.inputLocked && !sim.body.actionRefusal && !traps.holds(undefined) && !pinned();
    const { intent, gesture, admitted, acting, lean } = admitBody(playerInput.intent, moving);
    if (
      trapInterrupts.read().some((event) => event.kind === 'interrupt') ||
      intent.forward !== 0 ||
      intent.right !== 0 ||
      intent.jump
    ) {
      interruptDisarm(queue);
    }
    const handling = queue.busy || firearms.busy;
    const readyGait = advancePlayerReadiness(dt, intent, acting);
    advanceStance(dt);
    const water = playerWater();
    updateSprinting(intent, handling, readyGait, Boolean(water));
    controls.consumeDominantUse?.();
    controls.consumeOffUse?.();
    controls.consumeJumpEdges?.();
    updateAim(dt, acting && Boolean(controls.automaticFireHeld?.()), breathHoldWanted(intent, readyGait));
    leanAmount = limitLean(
      advanceLean({
        amount: leanAmount,
        wanted: lean,
        stance: playerStance,
        sprinting,
        dt,
        tuning: Player.lean,
      }),
    );
    // Losing control or another hands action drops a held charge rather than releasing a free strike.
    if (
      !acting ||
      handling ||
      playerInput.freeLooking ||
      throwCharge.active ||
      castCharge.active ||
      ladderHold.refusal(dominantSide(character)) !== undefined
    ) {
      playerCombat.cancelCharge();
    }
    playerCombat.tick(dt, heldItemUids(), {
      held: Boolean(intent.useDominantHeld),
      aim: {
        origin: playerEye(),
        direction: aimDirection(playerInput.yaw, playerInput.pitch, NEUTRAL_AIM),
        yaw: playerInput.yaw,
        pitch: playerInput.pitch,
      },
    });
    dispatchPlayerActions(acting, intent);
    return { intent, moving, handling, readyGait, water, gesture, admitted };
  };

  const advanceCarriedFurnitureStamina = (dt: number, intent: MoveIntent): void => {
    const carried = entities.carrying();
    if (carried === undefined || (intent.forward === 0 && intent.right === 0 && !intent.jump)) {
      return;
    }
    sim.body.spendExertion(sim.needs, furnitureMoveStamina(inventory, carried, 'carry') * dt, 'partial');
    if (sim.body.exertion.amount <= 0) {
      putDownWornOut();
    }
  };

  const stanceAllowsJump = (intent: MoveIntent, water: ReturnType<typeof waterAtFeet>): boolean =>
    intent.jump && !water && !stanceController.transition && playerStance !== 'prone';

  const movementFactor = (water: ReturnType<typeof waterAtFeet>) =>
    (water?.pace ?? 1) *
    sim.body.consequences.movementSpeed *
    (1 - Math.abs(leanAmount) * (1 - Player.lean.movementSpeedScale));

  /** Work that keeps the body's resources from recovering. */
  const exerting = (carrying: boolean): boolean => carrying || aim.breathHeld || sprinting || ledge.climbing;

  /** Charges the step's effort and lets stamina recover; a climb is effort, though it was paid for at its start. */
  const settleMovementExertion = (dt: number, time: number, intent: MoveIntent, climbed: boolean): void => {
    const carrying = entities.carrying() !== undefined;
    if (carrying) {
      advanceCarriedFurnitureStamina(dt, intent);
    } else if (aim.breathHeld) {
      sim.body.spendExertion(sim.needs, currentFirearmsCombatTuning().breathHold.staminaPerSimSecond * dt, 'partial');
    } else if (sprinting) {
      sim.body.spendExertion(sim.needs, bodyTuning.exertion.sprintPerSimSecond * dt, 'partial');
    }
    const working = exerting(carrying) || climbed;
    sim.body.recoverResources(gameSecondsOver(sim.clock, dt, time), simSeconds(dt), sim.needs, working);
  };

  const advancePlayerMovement = (dt: number, time: number, step: ReturnType<typeof preparePlayerStep>): void => {
    const { intent, handling, readyGait, water } = step;
    // Who moves the body is settled first, so one tick never both climbs and sprints or recovers.
    const wasGrounded = body.onGround;
    const previousPosition: Vec3 = [...body.pos];
    const jump = stanceAllowsJump(intent, water);
    const ledgeTick = ledgeStepOnFoot(dt, step, { held: jump, water: water !== undefined });
    if (ledgeTick.moved) {
      sprinting = false;
    }
    survival.setSprinting(sprinting);
    settleMovementExertion(dt, time, intent, ledgeTick.moved);
    const readyFirearm = primaryFirearm();
    const readyMovementFactor =
      readyGait && readyFirearm ? firearms.stanceEffectsFor(readyFirearm.uid).readyMovementFactor : 1;
    const pacedIntent = movementPace(
      { ...intent, sprint: sprinting, jump, inWater: Boolean(water) },
      {
        grams: inventory.carriedWeight(),
        handling,
        readyMovementFactor,
        movementSpeed: movementFactor(water),
        stanceSpeed:
          stanceController.transition || playerStance !== 'standing'
            ? stanceController.value(
                (stance) =>
                  loweredStanceTuning(Player, stance)?.speedMetresPerSimSecond ??
                  (intent.walk ? Player.walk : Player.jog),
              )
            : undefined,
        directionalSpeed: {
          sideways: Player.movement.sidewaysSpeedScale,
          backward: Player.movement.backwardSpeedScale,
        },
      },
      Player,
    );
    if (!moveBodyOffFoot(dt, pacedIntent)) {
      advancePlayerBody(dt, time, pacedIntent, { water, wasGrounded, previousPosition, ledgeTick });
      leanAmount = limitLean(leanAmount);
    }
    advanceFloorLockedDrag();
    cancelUnreachableDrag();
  };

  /**
   * Moves a body that does not walk this step: a seated one stays where its seat put it, and a noclip one flies. Neither
   * makes footsteps nor has a fall to land. False for a body on foot.
   */
  const moveBodyOffFoot = (dt: number, pacedIntent: MoveIntent): boolean => {
    if (!(playerSeat.occupied || debug?.()?.noclip)) {
      return false;
    }
    ledge.drop();
    footstepClock = advanceFootsteps(footstepClock, 'still', 0, senseTuning.footsteps).clock;
    if (!playerSeat.occupied) {
      flyNoclip({
        yaw: sampledInput().yaw,
        pitch: sampledInput().pitch,
        intent: pacedIntent,
        descend: sampledInput().descending,
        dt,
      });
    }
    return true;
  };

  // The player is held still until there is ground under them. Inputs are locked
  // while time is compressed. Handling and a heavy load slow them down, and sprinting
  // spends stamina: once winded, they jog until they've got their breath back.
  sim.scheduler.register({
    id: 'player',
    enabled: () => !sim.dead,
    rate: PHYSICS_RATE,
    tick: (dt, time) => {
      lastPlayerStep = time;
      const compressionAtTick = sim.compression.c;
      const tuning = claimed(registry.supportTuning, 'support');
      playerSeat.follow(body);
      settleBurial();
      if (pinned()) {
        sim.hurt(tuning!.suffocationDamagePerSimSecond * dt, tuning!.suffocationCause, true);
      }
      const step = preparePlayerStep(dt, time, compressionAtTick);
      const sampled = sampledInput();
      vehicleMotion.sample(
        sampled.active && !sampled.inputLocked && !sim.body.actionRefusal ? sampled.drive : undefined,
      );
      applyAimViewPitchShift();
      if (!playerInput?.worldReady || pinned()) {
        ledge.drop();
        sim.body.recoverResources(gameSecondsOver(sim.clock, dt, time), simSeconds(dt), sim.needs, false);
        return;
      }
      advancePlayerMovement(dt, time, step);
    },
  });

  let handlingPausedForKnockout = restoredHandlingPause;
  const awardCompletedActionPractice = (job: Job): void => {
    if (isInventoryPracticeAction(job)) {
      awardInventoryPractice();
    }
    if (firearmsSkillId !== undefined && isFirearmTrainingAction(job)) {
      const training = skillActivityPractice(registry, firearmsSkillId, 'handling');
      character.awardPractice(firearmsSkillId, training.practice, training.tier);
    }
    if (firearmsSkillId !== undefined && isAttachmentWorkAction(job)) {
      const training = skillActivityPractice(registry, firearmsSkillId, 'attachment');
      character.awardPractice(firearmsSkillId, training.practice, training.tier);
    }
  };
  const tickHandling = (dt: number) => {
    // Handling happens in real time; compressed time belongs to long actions.
    if (sim.body.actionRefusal) {
      handlingPausedForKnockout = true;
      return;
    }
    if (compression.c > 1 || handlingPausedForKnockout) {
      handlingPausedForKnockout = false;
      return;
    }
    const result = queue.tick(dt);
    for (const job of result.done) {
      awardCompletedActionPractice(job);
    }
    options.onHandlingOutcomes?.(result);
    for (const { job, reason } of result.failed) {
      (options.refusal ?? options.notice)(`${job.label}: ${reason}`);
    }
  };
  // Set once the power it measures with exists. After the player's movement, before a queued plug can complete.
  let cableSpans: (() => void) | undefined;
  sim.scheduler.register({
    id: 'cable-spans',
    enabled: () => !sim.dead,
    rate: PHYSICS_RATE,
    tick: () => cableSpans?.(),
  });
  sim.scheduler.register({ id: 'handling', enabled: () => !sim.dead, rate: HANDLING_RATE, tick: tickHandling });

  sim.scheduler.register({
    id: 'firearms',
    enabled: () => !sim.dead,
    rate: PHYSICS_RATE,
    tick: (_dt, time) => {
      if (sim.body.actionRefusal) {
        firearms.pauseTo(time);
      } else {
        firearms.advanceTo(time);
      }
    },
  });

  /** Containers with a search queued, so pressing again doesn't queue another. */
  const searching = new Set<BlockEntity>();
  queue.registerAction('body.search', (params): string | undefined => {
    const record = inventory.deadBodies.get(Number(params.bodyId));
    if (!record) {
      return text.common.gone;
    }
    if (!inventory.canReachDeadBody(record)) {
      return text.common.tooFar;
    }
    inventory.markDeadBodySearched(record.id);
    return undefined;
  });
  const searchDeadBody = (id: number): string | undefined => {
    const record = inventory.deadBodies.get(id);
    if (!record) {
      return text.common.gone;
    }
    if (!inventory.canReachDeadBody(record)) {
      return text.common.tooFar;
    }
    if (
      record.searched ||
      queue.jobs.some((job) => job.kind === 'action' && job.jobType === 'body.search' && job.params.bodyId === id)
    ) {
      return undefined;
    }
    const name =
      'actor' in record.look
        ? registry.actors.get(record.look.actor)!.name
        : registry.furniture.get(record.look.type)!.name;
    queue.enqueueAction(
      'body.search',
      fillText(text.play.search, { furniture: name }),
      inventory.scaleHandlingTime(reachTuning(registry).search.minSimSeconds),
      { bodyId: id },
    );
    return undefined;
  };
  const nameOf = (entity: BlockEntity) => entities.defOf(entity).name.toLowerCase();
  /** Cancels the work that names a piece leaving the world, so a save never names a missing piece. */
  const forgetPiece = (entity: BlockEntity): void => {
    sim.actions.cancelNaming(entity);
    queue.cancelNaming(entity.uid);
    searching.delete(entity);
    ladderHold.releasePiece(entity);
  };
  /**
   * The construction action's removal: it cancels the work that names the piece, then takes the piece out of the
   * world, so a save never names a missing piece; a refusal cancels nothing (`packages/deadvox/DESIGN.md`, "Edits persist").
   */
  const removePiece = (entity: BlockEntity): string | undefined => {
    if (entities.byUid(entity.uid) !== entity) {
      return text.common.gone;
    }
    const mover = furnitureMover();
    inventory.settleProcesses();
    const refusal = entities.useRefusal(entity) ?? removalRefusal(mover, entity);
    if (refusal) {
      return refusal;
    }
    forgetPiece(entity);
    return removeFurniture(mover, entity);
  };
  const searchAction: Parameters<HandlingQueue['registerAction']>[1] = (params) => {
    const uid = params.entityUid;
    if (typeof uid !== 'number' || !Number.isSafeInteger(uid)) {
      throw new Error('Invalid furniture search target');
    }
    const entity = entities.byUid(uid);
    if (!entity) {
      return text.common.gone;
    }
    searching.delete(entity);
    const reserved = entities.useRefusal(entity);
    if (reserved) {
      return reserved;
    }
    const reached = inventory.canReachEntity(entity);
    if (reached) {
      entities.markSearched(entity);
    }
    return reached ? undefined : text.common.tooFar;
  };
  const bindWorldActions = () => {
    queue.registerAction('furniture.search', searchAction);
    registerWindowAction(queue, inventory, () => [body, ...[...actorStore.entries()].map(([, actor]) => actor.body)]);
    registerDoorAction({
      queue,
      inventory,
      player: bodyAmongBodies,
      others: standingActorBodies,
      vehicleIn: (box) => vehicleInCells(vehicleOccupancy, s, box),
      playWorldSound: playNoisyWorldSound,
      closeBlockedMessages: claimed(registry.ui, 'interface')!.doorCloseBlockedMessages,
    });
    registerVehiclePartAction({
      ...vehiclePartWorld(),
      queue,
      parts: vehicleParts,
      playWorldSound: playNoisyWorldSound,
      swing: (vehicleId, change, atSimSeconds) => vehicleMotion.swingOpening(vehicleId, change, atSimSeconds),
    });
    registerDownedBodyAction({ queue, player: reachPlayer, actors: actorSystem });
    registerTrapActions({
      queue,
      inventory,
      reach: () => reach(),
      setCell: () => {
        const [fx, , fz] = [-Math.sin(controls.yaw()), 0, -Math.cos(controls.yaw())];
        const [x, y, z] = feet();
        return inventory.landing([x + Math.round(fx), y, z + Math.round(fz)]);
      },
    });
  };
  bindWorldActions();
  const bindForcing = () => {
    sim.actions.forcing = {
      validate: (entityUid, toolUid, method) => {
        const entity = entities.byUid(entityUid);
        if (!entity) {
          return text.common.gone;
        }
        const reserved = entities.useRefusal(entity);
        if (reserved) {
          return reserved;
        }
        const plan = pryPlan(inventory, entity, { toolUid, method }, character);
        return plan.ok ? undefined : plan.reason;
      },
      strike: (entityUid, toolUid, method, time) => {
        const entity = entities.byUid(entityUid);
        if (entity) {
          const plan = pryPlan(inventory, entity, { toolUid, method }, character);
          if (plan.ok) {
            playPlayerSound(plan.strikeSound, time, { sourceLabel: 'forcing padlock' });
          }
        }
      },
      finish: (entityUid, toolUid, method) => {
        const entity = entities.byUid(entityUid);
        if (!entity) {
          return text.common.gone;
        }
        const plan = pryPlan(inventory, entity, { toolUid, method }, character);
        if (!plan.ok) {
          return plan.reason;
        }
        const broken = entities.breakLock(entity);
        if (broken === undefined && plan.fuel !== undefined) {
          spendConsumable(inventory, plan.tool, plan.fuel);
        }
        return broken;
      },
    };
  };
  bindForcing();
  const cutPlan = (cell: Readonly<Vec3>, toolUid?: number) =>
    cellCutPlan(inventory, world, cell, {
      clock: sim.clock,
      toolUid,
      progressOf: (tool, interval) => sim.actions.strikeProgress(cell, tool, interval),
    });
  const forecastTool = keptByVersion(inventory, (uid) => inventory.carriedTools().find((item) => item.uid === uid));
  const cutting: NonNullable<Simulation['actions']['cutting']> = {
    strikesLeft: (cell, toolUid, atMost) =>
      strikesToCut(registry, world, cell, { tool: forecastTool(toolUid), atMost }),
    validate: (cell, toolUid) => {
      const plan = cutPlan(cell, toolUid);
      return plan.ok ? undefined : plan.reason;
    },
    strike: (cell, toolUid, workedGameSeconds) => {
      const progressOf = (_tool: number, spanSimSeconds: number) => ({
        simSeconds: spanSimSeconds,
        gameSeconds: workedGameSeconds,
      });
      const plan = cellCutPlan(inventory, world, cell, { clock: sim.clock, toolUid, progressOf });
      if (!plan.ok) {
        return { stop: plan.reason };
      }
      spendConsumable(inventory, plan.tool, plan.strikeFuel);
      const result = applyTerrainStrike([...cell], plan.blow, 'work', { sound: false });
      if (!result) {
        return { stop: coreMessage(registry, 'gone') };
      }
      playNoisyWorldSound(plan.strikeSound, boxCentre([...cell], [1, 1, 1]));
      if (result.outcome === 'refused') {
        return { stop: coreMessage(registry, result.cause === 'canopy' ? 'trunkHoldsCanopy' : 'noRoom') };
      }
      if (result.outcome === 'broken') {
        return 'cut';
      }
      return consumableCovers(registry, plan.tool, plan.wholeStrikeFuel)
        ? 'going'
        : { stop: consumableRefusal(registry, [plan.tool]) };
    },
  };
  const bindCutting = () => {
    sim.actions.cutting = cutting;
  };
  bindCutting();
  const power = createSessionPower(options, sim, inventory, columnSupply);
  /** Throws a piece's switch now; the player's control and a start's `switches` both switch through it. */
  const throwSwitch = (site: SitePower, control: PowerControl, enabled: boolean): void => {
    site.network.setEnabled(simTimestamp(sim.time), control.id, enabled);
  };
  const cables = createCableJobs({
    inventory,
    power,
    blockSize: s,
    feet: () => body.pos,
    handRefusal: (hand) => sim.body.actionRefusal ?? ladderHold.refusal(hand),
    playOwnSound: (event) => playPlayerSound(event),
    playWorldSound: (event, pos) => playNoisyWorldSound(event, pos),
    setSwitch: (control, enabled) => throwSwitch(power!, control, enabled),
  });
  const bindCables = () => cables.bind(queue);
  bindCables();
  const pours = createPourJobs({
    inventory,
    power,
    reach,
    now: () => simTimestamp(sim.time),
    bodyRefusal: () => sim.body.actionRefusal,
    handRefusal: (hand) => ladderHold.refusal(hand),
    terrain: {
      aim: () => {
        const look = playerLook();
        const surface = pickLiquidSurface(playerLookDirection(look), liquidView(look));
        return surface && { ...surface, ...look };
      },
      refusal: (surface) =>
        liquidSurfaceLoss(surface, liquidView(surface)) && coreMessage(registry, 'liquidUnreachable'),
    },
  });
  /** The liquid as the sim's own eye at `look` sees it, over the live terrain and what stands in it. */
  const liquidView = (look: PlayerLook): LiquidSurfaceView => ({
    origin: playerEye(look),
    maxDistance: reachTuning(registry).useReachMetres / s,
    blocks: registry.blocks,
    blockAt: (x, y, z) => world.getBlock(x, y, z),
    obstructionAlong: (origin, direction) =>
      obstructionAlong(
        {
          inventory,
          blockSize: s,
          pick: { worldSeed: seed, isSolid: terrainRayCells, isOpaque: options.isOpaque },
          session: {
            entities,
            vehicleParts,
            ladderHold,
            pileFloor: ground.pileFloor,
            actorStore,
            actors: actorSystem,
            inventory,
          },
        },
        origin,
        direction,
      ),
  });
  const bindPours = () => pours.bind(queue);
  bindPours();
  cableSpans = createCableSpans({
    power,
    mover: () => {
      const mover = furnitureMover();
      return { ...mover, terrainSolid: (x, y, z) => !options.ready(x, z) || mover.terrainSolid(x, y, z) };
    },
    anchor: () => cables.anchor(),
  });
  const lampReach = new LampReachCache(
    { world, entities, occluders: vehicleLight, isSightBlocking: isOpaque },
    isLightBlocking,
    s,
    claimed(registry.senses, 'player')!.light.illumination.reach,
  );
  const lightScene = (): IlluminationScene => ({
    inventory,
    sky: skyFields,
    gameHour: hourOfDay(sim.calendar),
    cycle: dayCycle,
    fixtures: power?.lights() ?? [],
    isBlocking: isLightBlocking,
    blockSize: s,
    holder: playerEye(),
  });
  /** Carried paper is lit at the reader's eyes; a sign passes its own point. */
  const readingLight = (at?: Vec3): string | undefined => {
    const scene = lightScene();
    return readingLightRefusal(scene, at ?? scene.holder);
  };

  if (restored) {
    world.restoreColumns(restored.world.columns, (id) => {
      const found = registry.blockIds.get(id);
      if (found === undefined) {
        throw new Error(`Unknown block ${id} in save`);
      }
      return found;
    });
    inventory.assertMountedSupports((cell) => options.terrainDestruction?.terrain.ensureCell(...cell));
    world.blockDamage.restoreState(restored.world.blockDamage, registry, options.onRestoreIssue);
    world.fire.restoreState(restored.world.fire, registry, options.onRestoreIssue);
    world.rubble.restoreState(restored.world.rubble, registry, options.onRestoreIssue);
    world.support.restoreState(restored.world.support, registry, options.onRestoreIssue);
    world.dug.restoreState(restored.world.dug, options.onRestoreIssue);
    actorSystem.restoreState(restored.world.actors, (id) => registry.actors.get(id));
    playerCombat.restoreState(restored.character.playerCombat, registry);
    spawner.restoreState(restored.world.spawned);
    spawner.restoreEligibility(restored.world.actorSpawnEligibility, (id) => registry.actors.has(id));
    sim.restoreState(restored.character.simulation);
    const schedulerState = sim.scheduler.snapshotState();
    lastActorStep = schedulerState.systems.find(({ id }) => id === 'actors')?.done ?? sim.time;
    const backgroundState = schedulerState.systems.find(({ id }) => id === 'actor-background');
    lastBackgroundStep = backgroundState?.done ?? sim.time;
    backgroundSliceIndex = (backgroundState?.ticks ?? 0) % BACKGROUND_ACTOR_SLICE_COUNT;
    lastPlayerStep = schedulerState.systems.find(({ id }) => id === 'player')?.done ?? sim.time;
    sim.actions.restoreState(restored.character.longAction);
    // A machine draws for the job just restored, which the balance at load could not yet see.
    power?.network.rebalance();
    survival.restoreState(restored.character.lightUid === null ? {} : { litUid: restored.character.lightUid });
    quickbar.restoreState(restored.character.quickbar, inventory);
    // Only now is the saved calendar there: a save holds no due firing, nor one longer off than its recipe takes.
    assertProcessesPending(inventory);
  }

  scenarioRun = restoreScenarioRun(options, sim);
  let wonByControlledCharacter = scenarioRunWon(scenarioRun);
  /** Why a held piece can't be used: it is no longer the live piece, or its deconstruction holds it. */
  const pieceRefusal = (entity: BlockEntity): string | undefined =>
    entities.byUid(entity.uid) === entity ? entities.useRefusal(entity) : text.common.gone;
  const isObjective = (entity: BlockEntity): boolean =>
    Boolean(
      options.objective &&
        entity.pos.every((value, axis) => value === options.objective![axis]) &&
        entities.defOf(entity).scenarioGoal,
    );
  const castCommitPorts: CastCommitPorts = {
    registry,
    get character() {
      return character;
    },
    inventory,
    handRefusal: (hand) => sim.body.actionRefusal ?? ladderHold.refusal(hand),
    // The commit lands between actor steps, so the first shot flies only the rest of the step it is cast in.
    schedule: (requests) => actorSystem.scheduleCastVolleys(requests, sim.time - lastActorStep),
  };
  /** The ray a cast leaves along: the eye in blocks and the unit look direction. */
  const castRay = (look: PlayerLook): Pick<CastAttempt, 'origin' | 'aim'> => {
    const [x, y, z] = playerEye(look);
    const [ax, ay, az] = playerLookDirection(look);
    return { origin: { x, y, z }, aim: { x: ax, y: ay, z: az } };
  };

  /** The hint's last geometry query. */
  let hinted:
    | { readonly key: string; readonly at: number; readonly around: string; readonly found: LedgeFound | undefined }
    | undefined;
  /** Drops the hint's answer and keeps when it was asked, so losing it brings no query any sooner. */
  const forgetHint = (): void => {
    hinted &&= { ...hinted, key: '', found: undefined };
  };
  const climbHintText = (hint: LedgeHint): string | undefined => {
    if (hint.kind !== 'refused') {
      return text.climb.hint[hint.kind];
    }
    // Beside a job in hand, a refusal to climb reads as a refusal of the job. Jump still gives the reason.
    return hint.reason === 'noHand' && queue.busy ? undefined : text.climb.refused[hint.reason];
  };
  /** The revision of what a ledge can be made of; an answer found under another is forgotten. */
  const hintSurroundings = (): string => {
    const around = [world.version, entities.version, vehicleOccupancy.version, ground.restingVersion].join();
    if (hinted && hinted.around !== around) {
      forgetHint();
    }
    return around;
  };
  /** Whether the player stands where a press could ask for a ledge. */
  const ledgeAdmitted = (): boolean =>
    body.onGround &&
    !(ledge.pending || playerSeat.occupied || debug?.()?.noclip || ladderHold.snapshotState()) &&
    !(sim.dead || sim.body.actionRefusal || traps.holds(undefined) || waterAtFeet(body, liquid));

  let crafting = new CraftCommands({ inventory, character, sim, queue, reach });
  const retiredCharacters: { body: Body; health: Simulation['body']; character: Character }[] = [];
  const session = {
    /** Whether a new character's standing body fits at `position` without overlapping the world. */
    characterFitsAt: (position: Readonly<Vec3>): boolean => {
      const candidate = createPlayerBody(scale, [...position], Player);
      return !(bodyOverlapsTerrain(candidate, isSolid) || bodyOverlapsVehicles(candidate, physics.vehicles));
    },
    /** Admits a new character in place of the dead one; the world, its owners and its history carry on. */
    replaceControlledCharacter: ({
      handedness,
      spawn,
      start,
      debugStartKit = false,
    }: {
      handedness: HandSide;
      spawn: Vec3;
      start: Parameters<typeof applyPersonalStartState>[1];
      debugStartKit?: boolean;
    }): void => {
      if (!sim.dead) {
        throw new Error('Only a dead character can be replaced');
      }
      sim.actions.cancel();
      queue.cancel();
      releaseDeadCharacterHolds(sim.dead);
      ledge.drop();
      retiredCharacters.push({ body, health: sim.body, character });
      playerSeat.end();
      character = createSessionCharacter(registry, handedness, undefined, () => inventory.itemModifiers());
      inventory.replaceCharacter(character);
      body = createPlayerBody(scale, spawn, Player);
      playerStance = 'standing';
      stanceController = createStanceController(playerStance);
      bindWorldPlacement();
      sim.replaceCharacter(simulationOptions());
      audioEvents.read();
      trapInterrupts.read();
      playerAudio.noises = [];
      footstepClock = initialFootstepClock();
      rustleClock = initialRustleClock();
      playerInput = undefined;
      warnedAboutLoad = false;
      sprinting = false;
      firearmReadyWalking = false;
      snipingAdsUid = undefined;
      handlingPausedForKnockout = false;
      leanAmount = 0;
      guardPlayerLean = createLeanGuard();
      bodyStops = [];
      searching.clear();
      queue = makeQueue();
      firearms = makeFirearms();
      firearmAttachments = new FirearmAttachmentHandling(inventory, queue, feet);
      magazines = makeMagazines();
      survival = makeSurvival();
      unpacking = makeUnpacking();
      sharpening = makeSharpening();
      bindPersonalActions();
      rest = makeRest();
      ladderHold = makeLadderHold();
      inventory.handHold = handHold;
      jumpWasHeld = false;
      throwCharge = new ThrowCharge(inventory, ladderHold);
      castCharge = new CastCharge(registry, inventory, ladderHold);
      playerCombat = makePlayerCombat();
      quickbar = new Quickbar();
      bindSlideAction();
      bindWorldActions();
      bindForcing();
      bindCutting();
      bindCables();
      bindPours();
      crafting = new CraftCommands({ inventory, character, sim, queue, reach });
      applyPersonalStartState(inventory, start, { character, body: sim.body, calendar: sim.calendar, debugStartKit });
      aim = makeAim();
      scenarioRun?.replaceCharacter();
      wonByControlledCharacter = false;
      sim.paused = false;
    },
    get scenarioRun() {
      return scenarioRunSnapshot(scenarioRun);
    },
    get won() {
      return wonByControlledCharacter;
    },
    power,
    turretWhines: () => turrets.whines(),
    /** Where each powered lamp's light is walled off, for the picture to drop it by. */
    lampReach,
    skyFields,
    /** Light reaching a point in blocks (`packages/engine/src/core/illumination.ts`, `illuminationAt`). */
    illuminationAt: (point: Vec3): number => illuminationAt(lightScene(), point),
    /** Why a page can't be read where its light is measured, or undefined when it can. */
    readingLight,
    powerControl: (uid: number, enabled: boolean): string | undefined => {
      const entity = entities.byUid(uid);
      const control = entity && power?.control(entity);
      if (!(entity && control && power && inventory.canReachEntity(entity))) {
        return coreMessage(registry, 'tooFar');
      }
      const refusal = entities.useRefusal(entity) ?? sim.body.actionRefusal ?? (enabled ? control.refusal : undefined);
      if (refusal) {
        return refusal;
      }
      throwSwitch(power, control, enabled);
      return undefined;
    },
    /** Queues the unplug a plug's ring picked. */
    cableControl: (operation: CableOperation): string | undefined => cables.unplug(operation),
    cables,
    pours,
    /** Whether this piece would shock a blow or the player's hands. */
    fenceLive: (entity: BlockEntity): boolean => fenceShock(entity) !== undefined,
    chargerControl: (uid: number, operation: 'start' | 'stop'): string | undefined => {
      const entity = entities.byUid(uid);
      const id = entity && power?.chargerId(entity);
      const spec = entity && registry.furniture.get(entity.type)?.charger;
      if (!(entity && id && spec && power?.chargers && inventory.canReachEntity(entity))) {
        return coreMessage(registry, 'tooFar');
      }
      const refusal = entities.useRefusal(entity) ?? sim.body.actionRefusal;
      if (refusal) {
        return refusal;
      }
      if (operation === 'stop') {
        power.chargers.stop(simTimestamp(sim.time), id);
        return undefined;
      }
      const battery = entity.pockets?.[spec.pocket]?.[0]?.item;
      if (!battery) {
        return coreMessage(registry, 'chargerEmpty');
      }
      const result = power.chargers.start(simTimestamp(sim.time), id, battery);
      return result.ok ? undefined : result.reason;
    },
    isObjective,
    activateGoal: (entity: BlockEntity): string | undefined => {
      if (sim.dead) {
        return text.objective.survivorDied;
      }
      const unusable = pieceRefusal(entity);
      if (unusable) {
        return unusable;
      }
      if (!(scenarioRun && isObjective(entity))) {
        return text.objective.notObjective;
      }
      if (scenarioRun.won) {
        return undefined;
      }
      if (sim.body.actionRefusal) {
        return sim.body.actionRefusal;
      }
      if (!inventory.canReachEntity(entity)) {
        return text.common.tooFar;
      }
      const yaw = controls.yaw();
      const pitch = controls.pitch();
      const selected = pickFurniture({
        entities,
        origin: playerEye(),
        direction: aimDirection(yaw, pitch, NEUTRAL_AIM),
        maxDistance: reachTuning(inventory.registry).reachMetres / s,
        blockSize: s,
        isSolid: isOpaque,
      });
      if (selected !== entity) {
        return text.objective.blocked;
      }
      scenarioRun.complete(sim.calendar);
      wonByControlledCharacter = true;
      sim.paused = true;
      return undefined;
    },
    observeRunFrame: (seconds: number, active: boolean): void => {
      if (!sim.dead) {
        scenarioRun?.observeFrame(seconds, active && !sim.paused);
      }
    },
    sim,
    /** Derived vehicle-aware world queries for presentation and input consumers. */
    physicalSolid,
    /** What keeps a point or the camera off a wall, with the boxes that fill only part of a cell. */
    pointSolids: { isSolid: lineBlocked, partial: windowBoxes, vehicles: physics.vehicles } satisfies Obstacles,
    slopes: ground.slopeAt,
    pileFloor: ground.pileFloor,
    /** The slopes, for a drawing that rests on them and is drawn again when `restingGroundVersion` moves. */
    restingSlopes: ground.restingSlopeAt,
    restingGroundVersion: () => ground.restingVersion,
    /**
     * Moves whenever a solid `physicalSolid` reads (terrain, block entities, vehicle occupancy) or a resting slope
     * changes, so a body lying on them is laid again then and only then. Derived: not saved, read by no rule.
     */
    lieSupportVersion: () =>
      world.version + inventory.entities.version + vehicleOccupancy.version + ground.restingVersion,
    /** Builds the slopes a column of arrived terrain still lacks, for a streamer's `warmColumn`. */
    warmGround: (cx: number, cz: number): number => ground.warmColumn(cx, cz, [scale.minCy, scale.maxCy]),
    /** Stops the session's ground following its world, for a session done with while its world lives on. */
    dispose: () => ground.dispose(),
    rayCells,
    terrainRayCells,
    terrainSurfaceRayCells: apertureRay,
    isOpaque,
    isSoundBlocking: worldSoundBlocking(world, registry, {
      entities: inventory.entities,
      physical: physicalSolid,
      vehicles: inventory.vehicles,
      blockSize: s,
    }),
    inventory,
    entities,
    get queue() {
      return queue;
    },
    get firearms() {
      return firearms;
    },
    firearmShotInput,
    get firearmAttachments() {
      return firearmAttachments;
    },
    get magazines() {
      return magazines;
    },
    facePlacement: createFacePlacement(inventory, () => sim.body.actionRefusal),
    /** Pulls a placed charge's pin where it sits, lighting its fuse at once. */
    placedPin: createPlacedPin({ inventory, fuses, actionRefusal: () => sim.body.actionRefusal, lit: fuseLit }),
    /** Explosives' pins and burning fuses: a pin pulled in hand lights its fuse once the item leaves the hand. */
    fuses,
    get aim() {
      return aim;
    },
    /** The gun a running press check checks, so the view can tell the check from a plain raise. */
    pressCheckedFirearm,
    /** The gun the simulation raises, so the view draws, aims and plays handling on the same one. */
    raisableFirearm,
    get firearmsSkillZeroHandling() {
      return sessionFirearmsSkillZeroHandling(
        firearms,
        primaryFirearm()?.uid,
        currentFirearmsCombatTuning().skillZeroHandling,
      );
    },
    get firearmsSkillZeroTarget() {
      return sessionFirearmTargetName(registry, primaryFirearm()?.type);
    },
    hasFirearmHandlingOverrides: () =>
      options.wobbleFlatOverride !== undefined ||
      options.wobbleNoiseScaleOverride !== undefined ||
      firearms.hasSkillZeroHandlingOverrides() ||
      !sameFirearmsSkillZeroHandling(
        firearmsCombatTuning.skillZeroHandling,
        currentFirearmsCombatTuning().skillZeroHandling,
      ),
    setFirearmsSkillZeroHandling: (value: FirearmsSkillZeroHandling): void => {
      setSessionFirearmsSkillZeroHandling(firearms, primaryFirearm()?.uid, value);
    },
    get quickbar() {
      return quickbar;
    },
    get character() {
      return character;
    },
    planCraft: (recipe: RecipeDef, prefer?: CraftPreference) => planCraft(recipe, reach(), character, prefer),
    forceDoor: (entity: BlockEntity, toolUid?: number, method?: string) => {
      const plan = pryPlan(inventory, entity, { toolUid, method }, character);
      return plan.ok
        ? sim.actions.beginForcing(entity.uid, plan.tool.uid, {
            method: plan.method,
            durationSimSeconds: plan.time,
            strikeIntervalSimSeconds: plan.strikeInterval,
          })
        : plan.reason;
    },
    /** Starts cutting a terrain cell with a carried tool, or says why not. */
    cutCell: (cell: Vec3, toolUid?: number) => {
      const plan = cutPlan(cell, toolUid);
      return plan.ok ? sim.actions.beginCutting(cell, plan.tool.uid, plan.strikeIntervalSimSeconds) : plan.reason;
    },
    searchDeadBody,
    downedBodyPlan: (id: EntityId, way: DownedBodyWay) => downedBodyPlan(reachPlayer, actorStore.get(id), way),
    /** Queues finishing off or dismembering a downed body; returns why not. */
    clearDownedBody: (id: EntityId, way: DownedBodyWay) =>
      queueDownedBody({ queue, player: reachPlayer, actors: actorSystem }, id, way),
    /** Queues searching an actor that cannot resist; returns why not. */
    searchDownedActor: (id: EntityId) => queueDownedSearch({ queue, player: reachPlayer, actors: actorSystem }, id),
    get crafting() {
      return crafting;
    },
    get survival() {
      return survival;
    },
    get unpacking() {
      return unpacking;
    },
    get sharpening() {
      return sharpening;
    },
    get rest() {
      return rest;
    },
    actors: actorSystem,
    get playerCombat() {
      return playerCombat;
    },
    playerLook,
    playerLookDirection,
    playerEye,
    clearPlayerPoint,
    actorStore,
    spawner,
    get body() {
      return body;
    },
    /** Set when the session was restored: the view direction to hand back to the input. */
    restoredLook,
    vehicles: inventory.vehicles,
    /** Occupied part boxes for picking and reach, rebuilt when a build changes. */
    vehicleParts,
    /** Metres from the chest to the vehicle's nearest part, the distance its reach is judged by. */
    vehicleDistance: (vehicleId: number) => vehicleDistance(reachPlayer, vehicleParts.boxesOf(vehicleId)),
    operateVehiclePart,
    /** The player's noise state; saved with the character. */
    playerAudio,
    worldColumns: () => world.snapshotColumns((id) => registry.blocks[id]!.id),
    audioState: () => soundPicker.snapshotState(),
    feet,
    chest,
    reach,
    pileDistance,
    entityDistance,
    playWorldSound,
    playPlayerSound,
    /** Time of the last actor step, for render interpolation. */
    get lastActorStep() {
      return lastActorStep;
    },
    get lastBackgroundStep() {
      return lastBackgroundStep;
    },
    get lastPlayerStep() {
      return lastPlayerStep;
    },
    get playerStridePhase() {
      return footstepClock.stridePhase;
    },
    get sprinting() {
      return sprinting;
    },
    get stance() {
      return playerStance;
    },
    get stancePose() {
      return stancePose();
    },
    stanceValue: (read: (stance: PlayerStance) => number) => stanceController.value(read),
    get stanceTransition() {
      return stanceController.snapshot();
    },
    get lean() {
      return currentLean();
    },
    /** The ground the prone player lies along when turned to `yaw`; see `playerLie`. */
    playerLie,
    get leanAmount() {
      return leanAmount;
    },
    restoreLean(amount: number) {
      if (!Number.isFinite(amount) || Math.abs(amount) > 1) {
        throw new Error('Invalid replay lean');
      }
      leanAmount = playerStance === 'prone' ? 0 : amount;
    },
    /** The player's climb, if any; a recording drops it, since its starting state holds none. */
    get ledge() {
      return ledge;
    },
    /**
     * What holding jump would do from where the player looks, as a template over `jump`. The geometry is asked at most
     * every tenth of a simulation second and again only when the look moved or the answer aged; cost and hands are read
     * each time.
     */
    climbHint: (): string | undefined => {
      const look = sampledInput();
      const standing = ledgeStanding(look, look.freeLooking ?? false);
      if (!(ledgeAdmitted() && standing.mayClimb)) {
        forgetHint();
        return undefined;
      }
      const around = hintSurroundings();
      const pose = [
        ...body.pos.map((value) => value.toFixed(2)),
        look.yaw.toFixed(2),
        look.pitch.toFixed(2),
        playerStance,
      ];
      const key = pose.join();
      const age = hinted ? sim.time - hinted.at : Number.POSITIVE_INFINITY;
      if (age >= HINT_QUERY_SIM_SECONDS && (age >= HINT_REUSE_SIM_SECONDS || key !== hinted?.key)) {
        hinted = { key, at: sim.time, around, found: ledge.look(standing) };
      }
      const hint = hinted?.found && ledge.hint(standing, hinted.found);
      return hint && climbHintText(hint);
    },
    /** Whether the player climbs a ladder, so the pick reaches through it, and which hand is on it. */
    get ladderHold() {
      return ladderHold;
    },
    /** A held item's throw from press to release; play throws it and shows its notices. */
    get throwCharge() {
      return throwCharge;
    },
    /** A held source item's cast from press to release; its source never leaves the hand. */
    get castCharge() {
      return castCharge;
    },
    /** A cast press with `hand`'s item, refused at once when the caster could not pay for it now. */
    beginCast: (hand: HandSide): CastBegin => {
      if (sim.body.actionRefusal) {
        return { kind: 'refused', reason: sim.body.actionRefusal };
      }
      const item = inventory.hands[hand];
      const abilityId = castingAbility(registry, item);
      if (item && abilityId && !castCharge.active) {
        const refusal = castPrecheck(castCommitPorts, {
          casterId: PLAYER_CASTER_ID,
          abilityId,
          sourceItemUid: item.uid,
          hand,
          ...castRay(playerLook()),
        });
        if (refusal) {
          return { kind: 'unable', refusal };
        }
      }
      return castCharge.begin(hand, sim.time, queue.busy || firearms.busy);
    },
    /**
     * Ends the held cast at its release. A prepared one leaves along `look`'s ray: it is recorded now and committed
     * at the next player tick. Undefined when nothing was prepared to release.
     */
    releaseCast: (look: PlayerLook, port: CastReleasePort): CastAttempt | undefined => {
      const released = castCharge.release(sim.time);
      if (!released) {
        return undefined;
      }
      const attempt: CastAttempt = {
        casterId: PLAYER_CASTER_ID,
        abilityId: released.abilityId,
        sourceItemUid: released.itemUid,
        hand: released.hand,
        heldSimSeconds: released.heldSimSeconds,
        ...castRay(look),
      };
      port.record(attempt);
      port.enqueue(() => port.onResult(commitCast(castCommitPorts, attempt), attempt));
      return attempt;
    },
    /** Commits a released cast; the player tick's only cast payment, live or replayed. */
    commitCast: (attempt: CastAttempt): CastResult => commitCast(castCommitPorts, attempt),
    /** F at a ladder grabs it; returns why not. */
    grabLadder: (entity: BlockEntity): string | undefined => {
      if (sim.body.actionRefusal) {
        return sim.body.actionRefusal;
      }
      const refusal = ladderHold.grab(entity);
      refuseThrowForLadder();
      refuseCastForLadder();
      return refusal;
    },
    /** The driving keys pressed at a wheel; held ones are sampled with the player's other input. */
    drive: {
      press: (action: string): boolean => vehicleMotion.press(action),
      release: (action: string): boolean => vehicleMotion.release(action),
      /**
       * What a drawing reads of build `vehicleId`, with the `share` of the physics step the clock is through, from 0 to 1,
       * to draw a moving build between its last two steps.
       */
      view: (vehicleId: number): (DriveView & { readonly share: number }) | undefined => {
        const view = vehicleMotion.driveView(vehicleId);
        if (!view) {
          return undefined;
        }
        const { c } = sim.compression;
        const left = sim.scheduler.nextTickEnd('vehicle-motion', c) - sim.time;
        const share = 1 - left / sim.scheduler.stepOf('vehicle-motion', c);
        return { ...view, share: Math.min(1, Math.max(0, share)) };
      },
    },
    /**
     * The vehicle seat the player rides in. While seated the body follows the seat wherever its build is carried, and
     * stands among no other bodies.
     */
    seat: {
      get occupied() {
        return playerSeat.occupied;
      },
      /** Where the occupied seat is in its build's frame; undefined on foot. */
      get place() {
        return playerSeat.occupiedPlace;
      },
      /** Seats the player in build `vehicleId`'s driver's seat, with no door to pass: the debug take. */
      sit: (vehicleId: number): SitOutcome => uprightIfSeated(playerSeat.sit(vehicleId, body)),
      /** Whether the player may get into seat `fittingId` of build `vehicleId` from where they stand, or why not. */
      admission: seatAdmission,
      /** The fitting that is build `vehicleId`'s driver's seat; undefined for a build with no seat. */
      driverOf: (vehicleId: number): string | undefined => playerSeat.driverSeat(vehicleId)?.fittingId,
      /** The seat that aiming at fitting `fittingId` of build `vehicleId` means: a seat or its backrest's seat. */
      seatOf: (vehicleId: number, fittingId: string): string | undefined =>
        playerSeat.seatsByFitting(vehicleId).get(fittingId),
      /**
       * What the occupant's look `aim`, from their eye in the vehicle frame, is on within reach: another seat, or a
       * doorway of their own.
       */
      aimed: (look: SeatAim): Extract<InteractionTarget, { kind: 'vehicle' | 'doorway' }> | undefined => {
        const found = playerSeat.aimed(look, reachTuning(registry).useReachMetres);
        if (!found) {
          return undefined;
        }
        const { vehicleId } = found;
        const distanceBlocks = found.distanceMetres / s;
        if (found.kind === 'seat') {
          return { kind: 'vehicle', vehicleId, fittingId: found.fittingId, distanceBlocks };
        }
        const { owner, opening } = found;
        const seat = playerSeat.occupied!.fittingId;
        return { kind: 'doorway', vehicleId, seat, owner, opening, distanceBlocks };
      },
      /** The parts that shut a doorway of the occupied seat. */
      doorway: (at: SeatDoorway) => playerSeat.doorway(at),
      /** The points of the build's own frame that outline what a seated look is on. */
      outline: (on: Parameters<PlayerSeat['outline']>[0]) => playerSeat.outline(on),
      /**
       * Seats the player in seat `fittingId` of build `vehicleId` from where they stand, if admitted again now; why
       * not, when refused. A seat with no way in is not one a player gets into from outside.
       */
      enter: (vehicleId: number, fittingId: string): string | undefined => {
        const admission = seatAdmission(vehicleId, fittingId);
        if (admission.kind !== 'admitted') {
          return admission.kind === 'refused' ? admission.reason : seatRefusalText(registry, 'noSeat');
        }
        const outcome = uprightIfSeated(playerSeat.enter(vehicleId, fittingId, body));
        return outcome === 'seated' ? undefined : seatRefusalText(registry, outcome);
      },
      /**
       * Moves the seated player from seat `from` of build `vehicleId` to seat `to` of the same build, if `from` is still
       * theirs and `to` is in reach; why not, when refused.
       */
      move: (vehicleId: number, from: string, to: string): string | undefined => {
        // A replay runs the command past the router's refusal of input.
        const unable = sim.dead?.cause ?? sim.body.actionRefusal;
        if (unable !== undefined) {
          return unable;
        }
        const refusal =
          playerSeat.moveRefusal(vehicleId, from, to) ?? (seatInReach(vehicleId, to) ? undefined : 'tooFar');
        if (refusal !== undefined) {
          return seatRefusalText(registry, refusal);
        }
        const outcome = playerSeat.move(vehicleId, from, to, body);
        settleBurial();
        return outcome === 'moved' ? undefined : seatRefusalText(registry, outcome);
      },
      /** Gets the player out beside the seat's build through the doorway, unless they cannot act. */
      leave: (at: SeatDoorway): LeaveOutcome => {
        // A replay runs the command past the router's refusal of input.
        const refusal = sim.dead?.cause ?? sim.body.actionRefusal;
        if (refusal !== undefined) {
          return { refusal };
        }
        const outcome = playerSeat.leave(body, at);
        settleBurial();
        return outcome;
      },
      /** Starts opening or shutting the door of the doorway, as a tap on it does. */
      door: (at: SeatDoorway): DoorOutcome => {
        const unable = sim.dead?.cause ?? sim.body.actionRefusal;
        if (unable !== undefined) {
          return { refusal: unable };
        }
        const parts = playerSeat.doorParts(at);
        if (typeof parts === 'string') {
          return parts;
        }
        // Every leaf is asked before any is queued, so a refused one does not leave the doorway half worked.
        for (const part of parts) {
          const plan = vehicleOpeningPlan(inventory, at.vehicleId, part, { onTheMove: true });
          if (!plan.ok) {
            return { refusal: plan.reason };
          }
        }
        for (const part of parts) {
          queueVehiclePart(at.vehicleId, part, at);
        }
        return 'operating';
      },
    },
    get playerEyeHeightMetres() {
      return playerEyeHeightMetres();
    },
    /** How far worn soles stand the player's figure above its body's feet. */
    get playerSoleLiftMetres() {
      return soleLiftMetres();
    },
    /** Where the player's figure stands: its body's feet raised by the worn soles (blocks). */
    get playerFigureFeet() {
      return figureFeet();
    },
    strikeTerrainCell,
    flyNoclip,
    igniteTerrainCell,
    damageTerrainCell,
    projectSupply: commandSupply,
    /** Furniture (with its loot) and spawns arrive with their column; saved state makes revisits idempotent. */
    onColumn: (cx: number, cz: number, source: ColumnSource) => {
      columnSupply.arrive(cx, cz, source);
      spawner.onColumn({ cx, cz, site: source, registry, actors: actorSystem });
    },
    onColumnUnload: (cx: number, cz: number): void => spawner.unloadColumn(cx, cz),
    /** Queues a search of a container, unless one is queued or done. */
    search: (entity: BlockEntity): string | undefined => {
      if (entity.searched || searching.has(entity)) {
        return undefined;
      }
      const reserved = entities.useRefusal(entity);
      if (reserved) {
        return reserved;
      }
      searching.add(entity);
      const { searchNoise } = entities.defOf(entity);
      if (searchNoise) {
        playPlayerSound(searchNoise.sound, sim.time, { sourceLabel: `searching ${nameOf(entity)}` });
      }
      queue.enqueueAction(
        'furniture.search',
        fillText(text.play.search, { furniture: nameOf(entity) }),
        inventory.scaleHandlingTime(searchTime(entities.defOf(entity), reachTuning(inventory.registry))),
        {
          entityUid: entity.uid,
        },
      );
      return undefined;
    },
    /** F's gaze/occlusion selection is in play; admission shares Search's live furniture reach. */
    readFurniture: (entity: BlockEntity): string | undefined => {
      const unusable = pieceRefusal(entity);
      if (unusable) {
        return unusable;
      }
      if (!inventory.canReachEntity(entity)) {
        return text.common.tooFar;
      }
      const { readable } = entities.defOf(entity);
      if (!readable) {
        return text.objective.nothingToRead;
      }
      const lightAt: Vec3 = [entity.pos[0] + 0.5, entity.pos[1] + 0.5, entity.pos[2] + 0.5];
      const dark = readingLight(lightAt);
      if (dark) {
        return dark;
      }
      scenarioRun?.read(sim.calendar);
      if (options.discovery?.clues.some((at) => at.every((value, axis) => value === entity.pos[axis]))) {
        scenarioRun?.discover('clueRead', sim.calendar);
      }
      options.onRead({ kind: 'text', readable, lightAt });
      return undefined;
    },
    searching: (entity: BlockEntity): boolean => searching.has(entity),
    nameOf,
    liftFurniture: liftPiece,
    slideFurniture: slidePiece,
    placeFurniture: placePiece,
    removeFurniture: removePiece,
    /** One blow's damage on a piece, without the shove a striker's blow adds. */
    bashFurniture: bashPiece,
    turnFurniture: () => turnCarried(inventory),
    tipFurniture: () => tipCarried(inventory),
    /** Where the carried piece would stand if put down at an aimed cell, or why it can't be. */
    furniturePlacement: (aimed: Readonly<Vec3>) =>
      entities.carrying()?.floorLocked ? floorLockedPlacement(furnitureMover()) : placement(furnitureMover(), aimed),
    /** Advances an explicit Sim-time step (through rest, if any) and the player's own sounds. */
    frame: (dt: number, until?: number): void => {
      if (wonByControlledCharacter) {
        return;
      }
      advanceOnPublishedGround(dt, until);
      for (const event of audioEvents.read()) {
        if (event.kind === 'damage') {
          playDamageSound(event);
        }
      }
    },
    frameReplay: (realSeconds: number): void => {
      if (wonByControlledCharacter) {
        return;
      }
      rest.frameReplay(realSeconds);
      for (const event of audioEvents.read()) {
        if (event.kind === 'damage') {
          playDamageSound(event);
        }
      }
    },
    /**
     * Debug time travel. No tick runs on the way, so what stands is settled here, before a panel or hint reads a fire
     * or a batch as it was before the jump.
     */
    jumpToCalendarGameSeconds: (calendarSeconds: number): void => {
      sim.setDebugCalendarTime(calendarSeconds);
      inventory.settleStanding();
    },
    /** Isolated plain-data copy of everything a save keeps. */
    snapshot: ({ worldId, characterId }: SessionSnapshotIds): Readonly<SaveSnapshot> => {
      const { motion, driver } = vehicleMotion.snapshotState();
      settleFires(inventory);
      inventory.settleProcesses();
      return snapshotSession({
        ...(motion && { vehicleMotion: motion }),
        worldId,
        characterId,
        ...(power ? { power } : {}),
        scenarioRun: scenarioRunSnapshot(scenarioRun),
        world,
        blockContentId: (id) => registry.blocks[id]!.id,
        inventory,
        character,
        simulation: sim,
        player: snapshotPlayer(body, {
          yaw: controls.yaw(),
          pitch: controls.pitch(),
          walk: controls.walking(),
          stance: playerStance,
          stanceTransition: stanceController.snapshot(),
          sprinting,
          firearmReadyWalking,
          snipingAdsUid: primaryFirearm()?.uid === snipingAdsUid ? snipingAdsUid : undefined,
          handlingPausedForKnockout,
          ladder: ladderHold.snapshotState(),
          seat: playerSeat.snapshotState(),
          ...(driver && { driver }),
        }),
        aim,
        survival,
        quickbar: quickbar.snapshotState(inventory),
        actors: actorSystem,
        playerCombat,
        spawner,
        rolledColumns,
        handling: queue,
        glassPulses: playerAudio.glassPulses,
        noiseId: playerAudio.noiseId,
        noises: playerAudio.noises,
        footstepClock,
        rustleClock,
        audio: soundPicker,
      });
    },
  };
  prepareSessionResources(
    inventory,
    options.startState,
    {
      fresh: true,
      calendar: sim.calendar,
      character,
      body: sim.body,
      damageCell: (cell, damage) => session.damageTerrainCell(cell, damage),
      igniteCell: (cell, strength) => session.igniteTerrainCell(cell, strength),
      setSwitch: (row) => {
        const { furniture, enabled } = row;
        let at: Vec3;
        if ('at' in row) {
          at = [...row.at];
        } else {
          const child = options.startState?.compoundChild?.(row.ask, row.child);
          const matches = child && placedPieces(child).filter((piece) => piece.furniture === furniture);
          if (matches?.length !== 1) {
            return `expected one "${furniture}" in ${row.ask}/${row.child}`;
          }
          at = matches[0]!.pos;
        }
        const control = power?.placedControl({ type: furniture, pos: at });
        if (power && control) {
          if (enabled && control.refusal) {
            return `"${furniture}" has no fuel to switch on`;
          }
          throwSwitch(power, control, enabled);
          return;
        }
        return `no piece with a switch stands placed as "${furniture}" at ${at.join(',')}`;
      },
    },
    restored !== undefined,
  );
  return session;
};

export type Session = ReturnType<typeof createSession>;
