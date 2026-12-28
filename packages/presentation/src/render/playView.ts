// Owned play presentation resources and read-only frame projections. Gameplay chooses
// actions/effects and samples input before calling this renderer; nothing here advances a session.
import {
  type ActorFigureFiles,
  type BodyTuningDef,
  type FurnitureDef,
  type NightVision,
  requireDayCycle,
} from '@skelly/engine/content';
import { claimed, type Inventory, type Item } from '@skelly/engine/inventory';
import { defaultShadows, graphicsTuningOf, lookDefaultsOf, lookOf, moodOf } from '@skelly/engine/look';
import {
  adsCameraEye,
  type FigureStancePose,
  type GroundLie,
  type LeanFrame,
  laidAlongGround,
  type MeleePoseFrame,
  type PlayerAdsPose,
  type PlayerStance,
  playerLookPose,
} from '@skelly/engine/pose';
import type { Instrument } from '@skelly/engine/session';
import {
  ACTIVE_ACTOR_RATE,
  type AcidDisk,
  type AcidGlobState,
  type Actor,
  BACKGROUND_ACTOR_RATE,
  type BlockJolt,
  type CastProjectileState,
  type EntityStore,
  hourOfDay,
  playerTuning,
  type RealSeconds,
  type RealTimestamp,
  reachTuning,
} from '@skelly/engine/sim';
import { skyAt, skyInWeather, sunShadowStrength, type Weather } from '@skelly/engine/sky';
import {
  type BlockEntities,
  type BlockEntity,
  type Body,
  type LampReachCache,
  type Obstacles,
  type PoweredLight,
  raycast,
  type SitePower,
  type SlopeAt,
  type SolidAt,
  type Vec3,
  type ViewShape,
} from '@skelly/engine/world';
import { Frustum, Matrix4, Vector3 } from 'three';
import type { PackAssetFiles } from '../presentation/bundledAssets.ts';
import { cameraRotation, DamageFeedback } from '../presentation/damageFeedback.ts';
import type { Engine } from '../presentation/engine.ts';
import { LoadPhases } from '../presentation/loadPhases.ts';
import { PainCue } from '../presentation/painCue.ts';
import { THIRD_PERSON_CAMERA } from '../presentation/thirdPersonOrbit.ts';
import { instrumentFrame } from '../vehicle/instrumentView.ts';
import { AcidEffects } from './acidEffects.ts';
import { ActorMeshes } from './actors.ts';
import { createAvatarMannequin, type MannequinRequest } from './avatarMannequin.ts';
import { createAvatarStudy } from './avatarStudy.ts';
import { BlastFlashes } from './blastFlashes.ts';
import { CableMeshes } from './cables.ts';
import { CapsuleShadows } from './capsuleShadows.ts';
import { CarriedPiece } from './carriedPiece.ts';
import { CaseEffects } from './caseEffects.ts';
import { CastShots } from './castShots.ts';
import { CorpseFigures, type RestingGround } from './corpseFigures.ts';
import { AuthoredDecals } from './decals.ts';
import { DrawCounters } from './drawCounters.ts';
import { FallDrops } from './fallDrops.ts';
import { installFixtureReach } from './fixtureReach.ts';
import { Flashlight, flashlightDaylightScale } from './flashlight.ts';
import { FurnitureMeshes } from './furniture.ts';
import { Gore } from './gore.ts';
import { GpuPrograms } from './gpuPrograms.ts';
import { GpuUploads } from './gpuUploads.ts';
import { type HeldHandlingFrame, HeldItems } from './hands.ts';
import { setHeightFogTuning } from './heightFog.ts';
import { createHeldViews } from './heldViews.ts';
import { ImpactEffects } from './impactEffects.ts';
import { ItemPictures } from './itemPictures.ts';
import { ItemThrows } from './itemThrows.ts';
import { LeverProps } from './leverProps.ts';
import { acidGlows, LightPool } from './lightPool.ts';
import { applyLook } from './look.ts';
import { type ActorRenderer, MobActorMeshes, type MobActorMeshesOptions } from './mobActors.ts';
import { modelMaterialWarmUp } from './modelMaterials.ts';
import { ModelLibrary } from './models.ts';
import { createNightVisionFlareUpdate } from './nightVisionFlare.ts';
import { clearOwnCamera } from './ownCamera.ts';
import { FLAT_GROUND, type PileGround, PileMeshes } from './piles.ts';
import { PlacementGhost } from './placementGhost.ts';
import { type FigureSeat, PlayerMeshes } from './playerFigure.ts';
import { PowerInstruments } from './powerInstruments.ts';
import type { RagdollConfig } from './ragdoll.ts';
import { PLAYER_SELF_MASK_LAYER } from './shadowFlags.ts';
import { ShadowPrograms } from './shadowPrograms.ts';
import type { SignLettering } from './signLettering.ts';
import { applySky } from './sky.ts';
import { createSkyDome, type SkyDome } from './skyDome.ts';
import { createSkyEnvironment, type SkyEnvironment } from './skyEnvironment.ts';
import { StepOffset } from './stepOffset.ts';
import { TerrainCracks } from './terrainCracks.ts';
import { TerrainFire } from './terrainFire.ts';
import { type FiredBeam, TurretBeams } from './turretBeams.ts';
import { type DrawnPart, VehicleMeshes } from './vehicles.ts';

const corpseBudget = (
  ragdoll: RagdollConfig,
  seed: number | undefined,
  maxCorpses: number,
  look: MobActorMeshesOptions['look'],
) => ({
  ragdoll,
  maxCorpses: seed === undefined ? maxCorpses : ragdoll.sweep.capacity,
  ragdollSeed: seed,
  look: seed === undefined ? look : { ...look, corpseLieSimSeconds: ragdoll.sweep.lieSimSeconds },
});

/** Where a detached camera stands in blocks and how it turns; roll tilts it with whatever carries it. */
export interface DetachedView {
  readonly position: Vec3;
  readonly yaw: number;
  readonly pitch: number;
  readonly roll?: number;
  /**
   * The view looks out of the avatar's own eyes, so it leaves out what the avatar hides from its own view; any other
   * detached view shows the avatar whole.
   */
  readonly ownEyes?: boolean;
  /**
   * The view is out through an observation instrument of this field, fixed where it is mounted: the camera widens so
   * that the field fills the instrument's picture on the screen, and whoever shows the view covers the rest.
   */
  readonly instrument?: Instrument['field'];
  /**
   * The columns around the view that are meshed, when a debug tool shapes them; the disc of the view radius otherwise.
   * The same object keeps what was streamed, so a tool hands over a new one only when the shape changes.
   */
  readonly meshShape?: ViewShape;
}

export interface PlayCameraFrame {
  readonly dt: number;
  readonly body: Readonly<Body>;
  readonly paused: boolean;
  readonly noclip: boolean;
  readonly yaw: number;
  readonly pitch: number;
  readonly stridePhase: number;
  readonly headYaw?: number;
  readonly headPitch?: number;
  readonly ads?: PlayerAdsPose | undefined;
  /** How far the view has carried the aim from hip to sights; the camera slides with it. */
  readonly adsAim?: number;
  readonly stance: PlayerStance;
  readonly stancePose?: FigureStancePose;
  readonly stanceValue?: (read: (stance: PlayerStance) => number) => number;
  readonly soleLiftMetres?: number;
  readonly lean?: LeanFrame | undefined;
  /** The ground the lying avatar rests along; see `PlayerFigurePose`, `lie`. */
  readonly lie?: GroundLie | undefined;
  /** The seat carrying the avatar; see `PlayerFigurePose`, `seat`. */
  readonly seat?: FigureSeat | undefined;
  readonly eye: Vec3;
  /** Where the body lets a held item's lead point sit, in blocks; see `PlayerFigurePose`, `clearHeldPoint`. */
  readonly clearHeldPoint?: (point: Vec3) => Vec3;
  /** A camera away from the player's eyes, such as the spectator camera or a debug driving view. */
  readonly detachedView?: DetachedView;
  readonly thirdPerson?: boolean;
  readonly thirdPersonOrbit?: { readonly yaw: number; readonly pitch: number };
  readonly sightImpaired: boolean;
  /** The drug vignette from active doses, 0 to 1, before the player's setting; none when absent. */
  readonly drugVignette?: number;
  /** The view through worn night-vision goggles that are on and charged; none when absent. */
  readonly nightVision?: NightVision | undefined;
  /** Felt pain's tier, for the pain cue; undefined below the first. */
  readonly painTier?: BodyTuningDef['pain']['tiers'][number] | undefined;
}

export interface PlayHeldFrame {
  readonly pose: MeleePoseFrame;
  readonly light: Item | undefined;
  readonly handling: HeldHandlingFrame & { floorPlacement?: Readonly<Vec3> | undefined };
}

/** The hurt vignette and the sight-impairment dimming belong to the player's eyes, so a detached view has none. */
const leanCameraRoll = (frame: PlayCameraFrame, feedbackRoll: number): number => {
  if (frame.detachedView) {
    return frame.detachedView.roll ?? 0;
  }
  if (frame.thirdPerson) {
    return 0;
  }
  return (frame.lean?.rollRadians ?? 0) + (frame.ads ? 0 : feedbackRoll);
};

/** A detached view says whether it looks out of the avatar's eyes; the player's own view does unless it is third person. */
const looksFromOwnEyes = (detachedView: DetachedView | undefined, thirdPerson: boolean): boolean =>
  detachedView ? detachedView.ownEyes === true : !thirdPerson;

const damageOpacity = (detached: boolean, vignette: number, sightImpaired: boolean): string =>
  detached ? '0' : String(Math.max(vignette, sightImpaired ? 0.2 : 0));

/** The drug vignette and night vision belong to the player's eyes, so a detached view gets neither. */
const setViewEffects = (mood: Engine['mood'], frame: PlayCameraFrame): NightVision | undefined => {
  const player = frame.detachedView === undefined;
  const nightVision = player ? frame.nightVision : undefined;
  mood?.setDrugVignette(player ? (frame.drugVignette ?? 0) : 0);
  mood?.setNightVision(nightVision);
  return nightVision;
};

export interface PlayWorldFrame {
  readonly calendar: number;
  readonly time: number;
  readonly playerEye: Vec3;
  /** Where actor attacks aim, in metres (core/actorMotion.ts, `PLAYER_CHEST_METRES`). */
  readonly playerChest: Vec3;
  readonly lastActorStep: number;
  readonly lastBackgroundStep: number;
  readonly dt: number;
  readonly entities: BlockEntities;
  readonly actors: EntityStore<Actor>;
  readonly acidGlobs: readonly Readonly<AcidGlobState>[];
  readonly acidPuddles: readonly Readonly<AcidDisk>[];
  readonly castProjectiles: readonly Readonly<CastProjectileState>[];
  readonly frozen: boolean;
  readonly perceptionLabels: boolean;
  /** The build the player sits in, which is drawn whatever it waits for. */
  readonly seatedVehicleId: number | undefined;
}

const THIRD_PERSON_ORBIT_DISTANCE = Math.hypot(THIRD_PERSON_CAMERA.followDistance, THIRD_PERSON_CAMERA.followHeight);
const THIRD_PERSON_TARGET_DROP = 0.6;
const THIRD_PERSON_WALL_MARGIN = 0.15;

const thirdPersonCameraPosition = ({
  eye,
  yaw,
  blockSize,
  isSolid,
  orbit,
}: {
  readonly eye: Vec3;
  readonly yaw: number;
  readonly blockSize: number;
  readonly isSolid: SolidAt;
  readonly orbit?: { readonly yaw: number; readonly pitch: number };
}): Vec3 => {
  const cameraYaw = orbit?.yaw ?? yaw;
  const elevation = orbit ? THIRD_PERSON_CAMERA.followElevation + orbit.pitch : undefined;
  const horizontalDistance =
    elevation === undefined ? THIRD_PERSON_CAMERA.followDistance : THIRD_PERSON_ORBIT_DISTANCE * Math.cos(elevation);
  const offset: Vec3 = [
    Math.sin(cameraYaw) * horizontalDistance,
    elevation === undefined ? THIRD_PERSON_CAMERA.followHeight : THIRD_PERSON_ORBIT_DISTANCE * Math.sin(elevation),
    Math.cos(cameraYaw) * horizontalDistance,
  ];
  const length = Math.hypot(...offset);
  const direction: Vec3 = [offset[0] / length, offset[1] / length, offset[2] / length];
  const maximum = length / blockSize;
  const hit = raycast(eye, direction, maximum, isSolid);
  const distance = Math.max(0, Math.min(maximum, (hit?.distance ?? maximum) - THIRD_PERSON_WALL_MARGIN / blockSize));
  return [eye[0] + direction[0] * distance, eye[1] + direction[1] * distance, eye[2] + direction[2] * distance];
};

/** Developer view probes the product reads from its page and passes in; presentation never reads the URL. */
export interface ViewProbes extends MannequinRequest {
  /** Forces the torch spill light on or off; absent follows content. */
  readonly torchspill?: boolean | undefined;
  /** Model ids the debug avatar study stands beside the player figure. */
  readonly avatarStudy?: readonly string[] | undefined;
}

type PlayViewEngine = Readonly<
  Pick<
    Engine,
    | 'config'
    | 'streamer'
    | 'registry'
    | 'renderer'
    | 'meshes'
    | 'scene'
    | 'camera'
    | 'mood'
    | 'shadows'
    | 'sky'
    | 'isOpaque'
    | 'simulationWorld'
    | 'entities'
    | 'skylight'
    | 'vehicleFinishes'
    | 'materialPatches'
    | 'site'
    | 'scenario'
  >
>;

const createGpuUploads = (renderer: PlayViewEngine['renderer'], budget: RealSeconds) =>
  renderer ? new GpuUploads(renderer, budget) : undefined;

export const createPlayView = (
  engine: PlayViewEngine,
  inventory: Inventory,
  report: (message: string) => void,
  {
    models: modelFiles,
    lettering,
    actorFigureFiles,
    ragdoll,
    page = globalThis,
    poweredLights = () => [],
    instrumentRead = () => undefined,
    lampReach,
    physicalSolid,
    pointSolids,
    slopes,
    pileGround = FLAT_GROUND,
    restingGround,
    probes = {},
    phases = new LoadPhases(),
  }: {
    /** Where the warm-up marks its startup phases; see `src/presentation/loadPhases.ts`, `LoadPhases`. */
    phases?: LoadPhases;
    /** The product's bundled models; see `PresentationAssets`, `models`. */
    models: PackAssetFiles;
    /** Letters sign faces; without it signs stay plain. The furniture meshes take ownership. */
    lettering?: SignLettering | undefined;
    /** The session's built actor figures, handed to each pose input (`packages/engine/src/core/actorPose.ts`, `ActorPoseInput`). */
    actorFigureFiles: ActorFigureFiles;
    /** The product's corpse physics tuning. */
    ragdoll: RagdollConfig;
    page?: Pick<EventTarget, 'addEventListener'>;
    poweredLights?: () => readonly PoweredLight[];
    instrumentRead?: SitePower['instruments'];
    /** Where the rules' wall check stops each powered lamp; without it lamp light is not walled. */
    lampReach?: LampReachCache;
    /** The session's physical query, with parked vehicles, for everything the view drops, collides or occludes. */
    physicalSolid: (x: number, y: number, z: number) => boolean;
    /** What keeps the own camera off a wall: whole cells, and the boxes that fill only part of a cell. */
    pointSolids: Obstacles;
    /** The session's slopes, which the own camera keeps above as the eye does; none while slopes are off. */
    slopes?: SlopeAt;
    /** The ground the session rests piles on. */
    pileGround?: PileGround;
    /** The ground placed dead bodies lie along; without it they lie level. */
    restingGround?: RestingGround;
    /** The developer's view probes, as the product read them from its page. */
    probes?: ViewProbes;
  },
) => {
  const { config, registry, renderer, meshes, scene, camera, mood, shadows } = engine;
  const graphics = graphicsTuningOf(registry);
  const gpuUploads = createGpuUploads(renderer, graphics.gpuLoadingRealSecondsPerFrame);
  const shadowPrograms = new ShadowPrograms();
  const gpuPrograms = new GpuPrograms(graphics.gpuLoadingRealSecondsPerFrame);
  let programsReady = false;
  let programsStarted = false;
  let programsFinished = false;
  let programFailure: unknown;
  let compiled = 0;
  /** Compiles every program the prepared scene, its shadows and its passes need; resolves once they are built. */
  const compilePrograms = (): Promise<unknown> =>
    Promise.all(
      [
        view.warmUp(),
        gpuUploads?.warmUp(),
        renderer
          ? shadows?.warmUpCasters((root, shadowCamera, point) =>
              shadowPrograms.warmUp(renderer, root, shadowCamera, { point, lighting: scene }),
            )
          : Promise.resolve(),
      ].map((work) =>
        Promise.resolve(work).then(() => {
          compiled += 1;
        }),
      ),
    );
  const drawCounters = config.debug && renderer ? new DrawCounters(renderer) : undefined;
  const dayCycle = requireDayCycle(registry);
  const look = lookDefaultsOf(registry);
  const s = config.scale.blockSize;
  const { gravityMetresPerSimSecondSquared } = playerTuning(registry);
  const models = new ModelLibrary(registry, report, { packAssets: modelFiles }, graphics);
  let pictures: ItemPictures | undefined;
  let skyDome: SkyDome | undefined;
  let skyEnvironment: SkyEnvironment | undefined;
  /** The cloud clock: simulation seconds of the latest `syncWorld`. */
  let simSeconds = 0;
  // Play's look defaults are presentation; benchmark mode never applies them.
  if (renderer) {
    skyDome = createSkyDome(dayCycle.clouds, dayCycle.domeShape);
    scene.add(skyDome.mesh);
    skyEnvironment = createSkyEnvironment(renderer, skyDome.openSky, dayCycle.environment, engine.materialPatches);
    pictures = new ItemPictures(registry, models, claimed(registry.graphics, 'graphics')!.itemPictureCacheCapacity, {
      framing: graphics.itemPicture.framing,
    });
    if (mood === undefined) {
      throw new Error('rendering resources are incomplete');
    }
    if (shadows === undefined) {
      throw new Error('rendering resources are incomplete');
    }
    applyLook(renderer, meshes, lookOf(look));
    setHeightFogTuning(look.heightFog);
    mood.restore(moodOf(look));
    shadows.restore(defaultShadows(graphics.sunShadow));
  }
  const weather: Weather = { ...dayCycle.weather.defaults };
  const playerFigure = claimed(registry.figures, 'player')!;
  const piles = new PileMeshes(s, models, config.seed, meshes);
  const vehicles = new VehicleMeshes(registry, models, s, { finishes: engine.vehicleFinishes, reveal: meshes });
  /** The vehicle the Work on screen last depicted, and what it was drawn from. */
  let depicted: { drawnFrom: readonly unknown[]; depiction: ReturnType<VehicleMeshes['depict']> } | undefined;
  const caseEffects = new CaseEffects(s, gravityMetresPerSimSecondSquared, models);
  const gore = new Gore(s, gravityMetresPerSimSecondSquared, graphics.gore, { seed: config.seed, models });
  const decals =
    engine.scenario && config.authoredDecals
      ? new AuthoredDecals(engine.site?.authoredPlacements ?? [], {
          seed: config.seed,
          blockSize: s,
          ageGameSeconds: engine.scenario.outbreakAgeGameHours,
          limit: engine.scenario.decalLimit,
        })
      : undefined;
  if (decals) {
    scene.add(decals.mesh);
  }
  const cracks = new TerrainCracks({ seed: config.seed, blockSize: s, registry });
  const terrainFire = new TerrainFire();
  scene.add(cracks.mesh, terrainFire.group);
  const itemThrows = new ItemThrows(registry, models, s, config.seed);
  itemThrows.pileFloor = pileGround.floor;
  const targetCell = config.debug
    ? (block: Vec3) => {
        const entity = engine.entities.at(...block);
        return entity !== undefined && engine.registry.furniture.get(entity.type)?.shotTarget === true;
      }
    : undefined;
  const impactEffects = new ImpactEffects(s, targetCell);
  const blastFlashes = new BlastFlashes();
  const leverProps = new LeverProps(s, gravityMetresPerSimSecondSquared, physicalSolid);
  const acidEffects = new AcidEffects(s, gravityMetresPerSimSecondSquared, config.seed, meshes);
  const castShots = new CastShots(s, (shot) => registry.abilities.get(shot.abilityId)!.projectile);
  const turretBeams = new TurretBeams();
  const lightTuning = claimed(registry.senses, 'player')!.light;
  const flashlight = new Flashlight(
    scene,
    lightTuning.renderedBeamLimit,
    lightTuning.illumination.nearFieldMetres,
    probes.torchspill,
  );
  const held = new HeldItems(inventory, models, playerFigure, {
    nearPlaneMetres: engine.camera.near,
    playerViewFovDegrees: graphicsTuningOf(registry).playerViewFovDegrees,
    sunSource: engine.sky.light,
    beams: flashlight.lights,
    patches: engine.materialPatches,
  });
  skyEnvironment?.light(scene);
  skyEnvironment?.light(held.warmUpTarget.scene);
  scene.add(
    caseEffects.mesh,
    impactEffects.group,
    itemThrows.group,
    gore.group,
    blastFlashes.group,
    leverProps.group,
    acidEffects.group,
    castShots.group,
    turretBeams.group,
  );
  // The terrain stays: pagehide is not the end of the view's life. A save checkpoint fires it and play goes on, and
  // the browser can restore the page from bfcache, so freeing the terrain here would leave the view using it freed. A
  // real unload frees the GL context anyway; `ChunkMeshes.dispose` is for a real end of the view.
  const dispose = () => {
    gpuUploads?.dispose();
    shadowPrograms.dispose();
    models.dispose();
    skyEnvironment?.dispose();
    if (skyDome) {
      scene.remove(skyDome.mesh);
      skyDome.dispose();
    }
    pictures?.dispose();
    piles.dispose();
    furniture.dispose();
    fallDrops.dispose();
    placementGhost.dispose();
    instruments.dispose();
    corpses.dispose();
    depicted?.depiction.dispose();
    vehicles.dispose();
    caseEffects.dispose();
    gore.dispose();
    decals?.dispose();
    cracks.dispose();
    terrainFire.dispose();
    impactEffects.dispose();
    itemThrows.dispose();
    blastFlashes.dispose();
    leverProps.dispose();
    cables.dispose();
    acidEffects.dispose();
    castShots.dispose();
    turretBeams.dispose();
    flashlight.dispose();
    lightPool.dispose();
    capsuleShadows.dispose();
    fixtureReach?.dispose();
    held.dispose();
    playerMeshes.dispose();
    avatarMannequin?.dispose();
  };
  page.addEventListener('pagehide', dispose);
  const furniture = new FurnitureMeshes(s, meshes, {
    sectorChunks: graphics.furnitureSectorChunks,
    content: { registry, models },
    lettering,
  });
  const cables = new CableMeshes({
    registry,
    world: engine.simulationWorld,
    inventory,
    blockSize: s,
    gravityMetresPerSimSecondSquared,
    ground: pileGround,
    models,
    reveal: meshes,
  });
  const instruments = new PowerInstruments(s, claimed(registry.inventory, 'player')!.conditionBands, meshes);
  /** A piece drawn away from its place keeps the plugs that are in it, and a turret its head. */
  const movedPiece = (entity: BlockEntity, def: FurnitureDef) =>
    instruments.atRest(entity, def, cables.withPlugs(furniture.pieceMesh(entity, def), entity, def));
  const fallDrops = new FallDrops(
    s,
    gravityMetresPerSimSecondSquared,
    {
      piece: (uid) => {
        const entity = engine.entities.byUid(uid);
        return entity ? movedPiece(entity, engine.entities.defOf(entity)) : undefined;
      },
      pile: (uid) => piles.fallModel(uid),
      terrain: (block) => meshes.blockModel(block, registry),
    },
    {
      mask: (cells) => engine.streamer.maskLanded(cells),
      unmask: (cells) => engine.streamer.unmaskLanded(cells),
    },
  );
  const pieceFalls = engine.entities.falls.reader();
  const terrainFalls = engine.simulationWorld.falls.reader();
  const corpses = new CorpseFigures(s, registry, models, { reveal: meshes, ground: restingGround });
  const carriedPiece = new CarriedPiece(
    inventory.entities,
    movedPiece,
    reachTuning(registry).furnitureMove.carriedView,
    {
      of: (_entity, def) => furniture.modelsOf(def),
      has: (id) => models.has(id),
    },
  );
  held.attach(carriedPiece.group);
  scene.add(carriedPiece.floorGroup);
  const placementGhost = new PlacementGhost(
    (entity, def) => instruments.atRest(entity, def, furniture.pieceMesh(entity, def)),
    graphics.placementGhost,
  );
  scene.add(placementGhost.group);
  const playerMeshes = new PlayerMeshes(s, playerFigure, registry.models, models);
  const heldPoint = new Vector3();
  const updateHeldViews = createHeldViews(inventory, held, playerMeshes);
  let cameraDaylightScale = 1;
  const lightPool = new LightPool(scene, lightTuning, held.warmUpTarget.scene);
  const capsuleShadows = new CapsuleShadows(lightPool.size, lightPool.itemSlots, lightTuning.capsuleShadow);
  engine.materialPatches.add(capsuleShadows.patch);
  const lampViewFrustum = new Frustum();
  const lampViewMatrix = new Matrix4();
  const lampViewPoint = new Vector3();
  const lampCellInView = (point: Vec3) =>
    lampViewFrustum.containsPoint(lampViewPoint.set(point[0] * s, point[1] * s, point[2] * s));
  const fixtureReach = installFixtureReach(engine.materialPatches, lampReach, {
    slots: lightPool.size,
    itemSlots: lightPool.itemSlots,
    blockSize: s,
    tuning: lightTuning.illumination.reach,
  });
  engine.shadows?.attachTorches(flashlight.lights);
  engine.shadows?.attachItems(
    lightPool.lights.slice(0, lightPool.itemSlots),
    () => lightPool.shadowBodies,
    lightTuning.itemShadow,
    () => lightPool.itemVisible,
  );
  lightPool.shareItemShadows();
  scene.add(
    piles.group,
    vehicles.group,
    furniture.group,
    fallDrops.group,
    instruments.group,
    cables.group,
    corpses.group,
    playerMeshes.group,
    modelMaterialWarmUp({
      instanced: true,
      skyAnchored: true,
      finishedVariants: engine.vehicleFinishes?.warmUpVariants,
    }),
  );
  const avatarStudy = createAvatarStudy(scene, s, models, config.debug ? probes.avatarStudy : []);
  const avatarMannequin = createAvatarMannequin(
    scene,
    {
      registry,
      debug: config.debug,
      blockSize: s,
      figure: playerFigure,
      modelDefs: registry.models,
      models,
    },
    probes,
  ); // Both actors implement the same presentation contract. Gameplay keeps synchronous
  // death/sever callbacks so an actor is removed before a subsequent sync/prune.
  const actorMeshes: ActorRenderer =
    config.actors === 'detailed'
      ? new MobActorMeshes(s, 64 + reachTuning(registry).deadBodies.capacity, {
          ...corpseBudget(ragdoll, config.ragdollSweep, graphics.mobActors.maxCorpses, look.mobActors),
          savedBodies: inventory.deadBodies,
          wardrobe: { inventory, models },
          hideWorn: config.hideCrowdWear === true,
          ragdoll: { ...ragdoll, downedDriftMetres: reachTuning(registry).deadBodies.driftMetres },
          handlingReachMetres: reachTuning(registry).reachMetres,
          gravityMetresPerSimSecondSquared,
          canvas: engine.renderer?.domElement,
          reveal: meshes,
          actors: registry.actors,
          actorFigureFiles,
          onBurst: (position, actor) => acidEffects.deathSplash(position, actor),
          bloodiness: (actor) => gore.severity(actor),
        })
      : new ActorMeshes(s, undefined, meshes);
  actorMeshes.hiddenByFall = (actor) => fallDrops.hidesBuriedCells(actor.body.buried);
  actorMeshes.setWorld?.(physicalSolid, s, slopes);
  // Never taken off: the bodies outlive `dispose`, which a page hidden for a checkpoint runs while play goes on.
  engine.simulationWorld.ramps.watch(() => actorMeshes.groundChanged?.());
  scene.add(actorMeshes.group);
  // The shadow passes pick the renderer's figures per light (a no-op for the box fallback).
  engine.shadows?.attachCrowd(actorMeshes);
  const ownFovDegrees = camera.fov;
  /** Widens the camera to put an instrument's field on its picture, and gives the player's own field back after. */
  const frameInstrument = (field: Instrument['field'] | undefined): void => {
    const fov = field ? instrumentFrame(field, camera.aspect).cameraFovDegrees : ownFovDegrees;
    if (camera.fov !== fov) {
      camera.fov = fov;
      camera.updateProjectionMatrix();
    }
  };
  const cameraStepOffset = new StepOffset(playerTuning(registry).stepHeight);
  const damageFeedback = new DamageFeedback(look.damageFeedback);
  const painCue = new PainCue(look.painCue);
  let cameraRoll = 0;
  let sourceEyeMetres: Vec3 | undefined;
  let thirdPerson = false;
  /** A detached view leaves the player's own view (arms, held item, vignettes) with the avatar. */
  let detached = false;
  /** The camera stands at the avatar's eyes, so it leaves out what the avatar hides from its own view. */
  let fromOwnEyes = true;
  let meleeRecoilStrength = 0;
  let meleeRecoilTime = 0;
  let meleeRecoilDuration = 0;
  let deflectRise = 0;
  let deflectTime = 0;
  let deflectDuration = 0;
  const updateThirdPersonCamera = ({
    eye,
    stepOffset,
    yaw,
    orbit,
  }: {
    readonly eye: Vec3;
    readonly stepOffset: number;
    readonly yaw: number;
    readonly orbit?: { readonly yaw: number; readonly pitch: number };
  }): void => {
    const steppedEye: Vec3 = [eye[0], eye[1] + stepOffset / s, eye[2]];
    const [cx, cy, cz] = thirdPersonCameraPosition({
      eye: steppedEye,
      yaw,
      blockSize: s,
      isSolid: physicalSolid,
      ...(orbit ? { orbit } : {}),
    });
    camera.position.set(cx * s, cy * s, cz * s);
    camera.lookAt(eye[0] * s, eye[1] * s + stepOffset - THIRD_PERSON_TARGET_DROP, eye[2] * s);
  };
  const updateFirstPersonCamera = (position: Readonly<Vec3>, pitch: number, yaw: number): void => {
    camera.position.set(position[0] * s, position[1] * s, position[2] * s);
    camera.rotation.copy(cameraRotation(pitch, yaw, cameraRoll));
  };

  /** How far, in blocks, the sighted camera sits from the hip eye at the frame's share of the aim. */
  const adsCameraOffset = (frame: PlayCameraFrame): Vec3 => {
    const { ads, yaw, pitch, stance } = frame;
    if (!ads) {
      return [0, 0, 0];
    }
    // The camera rides the aim's share between the hip eye (already `eye` at aim 0) and the sighted
    // camera eye, so the view slides onto the sight line instead of cutting to it.
    const sightedAds = { ...ads, aim: 1 };
    const pose = playerLookPose({
      figure: playerFigure,
      models: registry.models,
      pitch,
      stance,
      ads: sightedAds,
      ...(frame.stancePose ? { stancePose: frame.stancePose } : {}),
      stanceValue: frame.stanceValue,
      lean: frame.lean,
      lying: { lie: frame.lie, yaw },
    });
    const placed = adsCameraEye({ figure: playerFigure, pose, ads: sightedAds });
    const aim = frame.adsAim ?? 1;
    const delta = placed.eye.map((value, axis) => (value - pose.eye[axis]!) * aim) as Vec3;
    const upright: Vec3 = [
      (delta[0] * Math.cos(yaw) + delta[2] * Math.sin(yaw)) / s,
      delta[1] / s,
      (-delta[0] * Math.sin(yaw) + delta[2] * Math.cos(yaw)) / s,
    ];
    return frame.lie ? laidAlongGround(frame.lie, upright) : upright;
  };
  /** The player's own camera, in blocks: the eye moved by step smoothing and the ADS offset, then kept from walls. */
  const ownCameraPosition = (frame: PlayCameraFrame, stepOffset: number): Vec3 => {
    const ads = adsCameraOffset(frame);
    const posed: Vec3 = [frame.eye[0] + ads[0], frame.eye[1] + stepOffset / s + ads[1], frame.eye[2] + ads[2]];
    return frame.noclip
      ? posed
      : clearOwnCamera({
          body: frame.body,
          posed,
          camera,
          padMetres: graphics.cameraWallPadMetres,
          blockSize: s,
          isSolid: pointSolids.isSolid,
          partial: pointSolids.partial,
          vehicles: pointSolids.vehicles,
          slopes,
        });
  };

  let nightVision: NightVision | undefined;
  const updateFlare = createNightVisionFlareUpdate({
    mood,
    pool: lightPool,
    fireballs: () => blastFlashes.fireballs(),
    camera,
    isSolid: physicalSolid,
    blockSize: s,
  });

  /** Steps the hit and pain cues; a paused game starts no new pain pulse, and the one under way fades out. */
  const stepBodyCues = (dt: number, paused: boolean, viewDetached: boolean, painTier: PlayCameraFrame['painTier']) => {
    const pain = painCue.step(dt, paused ? undefined : painTier);
    engine.mood?.setPainDesaturation(viewDetached ? 0 : pain.desaturation);
    return damageFeedback.step(dt, pain.settle);
  };

  // The pictures' programs come last, with nothing of the world's left queued: a link check waits behind whatever the
  // GPU process still has.
  const uploadedThenLinked = (): boolean =>
    (gpuUploads?.step([scene, held.warmUpTarget.scene]) ?? true) &&
    (pictures?.warmUpWorkView(graphics.siteMark.color) ?? true);

  const view = {
    models,
    pictures,
    get drawSubmission() {
      return drawCounters?.snapshot ?? null;
    },
    piles,
    vehicles,
    caseEffects,
    gore,
    itemThrows,
    impactEffects,
    blastFlashes,
    leverProps,
    acidEffects,
    castShots,
    /** The beam of a turret's shot, looked as the turret's own content says. */
    turretFired: (shot: FiredBeam & { readonly entityUid: number }) => {
      const piece = engine.entities.byUid(shot.entityUid);
      const headLook = piece && engine.entities.defOf(piece).power?.instruments;
      if (headLook?.kind === 'turret') {
        turretBeams.fired(shot, headLook.beam);
      }
    },
    furniture,
    cables,
    placementGhost,
    /** A piece drawn away from the world as it stands, with its instruments as the world shows them; its drawer disposes it. */
    pieceDepiction: (entity: BlockEntity, def: FurnitureDef) =>
      instruments.depicted(entity, furniture.pieceMesh(entity, def)),
    /**
     * A vehicle drawn away from the world, drawn again only once `drawnFrom` differs, as a build has many parts and
     * the screen draws it on every redraw. The view keeps and frees it, so its drawer's disposal does nothing.
     */
    vehicleDepiction: (drawnFrom: readonly unknown[], parts: () => readonly DrawnPart[]) => {
      if (!depicted?.drawnFrom.every((value, at) => value === drawnFrom[at])) {
        depicted?.depiction.dispose();
        depicted = { drawnFrom, depiction: vehicles.depict(parts()) };
      }
      return { model: depicted.depiction.model, dispose: () => undefined };
    },
    modelsVersion: () => models.version,
    playerMeshes,
    avatarMannequin,
    held,
    flashlight,
    lightPool,
    capsuleShadows,
    actorMeshes,
    weather,
    dispose,
    get cameraRoll() {
      return cameraRoll;
    },
    damage: (amount: number) => damageFeedback.hit(amount),
    recoil: (impulse: number) => {
      meleeRecoilStrength = Math.max(0, Math.min(1, impulse / 12));
      meleeRecoilDuration = 0.08;
      meleeRecoilTime = meleeRecoilDuration;
    },
    // A block shares the hit recoil so a parried blow jolts the held weapon the same way; the hurt flash
    // separately scales with whatever damage got through. A zero-strength or zero-duration cue leaves the envelope alone, and a
    // finished envelope's strength is not carried into the next one. The arm rise is its own envelope with the same
    // rules, because it outlasts the jolt.
    block: ({ strength, realSeconds, rise, riseRealSeconds }: BlockJolt) => {
      const cue = Math.max(0, Math.min(1, strength));
      if (cue > 0 && realSeconds > 0) {
        meleeRecoilStrength = meleeRecoilTime > 0 ? Math.max(meleeRecoilStrength, cue) : cue;
        meleeRecoilDuration = realSeconds;
        meleeRecoilTime = realSeconds;
      }
      if (rise > 0 && riseRealSeconds > 0) {
        deflectRise = deflectTime > 0 ? Math.max(deflectRise, rise) : rise;
        deflectDuration = riseRealSeconds;
        deflectTime = riseRealSeconds;
      }
    },
    syncWorld: ({
      calendar,
      time,
      playerEye,
      playerChest,
      lastActorStep,
      lastBackgroundStep,
      dt,
      entities,
      actors,
      acidGlobs,
      acidPuddles,
      castProjectiles,
      frozen,
      perceptionLabels,
      seatedVehicleId,
    }: PlayWorldFrame) => {
      itemThrows.update(time, inventory);
      blastFlashes.update(dt);
      leverProps.update(dt);
      acidEffects.sync(acidGlobs, acidPuddles, registry.actors, dt);
      acidEffects.syncDroplets(actorMeshes.anchors?.() ?? [], dt);
      castShots.sync(castProjectiles, frozen ? 0 : Math.min(time - lastActorStep, 1 / ACTIVE_ACTOR_RATE), dt);
      turretBeams.sync(dt);
      const hour = hourOfDay(calendar);
      const sky = skyInWeather(skyAt(hour, dayCycle), weather, dayCycle.weather);
      piles.sync(inventory, new Set([...itemThrows.hiddenItemUids, ...fallDrops.hiddenItemUids]), pileGround);
      leverProps.launchLit((uid) => itemThrows.drawn(uid) ?? piles.drawnModel(uid));
      vehicles.sync(inventory, time, seatedVehicleId);
      fallDrops.read([...pieceFalls.read(), ...terrainFalls.read()]);
      fallDrops.update(dt);
      piles.sync(inventory, new Set([...itemThrows.hiddenItemUids, ...fallDrops.hiddenItemUids]), pileGround);
      furniture.sync(entities, poweredLights(), fallDrops.hiddenPieceUids);
      instruments.sync(entities, instrumentRead, time, fallDrops.hiddenPieceUids);
      cables.sync(dt, fallDrops.hiddenPieceUids);
      corpses.sync(inventory);
      decals?.sync(entities);
      cracks.sync(engine.simulationWorld, engine.isOpaque, meshes);
      terrainFire.sync(engine.simulationWorld.fire.cells(), engine.isOpaque, s, lightTuning.terrainFire);
      const alpha = Math.max(0, Math.min(1, (time - lastActorStep) * 20));
      const backgroundAlpha = Math.max(0, Math.min(1, (time - lastBackgroundStep) * BACKGROUND_ACTOR_RATE));
      actorMeshes.setCamera?.(camera);
      actorMeshes.setPlayerEyePosition?.(playerEye, playerTuning(registry).sprint);
      actorMeshes.setPlayerChestPosition?.(playerChest);
      actorMeshes.setPerceptionLabels?.(perceptionLabels);
      actorMeshes.sync(actors, dt, alpha, frozen, backgroundAlpha, time);
      simSeconds = time;
      return { sky };
    },
    prepareLighting: (sky: ReturnType<typeof skyInWeather>, now: RealTimestamp) => {
      const cameraPosition: Vec3 = [camera.position.x, camera.position.y, camera.position.z];
      const skyVisibility = engine.skylight?.at(cameraPosition) ?? 1;
      applySky(engine.sky, sky, skyVisibility);
      skyDome?.update({ sky, simSeconds, camera, skyVisibility });
      skyEnvironment?.refresh(sky, now);
      skyDome?.setHidden(engine.mood?.crackCheck ?? false);
      engine.mood?.setSky(sky, skyVisibility);
      cameraDaylightScale = flashlightDaylightScale(sky, skyVisibility);
      engine.skylight?.setDaylight(sky);
      engine.vehicleFinishes?.update(sky);
      flashlight.daylightScale = engine.skylight ? 1 : flashlightDaylightScale(sky);
      flashlight.shadowsAllowed = engine.shadows?.torchOn ?? false;
    },
    updateShadows: (sky: ReturnType<typeof skyInWeather>) => {
      engine.shadows?.update(sunShadowStrength(sky.lightIntensity), camera.position);
    },
    updateCamera: (frame: PlayCameraFrame, damage: HTMLElement) => {
      const {
        dt,
        body,
        paused,
        noclip,
        yaw,
        pitch,
        stridePhase,
        stance,
        eye,
        detachedView,
        sightImpaired,
        headYaw = 0,
        headPitch = 0,
      } = frame;
      thirdPerson = frame.thirdPerson === true && detachedView === undefined;
      const offset = cameraStepOffset.update(
        [body.pos[0] * s, body.pos[1] * s, body.pos[2] * s],
        body.onGround,
        dt,
        noclip,
      );
      const travel = Math.hypot(body.vel[0], body.vel[2]) * s * dt;
      const moving = travel > 0.001 && !paused;
      const gaitPhase = stridePhase * Math.PI * 2;
      detached = detachedView !== undefined;
      fromOwnEyes = looksFromOwnEyes(detachedView, thirdPerson);
      playerMeshes.sync({
        body,
        yaw,
        stepOffset: offset,
        gaitPhase,
        moving,
        stance,
        ...(frame.stancePose ? { stancePose: frame.stancePose } : {}),
        stanceValue: frame.stanceValue,
        ...(frame.soleLiftMetres === undefined ? {} : { soleLiftMetres: frame.soleLiftMetres }),
        ads: frame.ads,
        lean: frame.lean,
        lie: frame.lie,
        seat: frame.seat,
        dt,
        inventory,
        eye,
        pitch,
        headYaw,
        headPitch,
        thirdPerson: thirdPerson || detached,
        clearHeldPoint: frame.clearHeldPoint,
      });
      avatarStudy.sync({ bodyPosition: body.pos, yaw, stepOffset: offset, visible: thirdPerson || detached });
      avatarMannequin?.sync(body.pos, yaw, dt);
      sourceEyeMetres = [eye[0] * s, eye[1] * s + offset, eye[2] * s];
      const feedback = stepBodyCues(dt, paused, detachedView !== undefined, frame.painTier);
      cameraRoll = leanCameraRoll(frame, feedback.roll);
      if (thirdPerson) {
        updateThirdPersonCamera({
          eye,
          stepOffset: offset,
          yaw,
          orbit: frame.thirdPersonOrbit ?? { yaw: yaw + headYaw, pitch: headPitch },
        });
      } else if (detachedView) {
        updateFirstPersonCamera(detachedView.position, detachedView.pitch, detachedView.yaw);
      } else {
        updateFirstPersonCamera(ownCameraPosition(frame, offset), pitch + headPitch, yaw + headYaw);
      }
      frameInstrument(detachedView?.instrument);
      damage.style.opacity = damageOpacity(detached, feedback.vignetteOpacity, sightImpaired);
      nightVision = setViewEffects(engine.mood, frame);
    },
    updateHeld: (
      dt: number,
      pose: MeleePoseFrame,
      light: Item | undefined,
      handling: PlayHeldFrame['handling'] = { firearms: [] },
    ) => {
      meleeRecoilTime = Math.max(0, meleeRecoilTime - dt);
      const recoil =
        meleeRecoilDuration > 0
          ? meleeRecoilStrength * Math.max(0, Math.min(1, meleeRecoilTime / meleeRecoilDuration))
          : 0;
      deflectTime = Math.max(0, deflectTime - dt);
      const lift =
        deflectDuration > 0 && deflectTime > 0
          ? deflectRise * Math.sin(Math.PI * (1 - deflectTime / deflectDuration))
          : 0;
      const carried = inventory.entities.carrying();
      carriedPiece.update(dt, camera.quaternion, s, carried?.floorLocked ? handling.floorPlacement : undefined);
      updateHeldViews(camera, pose, recoil, { ...handling, dt, lift, ...(sourceEyeMetres ? { sourceEyeMetres } : {}) });
      cables.syncHeld((item) => (playerMeshes.heldPositionOf(item, heldPoint) ? heldPoint : undefined));
      flashlight.update({ registry, lit: light, held: playerMeshes, camera, inventory, piles });
      lampReach?.beginViewFrame(lightTuning.illumination.reach.viewRaysPerFrame);
      lampViewFrustum.setFromProjectionMatrix(
        lampViewMatrix.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse),
      );
      const lampCamera: Vec3 = [camera.position.x / s, camera.position.y / s, camera.position.z / s];
      lightPool.update(inventory, {
        held: playerMeshes,
        piles,
        camera,
        blockSize: s,
        daylightScale: cameraDaylightScale,
        worldDaylightScale: engine.skylight ? 1 : cameraDaylightScale,
        meetsView: (source) => lampReach?.meetsView(source, lampCamera, lampCellInView) ?? true,
        fixtures: poweredLights(),
        fires: terrainFire.lights(),
        glows: [...acidGlows(actorMeshes.anchors?.() ?? []), ...castShots.glows(), ...turretBeams.glows()],
      });
      fixtureReach?.update(lightPool.reachSlots);
      const capsuleStartedRealMs = performance.now();
      capsuleShadows.update(
        lightPool.lights,
        actorMeshes.capsuleBodies?.() ?? [],
        camera.matrixWorldInverse,
        capsuleStartedRealMs,
      );
      updateFlare(nightVision, dt);
    },
    /** Poses the held views after the camera, so they follow this frame's view rather than the last one's. */
    poseFrame: (cameraFrame: PlayCameraFrame, damage: HTMLElement, heldFrame: PlayHeldFrame) => {
      view.updateCamera(cameraFrame, damage);
      camera.updateMatrixWorld();
      view.updateHeld(cameraFrame.dt, heldFrame.pose, heldFrame.light, heldFrame.handling);
    },
    render: (): number | null => {
      if (!renderer) {
        return null;
      }
      if (!mood) {
        return null;
      }
      const start = performance.now();
      const ownView = !(thirdPerson || detached);
      if (fromOwnEyes) {
        camera.layers.disable(PLAYER_SELF_MASK_LAYER);
      } else {
        camera.layers.enable(PLAYER_SELF_MASK_LAYER);
      }
      drawCounters?.begin();
      try {
        actorMeshes.uploadPoses?.(renderer);
        mood.render(
          () => {
            if (ownView) {
              held.render(renderer, camera, engine.sky);
            }
          },
          ownView ? held.opticLensFrame : undefined,
        );
      } finally {
        drawCounters?.end();
      }
      return performance.now() - start;
    },
    /**
     * Starts compiling while the world streams in. Only a head start: `prepareFirstFrame` compiles the prepared scene
     * again, which builds only what arrived or changed since, so the first frame's programs are the same.
     */
    startWarmUp: (): void => {
      phases.mark('shader warm-up start');
      compilePrograms()
        .then(() => phases.mark('shader head start compiled'))
        .catch((error: unknown) => {
          programFailure = error;
        });
    },
    loadingProgress: (): number =>
      compiled + gpuPrograms.completed + (gpuUploads?.completed ?? 0) + (pictures?.warmUpCompleted ?? 0),
    prepareFirstFrame: (): boolean => {
      if (renderer?.getContext().isContextLost()) {
        throw new Error('Graphics context lost during world loading');
      }
      if (programFailure !== undefined) {
        throw programFailure;
      }
      if (!programsStarted) {
        programsStarted = true;
        // Already marked when the head start ran, so the warm-up measure spans all compiling and link checks.
        phases.mark('shader warm-up start');
        phases.mark('shader prepared-scene compile start');
        compilePrograms()
          .then(() => {
            programsReady = true;
            phases.mark('shader prepared-scene compiled');
          })
          .catch((error: unknown) => {
            programFailure = error;
          });
      }
      const linked = !renderer || gpuPrograms.step(renderer);
      if (!(programsReady && linked)) {
        return false;
      }
      if (!programsFinished) {
        programsFinished = true;
        performance.measure(
          'deadvox load: shader warm-up',
          phases.mark('shader warm-up start'),
          phases.mark('shader warm-up end'),
        );
      }
      return uploadedThenLinked();
    },
    warmUp: () => {
      if (!mood) {
        return Promise.resolve();
      }
      if (!shadows) {
        return Promise.resolve();
      }
      engine.materialPatches.apply(scene);
      engine.materialPatches.apply(held.warmUpTarget.scene);
      return shadows.warmUp(mood, [{ scene, camera }, held.warmUpTarget]);
    },
  };
  return view;
};
