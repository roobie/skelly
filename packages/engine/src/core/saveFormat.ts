import { BODY_PLANS } from './actorModels.ts';
import { ActorSpawner } from './actorSpawns.ts';
import type { ActorState } from './actorState.ts';
import type { ActorSystemState } from './actorSystem.ts';
import { HORDE_MODES, type HordeState } from './agentHorde.ts';
import { type AimSnapshotState, assertAimState, assertAimWobbleNoiseState, assertBreathHoldState } from './aim.ts';
import type { BlockEntityState } from './blockEntities.ts';
import { BODY_REGIONS, TOUCHES } from './body.ts';
import { getBuildRevision } from './buildInfo.ts';
import {
  canonicalJsonBytes as canonicalBytes,
  canonicalJsonObject,
  canonicalJsonAt as canonicalStringify,
  decodeCanonicalNumbers as decodeNumberTags,
} from './canonicalJson.ts';
import { validCastProjectileState, validCastVolleyState } from './castVolleys.ts';
import { assertClockHistory, type ClockSettings, calendarAt, SPAWN_TIME_NAMES } from './clock.ts';
import { compareCodeUnits } from './codeUnitOrder.ts';
import { CHUNK, CHUNK_VOLUME } from './coords.ts';
import { validFaceAnchor } from './faceAnchor.ts';
import { assertFirearmState } from './firearmState.ts';
import { FOOD_EXPOSURE_DENOMINATOR, foodMillisecondsAt } from './food.ts';
import type { InventoryState } from './inventory.ts';
import type { ItemState } from './items.ts';
import { itemIds as collectItemIds, savedItemTree } from './itemTree.ts';
import { alwaysRunsAt1x, isStrikeJob, validateLongJob } from './longAction.ts';
import { MELEE_MOTIONS } from './meleeMotion.ts';
import { MELEE_PROFILES } from './meleePose.ts';
import type { PlayerCombatState } from './playerCombat.ts';
import { nextStance, PLAYER_STANCES } from './playerStance.ts';
import { memberKeysMatch } from './savedParticipation.ts';
import type { SaveSnapshot } from './saveState.ts';
import { assertScenarioRun } from './scenarioRun.ts';
import { SKILL_LEVEL_LEGENDARY, SKILL_LEVEL_MIN } from './skillLevels.ts';
import { freezeSnapshot } from './snapshotData.ts';
import { TREE_SHAPES } from './treeShapes.ts';
import { assertSavedVehicleState, type SavedVehiclesState } from './vehicleInstances.ts';
import { applyPose } from './vehiclePose.ts';
import type { SavedChunk, SavedColumn } from './world.ts';
import type { WorldDestination } from './worldDestination.ts';
import { regionIndex, WORLD_REGION_METRES } from './worldRegion.ts';

/** Disk-format API. The implementation is data-only and safe to use in Node, workers, and browsers. */
export interface SaveVersionComponents {
  simulationHash: string;
  schemaVersion: number;
  generators: Record<string, string>;
  contentPacks: { id: string; version: string; canonicalHash: string }[];
}

export interface SaveVersionIdentity {
  digest: string;
  components: SaveVersionComponents;
  /** Informational only; unlike the simulation fingerprint, this never gates compatibility. */
  buildRevision: string;
}

export interface SaveWorldOptions {
  startId: string;
  blockSize: number;
  site: string;
  storeys: number;
  density: number | null;
}

export interface SaveWorldIdentity extends SaveWorldOptions {
  seed: number;
  clock: ClockSettings;
}

export type SaveContentKind =
  | 'start'
  | 'block'
  | 'item'
  | 'furniture'
  /** A furniture type that keeps food cold. */
  | 'coldStore'
  | 'boarding'
  | 'climbable'
  | 'actor'
  | 'actorOutfit'
  | 'outfitMix'
  | 'sound'
  | 'damageKind'
  | 'meleeDamageKind'
  | 'scheduler'
  | 'skill'
  | 'attribute'
  | 'recipe'
  | 'ability'
  | 'pool'
  | 'scenario'
  | 'vehicleBlueprint'
  | 'wearSlot';
/** A wear slot is valid only for its occupant, so its query cannot omit the item. */
export type SaveContentQuery =
  | [kind: 'wearSlot', id: string, item: ItemState]
  | [kind: Exclude<SaveContentKind, 'wearSlot'>, id: string, item?: ItemState | undefined];
export type SaveContentLookup = (...query: SaveContentQuery) => boolean;

export interface EncodeSaveOptions {
  /** Slot owner supplies a strictly increasing safe-integer generation; the codec has no storage state. */
  generation: number;
  /** Omit in the built game to use its injected simulation fingerprint and pack identities. */
  version?: SaveVersionComponents;
  /** Git revision is diagnostic metadata only and is not part of the compatibility digest. */
  buildRevision?: string;
  worldOptions: SaveWorldOptions;
  /** Storage supplies Unix-epoch real milliseconds; replay and synthetic encodes use the epoch to stay deterministic. */
  savedAtRealMs?: number;
  maxPayloadBytes?: number;
}

export interface DecodeSaveOptions {
  addressedWorld?: string;
  /** Omit in the built game to compare against its injected simulation fingerprint and pack identities. */
  version?: SaveVersionComponents;
  /** Running revision is shown in refusal messages but never gates compatibility. */
  buildRevision?: string;
  contentLookup: SaveContentLookup;
  /** Bounds the decompressed payload, so it is enforced while inflating. */
  maxPayloadBytes?: number;
}

export interface DecodedSave {
  snapshot: Readonly<SaveSnapshot>;
  versionIdentity: SaveVersionIdentity;
  generation: number;
  worldOptions: SaveWorldIdentity;
  savedAtRealMs: number;
}

interface EncodedChunk extends SavedChunk {
  cx: number;
  cz: number;
  order: number;
}

interface Region {
  vehicles: { order: number; id: number; vehicle: SavedVehiclesState['instances'][number]['vehicle'] }[];
  chunks: EncodedChunk[];
  actors: { order: number; id: number; actor: ActorState }[];
  entities: { order: number; entity: BlockEntityState }[];
  piles: { order: number; pile: InventoryState['piles'][number] }[];
  mounted: { order: number; mounted: InventoryState['mounted'][number] }[];
}

interface WirePayload {
  savedAtRealMs: number;
  world: {
    id: string;
    name?: string;
    options: SaveWorldIdentity;
    power?: SaveSnapshot['world']['power'];
    vehicleMotion?: SaveSnapshot['world']['vehicleMotion'];
    regions: Record<string, Region>;
    actorSystem: {
      nextEntityId: number;
      nextPuddleId: number;
      hordes: HordeState[];
      acidGlobs: ActorSystemState['acidGlobs'];
      acidPuddles: ActorSystemState['acidPuddles'];
      castVolleys: ActorSystemState['castVolleys'];
      castProjectiles: ActorSystemState['castProjectiles'];
    };
    vehiclesNextId: number;
    vehiclesEnded: string[];
    vehiclesUnsettled: number[];
    vehiclesSwings: SaveSnapshot['world']['vehicles']['swings'];
    blockEntitiesNextUid: number;
    spawned: string[];
    actorSpawnEligibility: SaveSnapshot['world']['actorSpawnEligibility'];
    rolledColumns: string[];
    blockDamage: SaveSnapshot['world']['blockDamage'];
    fire: SaveSnapshot['world']['fire'];
    rubble: SaveSnapshot['world']['rubble'];
    support: SaveSnapshot['world']['support'];
    dug: SaveSnapshot['world']['dug'];
  };
  character: {
    id: string;
    scenarioRun: SaveSnapshot['character']['scenarioRun'];
    simulation: Omit<SaveSnapshot['character']['simulation'], 'seed' | 'clock'>;
    player: SaveSnapshot['character']['player'];
    aim: AimSnapshotState;
    inventory: Omit<InventoryState, 'piles' | 'entities' | 'mounted'>;
    progression: SaveSnapshot['character']['progression'];
    longAction: SaveSnapshot['character']['longAction'];
    playerCombat: PlayerCombatState;
    lightUid: number | null;
    quickbar: (number | null)[];
    handling: SaveSnapshot['character']['handling'];
    playerAudio: SaveSnapshot['character']['playerAudio'];
  };
}

interface Envelope {
  magic: 'SKELLY_SAVE';
  schemaVersion: number;
  versionIdentity: SaveVersionIdentity;
  generation: number;
  payloadByteLength: number;
  checksum: string;
  payload: WirePayload;
}

const MAGIC = 'SKELLY_SAVE';
export const SAVE_SCHEMA_VERSION = 126;
export const DEFAULT_MAX_PAYLOAD_BYTES = 50 * 1024 * 1024;
const ID = /^[a-z0-9_]+$/;
const HASH = /^[0-9a-f]{64}$/;
const REGION_KEY = /^(0|-?[1-9]\d*),(0|-?[1-9]\d*)$/;

// `vite.config.ts` supplies source, Git diagnostic, and canonical per-pack identities.
declare const __SKELLY_SIMULATION_HASH__: string;
declare const __SKELLY_CONTENT_PACKS__: SaveVersionComponents['contentPacks'];

function defaultVersion(): SaveVersionComponents {
  try {
    return {
      simulationHash: __SKELLY_SIMULATION_HASH__,
      schemaVersion: SAVE_SCHEMA_VERSION,
      generators: {
        worldgen: 'worldgen-v3',
        ...Object.fromEntries(
          Object.entries(BODY_PLANS).map(([plan, capability]) => [`bodyPlan.${plan}`, capability.generator]),
        ),
      },
      contentPacks: __SKELLY_CONTENT_PACKS__,
    };
  } catch (error) {
    throw new Error('Explicit save version components are required outside a Vite build', { cause: error });
  }
}

type Schema =
  | { kind: 'string'; nonEmpty?: boolean; id?: boolean }
  | { kind: 'number'; integer?: boolean; safe?: boolean; min?: number; max?: number }
  | { kind: 'boolean' }
  | { kind: 'enum'; values: readonly (string | number | boolean)[] }
  | { kind: 'array'; item: Schema; minLength?: number; maxLength?: number }
  | { kind: 'tuple'; items: readonly Schema[] }
  | { kind: 'object'; fields: Record<string, Schema> }
  | { kind: 'optional'; schema: Schema }
  | { kind: 'nullable'; schema: Schema }
  | { kind: 'record'; value: Schema; key?: Schema }
  | { kind: 'union'; variants: readonly Schema[] }
  | { kind: 'lazy'; get: () => Schema }
  | { kind: 'json' };

const str = (options: Omit<Extract<Schema, { kind: 'string' }>, 'kind'> = {}): Schema => ({
  kind: 'string',
  ...options,
});
const num = (options: Omit<Extract<Schema, { kind: 'number' }>, 'kind'> = {}): Schema => ({
  kind: 'number',
  ...options,
});
const bool: Schema = { kind: 'boolean' };
const enumeration = (values: readonly (string | number | boolean)[]): Schema => ({ kind: 'enum', values });
const arr = (item: Schema, minLength?: number): Schema => ({
  kind: 'array',
  item,
  ...(minLength === undefined ? {} : { minLength }),
});
const tuple = (...items: Schema[]): Schema => ({ kind: 'tuple', items });
const obj = (fields: Record<string, Schema>): Extract<Schema, { kind: 'object' }> => ({ kind: 'object', fields });
const opt = (schema: Schema): Schema => ({ kind: 'optional', schema });
const nullable = (schema: Schema): Schema => ({ kind: 'nullable', schema });
const record = (value: Schema, key?: Schema): Schema => ({
  kind: 'record',
  value,
  ...(key ? { key } : {}),
});
const union = (...variants: Schema[]): Schema => ({ kind: 'union', variants });
const lazy = (get: () => Schema): Schema => ({ kind: 'lazy', get });
const anyJson: Schema = { kind: 'json' };

const finite = num();
const safeInt = num({ integer: true, safe: true });
const positiveInt = num({ integer: true, safe: true, min: 1 });
const nonNegativeInt = num({ integer: true, safe: true, min: 0 });
const skillLevel = num({ integer: true, safe: true, min: SKILL_LEVEL_MIN, max: SKILL_LEVEL_LEGENDARY });
const nonNegative = num({ min: 0 });
const positive = num({ min: Number.MIN_VALUE });
const progression = obj({
  handedness: enumeration(['right', 'left']),
  members: obj({ attributes: arr(str({ nonEmpty: true })), skills: arr(str({ nonEmpty: true })) }),
  attributes: record(positive),
  skills: record(skillLevel),
  practice: record(nonNegative),
  waitingPractice: record(arr(obj({ tier: skillLevel, amount: nonNegative }))),
  learnedRecipes: arr(str({ nonEmpty: true })),
  abilities: record(obj({ level: nonNegativeInt, practice: nonNegative })),
  pools: record(obj({ amount: nonNegative, depletionDelayRemainingSimSeconds: nonNegative })),
  climbed: obj({ places: arr(tuple(finite, finite)), slept: nonNegative }),
});
const vec3 = tuple(finite, finite, finite);
const acidGlob = obj({
  source: positiveInt,
  type: str({ id: true }),
  move: str({ id: true }),
  pos: vec3,
  velocity: vec3,
  damage: nonNegative,
  puddleDamagePerSimSecond: nonNegative,
  regionRoll: num({ min: 0, max: 0.999_999_999_999_999_9 }),
});
const acidPuddle = obj({
  id: nonNegativeInt,
  type: str({ id: true }),
  pos: vec3,
  remainingSimSeconds: positive,
  damagePerSimSecond: nonNegative,
});
const castPoint = obj({ x: finite, y: finite, z: finite });
// Field bounds beyond these shapes, and the request's own consistency, are `castVolleys.ts`'s to judge.
const castVolley = obj({
  request: obj({
    verb: enumeration(['projectileVolley']),
    casterId: str({ nonEmpty: true }),
    abilityId: str({ id: true }),
    sourceItemUid: nonNegativeInt,
    hand: enumeration(['left', 'right']),
    abilityLevel: nonNegativeInt,
    origin: castPoint,
    aim: castPoint,
    count: positiveInt,
    intervalSimSeconds: nonNegative,
    speedMetresPerSimSecond: positive,
    rangeMetres: positive,
    damage: nonNegative,
    damageKind: str({ id: true }),
  }),
  launched: nonNegativeInt,
  nextLaunchInSimSeconds: nonNegative,
});
const castProjectile = obj({
  casterId: str({ nonEmpty: true }),
  abilityId: str({ id: true }),
  damageKind: str({ id: true }),
  damage: nonNegative,
  pos: vec3,
  direction: vec3,
  speedMetresPerSimSecond: positive,
  rangeMetres: positive,
  remainingMetres: positive,
});
const bodyRegionValues = BODY_REGIONS;
const body = obj({
  pos: vec3,
  vel: vec3,
  halfWidth: positive,
  halfDepth: opt(positive),
  height: positive,
  onGround: bool,
  buried: opt(arr(tuple(safeInt, safeInt, safeInt), 1)),
});
const needs = obj({
  calories: num({ min: 0, max: 100 }),
  hydration: num({ min: 0, max: 100 }),
  fatigue: nonNegative,
});
const bodyRegionDamage = obj({
  head: num({ min: 0, max: 100 }),
  torso: num({ min: 0, max: 100 }),
  leftArm: num({ min: 0, max: 100 }),
  rightArm: num({ min: 0, max: 100 }),
  leftLeg: num({ min: 0, max: 100 }),
  rightLeg: num({ min: 0, max: 100 }),
});
const bodyWound = nullable(
  obj({
    bleeding: nonNegative,
    infection: enumeration(['none', 'early', 'advanced', 'resolved']),
    infectionGameSeconds: nonNegative,
    infectionAtRisk: bool,
  }),
);
const bodyWounds = obj({
  head: bodyWound,
  torso: bodyWound,
  leftArm: bodyWound,
  rightArm: bodyWound,
  leftLeg: bodyWound,
  rightLeg: bodyWound,
});
const bodyState = obj({
  health: num({ min: 0, max: 100 }),
  blood: num({ min: 0, max: 100 }),
  shock: num({ min: 0, max: 100 }),
  knockoutElapsed: nonNegative,
  regionDamage: bodyRegionDamage,
  wounds: bodyWounds,
  pain: obj({
    acute: nonNegative,
    doses: arr(obj({ item: str({ nonEmpty: true }), elapsedGameSeconds: nonNegative })),
  }),
});
const scheduler = obj({
  time: nonNegative,
  registrations: arr(str({ nonEmpty: true })),
  systems: arr(obj({ id: str({ nonEmpty: true }), done: nonNegative, ticks: nonNegativeInt })),
});
const clock = obj({
  ratio: positive,
  start: nonNegative,
  earlierPaces: opt(arr(obj({ ratio: positive, untilSimTimestamp: nonNegative }), 1)),
});
const simulationFields = {
  time: nonNegative,
  enteredAt: nonNegative,
  scheduler,
  needs,
  body: bodyState,
  exposures: obj({
    simTimestamp: nonNegative,
    nextId: nonNegativeInt,
    exposures: arr(
      obj({
        region: enumeration(BODY_REGIONS),
        kind: str({ id: true }),
        damage: nonNegative,
        roll: num({ min: 0, max: 1 }),
        infectionRoll: num({ min: 0, max: 1 }),
        infectionAtRisk: opt(bool),
        openedTier: opt(nonNegativeInt),
        sources: arr(
          obj({
            id: str({ nonEmpty: true }),
            cause: str({ nonEmpty: true }),
            rate: nonNegative,
            remaining: opt(positive),
            touch: opt(enumeration(TOUCHES)),
          }),
        ),
      }),
    ),
  }),
  compression: obj({
    // Content owns the cap; saves only require a valid finite multiplier.
    c: num({ min: 1 }),
    active: bool,
    owner: enumeration(['debug', 'long-action']),
    interruption: opt(str()),
  }),
  pendingInterrupt: opt(str()),
  dead: opt(obj({ cause: str({ nonEmpty: true }), time: nonNegative })),
};
const simulation = obj({ seed: safeInt, clock, ...simulationFields });
const simulationWithoutWorldIdentity = obj(simulationFields);
/**
 * Progress every work kind shares (`items.ts`, `WorkProgress`). An instant job is still a job, and a blocked landing
 * can pause and save it, so a zero length is valid.
 */
const workProgress = { elapsed: nonNegative, duration: nonNegative };
const facing = enumeration(['n', 'e', 's', 'w']);
const doorSide = enumeration(['front', 'back']);
/**
 * Schemas are strict, so a field the live type gains and they lack makes every save holding it fail. These names tie
 * the two together at compile time; the values are still the schema's own.
 */
type FieldsOf<Union, Kind, Omitted extends string = never> = Record<
  Exclude<keyof Extract<Union, { kind: Kind }>, Omitted>,
  Schema
>;
type Work = NonNullable<ItemState['work']>;
/** Only craft work repairs, so the other kinds never set the repair fields their shared type allows. */
type WorkFields<Kind extends Work['kind']> = FieldsOf<
  Work,
  Kind,
  Kind extends 'craft' ? never : 'repairTarget' | 'repairAmount'
>;
/** Block placements lie on whole cells; a furniture piece may sit between them. */
const cellPos = tuple(safeInt, safeInt, safeInt);
const destinationSchemas = {
  cell: obj({ kind: enumeration(['cell']), pos: cellPos } satisfies FieldsOf<WorldDestination, 'cell'>),
  run: obj({
    kind: enumeration(['run']),
    pos: cellPos,
    axis: enumeration(['x', 'z']),
    length: positiveInt,
  } satisfies FieldsOf<WorldDestination, 'run'>),
  entity: obj({
    kind: enumeration(['entity']),
    pos: vec3,
    facing,
  } satisfies FieldsOf<WorldDestination, 'entity'>),
  opening: obj({
    kind: enumeration(['opening']),
    uid: positiveInt,
    side: doorSide,
  } satisfies FieldsOf<WorldDestination, 'opening'>),
} satisfies Record<WorldDestination['kind'], Schema>;
let itemSchema: Schema;
let placedSchema: Schema;
const pocketEntrySchema = union(
  lazy(() => placedSchema),
  obj({ item: lazy(() => itemSchema) }),
);
itemSchema = obj({
  uid: positiveInt,
  type: str({ id: true }),
  count: positiveInt,
  lootedCount: opt(nonNegativeInt),
  condition: num({ min: 0, max: 1 }),
  charges: opt(nonNegative),
  batteryMicrojoules: opt(nonNegativeInt),
  on: opt(bool),
  burnRemainingGameSeconds: opt(nonNegative),
  litAtGameTimestamp: opt(nonNegative),
  pinPulled: opt(bool),
  fuseRemainingSimSeconds: opt(nonNegative),
  trap: opt(
    union(
      obj({ state: enumeration(['armed']) }),
      obj({ state: enumeration(['holding']), actor: opt(positiveInt), remainingSimSeconds: positive }),
    ),
  ),
  madeAtGameTimestamp: opt(nonNegative),
  foodExposure: opt(
    obj({
      gameMilliseconds: num({ integer: true, safe: true, min: 0 }),
      remainder: num({ integer: true, safe: true, min: 0, max: FOOD_EXPOSURE_DENOMINATOR - 1 }),
      settledAtGameMilliseconds: num({ integer: true, safe: true, min: 0 }),
    }),
  ),
  pockets: opt(arr(arr(pocketEntrySchema))),
  cartridges: opt(arr(str({ id: true }))),
  paperMap: opt(obj({ x: safeInt, z: safeInt })),
  liquidBurnRemainder: opt(num({ integer: true, min: 0, max: 999_999 })),
  craftedLiquids: opt(arr(obj({ liquid: str({ id: true }), volumeMicrolitres: positiveInt }))),
  liquidContents: opt(
    union(
      obj({ kind: enumeration(['empty']) }),
      obj({ kind: enumeration(['filled']), liquid: str({ id: true }), volumeMicrolitres: positiveInt }),
    ),
  ),
  cargo: opt(arr(positiveInt)),
  finish: opt(str({ nonEmpty: true })),
  slots: opt(record(lazy(() => itemSchema))),
  firearm: opt(
    obj({
      chamber: opt(enumeration(['empty', 'round', 'case'])),
      cylinder: opt(
        obj({
          chambers: arr(
            union(
              obj({ state: enumeration(['empty', 'case']) }),
              obj({ state: enumeration(['round']), roundType: str({ id: true }) }),
            ),
          ),
          aligned: nonNegativeInt,
          open: bool,
          cocked: bool,
        }),
      ),
      roundType: opt(str({ id: true })),
      tube: opt(arr(str({ id: true }))),
      actionOpen: opt(bool),
      portCoverOpen: opt(bool),
      hammerDown: opt(bool),
      retainedRoundType: opt(str({ id: true })),
      landings: opt(
        arr(
          obj({
            at: nonNegative,
            position: vec3,
            type: str({ id: true }),
            seed: num({ integer: true, safe: true, min: 0, max: 0xff_ff_ff_ff }),
          }),
        ),
      ),
      pendingCase: opt(
        obj({
          origin: vec3,
          direction: vec3,
          feet: vec3,
          seed: num({ integer: true, safe: true, min: 0, max: 0xff_ff_ff_ff }),
        }),
      ),
      readying: opt(obj({ elapsed: nonNegative, duration: positive })),
      adsAcquiring: opt(obj({ elapsedSimSeconds: nonNegative, durationSimSeconds: positive })),
      lastShotAtSimSeconds: opt(nonNegative),
      cycle: opt(
        obj({
          mode: enumeration(['fire', 'hand']),
          startedAt: nonNegative,
          elapsed: nonNegative,
          duration: opt(positive),
          ejected: bool,
          forwardSounded: opt(bool),
          phase: opt(enumeration(['open', 'close'])),
          preserveRound: opt(bool),
        }),
      ),
    }),
  ),
  work: opt(lazy(() => workSchema)),
});
const workSchemas = {
  craft: obj({
    kind: enumeration(['craft']),
    recipe: str({ id: true }),
    liquids: opt(
      arr(
        obj({
          group: nonNegativeInt,
          liquid: str({ id: true }),
          volumeMicrolitres: positiveInt,
          sources: arr(obj({ uid: positiveInt, volumeMicrolitres: positiveInt }), 1),
        }),
      ),
    ),
    ...workProgress,
    destination: opt(union(...Object.values(destinationSchemas))),
    machine: opt(positiveInt),
    repairTarget: opt(
      union(
        obj({ kind: enumeration(['item', 'entity']), uid: positiveInt }),
        obj({ kind: enumeration(['cell']), cell: tuple(safeInt, safeInt, safeInt), epoch: nonNegativeInt }),
      ),
    ),
    repairAmount: opt(positive),
    components: arr(lazy(() => itemSchema)),
  } satisfies WorkFields<'craft'>),
  disassembly: obj({
    kind: enumeration(['disassembly']),
    source: str({ id: true }),
    operation: enumeration(['salvage', 'disassembly']),
    liquids: arr(obj({ liquid: str({ id: true }), volumeMicrolitres: positiveInt })),
    receivers: arr(obj({ liquid: str({ id: true }), uid: positiveInt })),
    spillApproval: arr(obj({ liquid: str({ id: true }), volumeMicrolitres: nonNegativeInt })),
    skillLevel,
    toolLevels: record(num({ integer: true, safe: true, min: 0, max: 5 })),
    outputs: arr(obj({ item: str({ id: true }), count: positiveInt })),
    gather: nonNegative,
    ...workProgress,
    components: arr(
      lazy(() => itemSchema),
      1,
    ),
  } satisfies WorkFields<'disassembly'>),
  pieceDisassembly: obj({
    kind: enumeration(['pieceDisassembly']),
    furniture: str({ id: true }),
    boarding: opt(str({ id: true })),
    skillLevel,
    toolLevels: record(num({ integer: true, safe: true, min: 0, max: 5 })),
    outputs: arr(obj({ item: str({ id: true }), count: positiveInt })),
    ...workProgress,
    components: arr(lazy(() => itemSchema)),
  } satisfies WorkFields<'pieceDisassembly'>),
  cellDisassembly: obj({
    kind: enumeration(['cellDisassembly']),
    target: union(
      obj({
        kind: enumeration(['rubble']),
        cell: tuple(safeInt, safeInt, safeInt),
        block: str({ id: true }),
        epoch: positiveInt,
      }),
      obj({
        kind: enumeration(['dig']),
        cell: tuple(safeInt, safeInt, safeInt),
        block: str({ id: true }),
        epoch: enumeration([0]),
      }),
      obj({
        kind: enumeration(['fell']),
        cell: tuple(safeInt, safeInt, safeInt),
        block: str({ id: true }),
        epoch: enumeration([0]),
        origin: tuple(safeInt, safeInt, safeInt),
        shape: enumeration(TREE_SHAPES),
        tools: arr(obj({ quality: str({ id: true }), level: positiveInt, uid: positiveInt })),
      }),
    ),
    outputs: arr(obj({ item: str({ id: true }), count: positiveInt })),
    ...workProgress,
    components: arr(lazy(() => itemSchema)),
  } satisfies WorkFields<'cellDisassembly'>),
  partService: obj({
    kind: enumeration(['partService']),
    site: union(
      obj({ kind: enumeration(['slot']), furniture: str({ id: true }), slot: str({ id: true }) }),
      obj({
        kind: enumeration(['vehicle']),
        target: obj({
          id: str({ id: true }),
          at: vec3,
          mirror: opt(enumeration([true])),
          supportedBy: arr(str({ id: true })),
        }),
      }),
    ),
    operation: enumeration(['remove', 'fit']),
    part: str({ id: true }),
    ...workProgress,
    components: arr(lazy(() => itemSchema)),
  } satisfies WorkFields<'partService'>),
} satisfies Record<Work['kind'], Schema>;
const workSchema = union(...Object.values(workSchemas));
placedSchema = obj({ item: lazy(() => itemSchema), x: nonNegativeInt, y: nonNegativeInt, rotated: bool });
const placedGrid = arr(lazy(() => placedSchema));
const faceAnchorSchema = union(
  obj({ kind: enumeration(['cell']), cell: tuple(safeInt, safeInt, safeInt), point: vec3, normal: vec3 }),
  obj({
    kind: enumeration(['piece']),
    uid: positiveInt,
    part: enumeration(['body', 'leaf']),
    box: nonNegativeInt,
    point: vec3,
    normal: vec3,
  }),
);
const mountedSchema = obj({ item: lazy(() => itemSchema), anchor: faceAnchorSchema });
const targetStateSchema = obj({
  kind: enumeration(['hand', 'worn', 'pocket', 'pile', 'furniture', 'face']),
  anchor: opt(faceAnchorSchema),
  side: opt(enumeration(['right', 'left'])),
  ownerUid: opt(positiveInt),
  pocket: opt(nonNegativeInt),
  entityUid: opt(positiveInt),
  pos: opt(vec3),
  at: opt(obj({ x: nonNegativeInt, y: nonNegativeInt, rotated: bool })),
});
const inventoryCore = obj({
  nextItemUid: positiveInt,
  nextDeadBodyId: positiveInt,
  deadBodyOrigins: arr(obj({ pos: vec3, id: positiveInt })),
  deadBodies: arr(
    obj({
      id: positiveInt,
      rotAtSimTimestamp: nonNegative,
      look: union(
        obj({ actor: str({ id: true }), figureSeed: safeInt }),
        obj({ figure: str({ id: true }), type: str({ id: true }) }),
      ),
      pos: vec3,
      facing: vec3,
      wounds: record(nonNegative),
      severed: arr(str({ nonEmpty: true })),
      carved: arr(nonNegativeInt),
      searched: bool,
      worn: record(
        lazy(() => itemSchema),
        str({ id: true }),
      ),
      carry: arr(lazy(() => itemSchema)),
    }),
  ),
  pendingPiles: arr(obj({ cell: tuple(safeInt, safeInt, safeInt), items: arr(lazy(() => itemSchema)) })),
  hands: obj({ right: opt(lazy(() => itemSchema)), left: opt(lazy(() => itemSchema)) }),
  worn: record(
    lazy(() => itemSchema),
    str({ id: true }),
  ),
  looted: arr(tuple(str({ id: true }), nonNegativeInt)),
  quickbarOrigins: arr(tuple(positiveInt, targetStateSchema)),
});
const blockEntitySchema = obj({
  uid: positiveInt,
  type: str({ id: true }),
  origin: tuple(safeInt, safeInt, safeInt),
  pos: tuple(safeInt, safeInt, safeInt),
  size: tuple(positiveInt, positiveInt, positiveInt),
  facing,
  tip: opt(enumeration(['back', 'front', 'left', 'right', 'top'])),
  carried: opt(enumeration([true])),
  floorLocked: opt(enumeration([true])),
  fixed: opt(enumeration([true])),
  searched: bool,
  open: bool,
  window: opt(
    obj({
      open: bool,
      latched: bool,
      pane: enumeration(['intact', 'missing']),
      damage: nonNegative,
      frameRemnants: bool,
    }),
  ),
  damage: opt(positive),
  broken: opt(enumeration([true])),
  lock: opt(obj({ id: str({ id: true }), locked: bool })),
  bar: opt(obj({ side: doorSide, item: str({ id: true }) })),
  boarding: opt(obj({ side: doorSide, type: str({ id: true }), open: opt(enumeration([true])) })),
  pockets: opt(arr(arr(pocketEntrySchema))),
  work: opt(lazy(() => itemSchema)),
  housing: opt(arr(obj({ slot: str({ id: true }), item: opt(lazy(() => itemSchema)) }))),
  charging: opt(obj({ batteryUid: positiveInt, atGameMilliseconds: nonNegativeInt })),
  fire: opt(obj({ lit: bool, remainingGameMilliseconds: positiveInt, atGameMilliseconds: nonNegativeInt })),
  process: opt(
    obj({
      recipe: str({ id: true }),
      doneAtGameMilliseconds: opt(positiveInt),
      leftGameMilliseconds: opt(positiveInt),
      inputs: arr(lazy(() => itemSchema)),
    }),
  ),
  turret: opt(
    obj({
      yaw: num(),
      pitch: num(),
      target: opt(nonNegativeInt),
      aimOffset: opt(vec3),
      lock: nonNegative,
      wait: nonNegative,
    }),
  ),
  cables: opt(
    arr(
      obj({
        item: lazy(() => itemSchema),
        socket: nonNegativeInt,
        to: opt(obj({ piece: positiveInt, socket: nonNegativeInt })),
      }),
    ),
  ),
  lead: opt(obj({ socket: nonNegativeInt, itemUid: positiveInt })),
  pairedRemote: opt(positiveInt),
});
const vehiclePlacementFields = {
  id: str({ id: true }),
  at: vec3,
  mirror: opt(enumeration([true])),
  supportedBy: arr(str({ id: true })),
  behind: opt(str({ id: true })),
  drive: opt(obj({ from: str({ id: true }), output: opt(str({ id: true })) })),
  openings: opt(record(nullable(arr(str({ id: true }), 1)))),
  fillers: opt(record(nullable(str({ id: true })))),
  wayIn: opt(arr(arr(obj({ owner: str({ id: true }), opening: str({ id: true }) }), 1), 1)),
  service: opt(
    obj({
      mount: str({ id: true }),
      timeGameMinutes: positive,
      qualities: record(positiveInt),
    }),
  ),
  // A reference to the part-provided site, never the text it resolves to, so a reworded pack relabels the save.
  site: opt(obj({ provider: str({ id: true }), key: str({ id: true }), position: opt(str({ id: true })) })),
};
const powertrainSchema = obj({
  running: bool,
  starterHeld: opt(nonNegative),
  gear: safeInt,
  low: bool,
  shifting: finite,
  slipped: nonNegative,
  pullingAway: bool,
  engagement: finite,
});
const signedUnit = num({ min: -1, max: 1 });
const unit = num({ min: 0, max: 1 });
const driveInputSchema = obj({
  throttle: unit,
  brake: unit,
  steer: signedUnit,
  handbrake: bool,
  shift: opt(safeInt),
  changeRange: opt(enumeration([true])),
  starter: bool,
});
const driverSchema = obj({
  controls: obj({
    steer: signedUnit,
    asked: opt(safeInt),
    rangeAsked: bool,
    handbrake: bool,
    raiseArmed: bool,
    pedal: obj({
      percent: num({ integer: true, min: 0, max: 100 }),
      applied: unit,
      full: bool,
      presses: nonNegativeInt,
      sinceLastPress: opt(nonNegativeInt),
    }),
  }),
  atWheel: opt(positiveInt),
  pending: opt(driveInputSchema),
  starterRefused: opt(enumeration([true])),
});
const xyz = { x: finite, y: finite, z: finite };
const bodyPoseSchema = obj({ position: obj(xyz), rotation: obj({ ...xyz, w: finite }) });
const vehicleMotionSchema = obj({
  vehicleId: positiveInt,
  contactModel: str({ nonEmpty: true }),
  // The port reads its own state and refuses what it cannot.
  port: anyJson,
  pose: bodyPoseSchema,
  velocity: obj(xyz),
  rest: opt(obj({ at: bodyPoseSchema, steps: nonNegativeInt })),
  lastHeldUp: bodyPoseSchema,
  deadSteps: nonNegativeInt,
  weighed: obj({
    massKg: positive,
    centreOfMass: tuple(finite, finite, finite),
    inertiaDiagonal: tuple(positive, positive, positive),
  }),
});
/** How far a saved quaternion may be from one of unit length, as composing rotations rounds it. */
const UNIT_TOLERANCE = 1e-6;

/** The motion record must name the moving build its occupant sits in, at poses whose turns are turns. */
const assertVehicleMotion = ({ world: { vehicleMotion }, character }: SaveSnapshot): void => {
  if (!vehicleMotion) {
    return;
  }
  const { pose, lastHeldUp, rest, vehicleId } = vehicleMotion;
  for (const { rotation: q } of [pose, lastHeldUp, ...(rest ? [rest.at] : [])]) {
    if (Math.abs(q.x * q.x + q.y * q.y + q.z * q.z + q.w * q.w - 1) > UNIT_TOLERANCE) {
      throw new Error('Invalid moving vehicle rotation');
    }
  }
  if (character.player.seat?.vehicleId !== vehicleId) {
    throw new Error('Nobody sits in the moving vehicle');
  }
};

const vehicleSchema = obj({
  blueprint: opt(str({ id: true })),
  placementKey: str({ nonEmpty: true }),
  origin: vec3,
  facing,
  pose: opt(
    obj({
      rotation: tuple(finite, finite, finite, finite, finite, finite, finite, finite, finite),
      translation: tuple(finite, finite, finite),
    }),
  ),
  // `assertSavedVehicleState` admits it only on the build the motion record names.
  moving: opt(enumeration([true])),
  driven: opt(
    obj({
      handbrake: bool,
      powertrain: opt(lazy(() => powertrainSchema)),
      fuelRemainder: opt(nonNegative),
      chargeRemainder: opt(nonNegative),
    }),
  ),
  factory: opt(
    obj({
      firstUid: positiveInt,
      state: opt(str({ id: true })),
      shut: opt(arr(str({ id: true }))),
      absent: opt(arr(str({ id: true }))),
      // As authored wear is bounded (`schema/parkedVehicle.ts`, `FixtureWear`): a part's condition is what it leaves.
      wear: opt(record(num({ min: 0, max: 1 - Number.EPSILON }))),
      liquids: opt(record(obj({ liquid: str({ id: true }), volumeMicrolitres: nonNegativeInt }))),
      charge: opt(record(num({ min: 0, max: 1 }))),
      open: opt(arr(str({ id: true }))),
    }),
  ),
  work: opt(lazy(() => itemSchema)),
  // Which of these two a build carries follows its form, which `assertSavedVehicleState` checks.
  sites: opt(arr(obj(vehiclePlacementFields))),
  fittings: opt(arr(obj({ ...vehiclePlacementFields, open: opt(enumeration([true])), item: lazy(() => itemSchema) }))),
});
const partSwingsSchema = arr(
  obj({
    id: positiveInt,
    fittingId: str({ nonEmpty: true }),
    swing: obj({ from: finite, to: finite, startSimSeconds: finite, durationSimSeconds: positive }),
  }),
);
const vehiclesStateSchema = obj({
  nextId: positiveInt,
  instances: arr(obj({ id: positiveInt, vehicle: vehicleSchema })),
  ended: arr(str({ nonEmpty: true })),
  unsettled: arr(positiveInt),
  swings: partSwingsSchema,
});
const pileSchema = obj({ pos: tuple(safeInt, safeInt, safeInt), items: placedGrid });
const entitiesState = obj({ nextUid: positiveInt, seed: opt(safeInt), entities: arr(blockEntitySchema) });
const inventory = obj({
  ...inventoryCore.fields,
  piles: arr(pileSchema),
  mounted: arr(mountedSchema),
  entities: entitiesState,
});
const longJob = (jobType: Schema, extra: Record<string, Schema> = {}) =>
  obj({
    jobType,
    ...extra,
    stopped: bool,
    last: nonNegative,
    forecastMissed: opt(bool),
    elapsed: opt(nonNegative),
    workUid: opt(positiveInt),
    bookUid: opt(positiveInt),
    entityUid: opt(positiveInt),
    toolUid: opt(positiveInt),
    region: opt(enumeration(bodyRegionValues)),
    itemUid: opt(positiveInt),
    itemType: opt(str({ id: true })),
    kind: opt(enumeration(['install', 'remove'])),
    vehicleId: opt(positiveInt),
    fittingId: opt(str({ id: true })),
    placement: opt(obj({ at: vec3, mirror: opt(enumeration([true])), supportedBy: arr(str({ id: true })) })),
    duration: opt(positive),
    strikeInterval: opt(positive),
    nextStrike: opt(positive),
    rest: opt(
      obj({
        kind: enumeration(['rest', 'sleep']),
        furnitureUid: positiveInt,
        rate: finite,
        startFatigue: nonNegative,
        wakeAtGameTimestamp: opt(finite),
        sleepOnset: opt(obj({ durationGameSeconds: positive, elapsedGameSeconds: nonNegative })),
      }),
    ),
  });
const longAction = obj({
  job: nullable(
    union(
      longJob(enumeration(['rest', 'sleep', 'craft', 'reading', 'treatment', 'wait'])),
      longJob(enumeration(['forceDoor']), { method: str({ id: true }) }),
      longJob(enumeration(['cutCell']), {
        cell: tuple(safeInt, safeInt, safeInt),
        strikeIntervalSimSeconds: positive,
        sinceStrike: nonNegative,
        strikeGameSeconds: nonNegative,
      }),
    ),
  ),
  wakeGameHour: opt(num({ integer: true, safe: true, min: 0, max: 23 })),
});
const noiseFields = { id: positiveInt, radiusMetres: positive, expiresAt: finite };
const worldNoise = obj({ pos: vec3, ...noiseFields });
const soundPicker = obj({
  events: arr(
    obj({
      event: str({ id: true }),
      rng: tuple(safeInt, safeInt, safeInt, safeInt),
      lastVariant: nonNegativeInt,
      lastPlayedAt: finite,
    }),
  ),
});
const glassPlace = { pos: vec3, quietUntilSimSeconds: finite };
const glassOrigin = { ...glassPlace, emitter: nullable(nonNegativeInt), group: nullable(str({ nonEmpty: true })) };
const glassMemory = obj({ cursor: nonNegativeInt, places: arr(obj(glassPlace)), interest: nullable(obj(glassOrigin)) });
const playerAudio = obj({
  glassPulses: arr(obj({ ...glassOrigin, ...noiseFields })),
  noiseId: nonNegativeInt,
  noises: arr(worldNoise),
  footstepClock: obj({
    gait: enumeration(['still', 'walking', 'jogging', 'sprinting']),
    distanceUntilStep: nonNegative,
    stridePhase: num({ min: 0, max: 0.999_999_999_999_999_9 }),
    stepIndex: nonNegativeInt,
  }),
  rustleClock: obj({ cells: arr(str()), nextSimTimestamp: finite }),
  soundPicker,
});
const handling = obj({ jobs: arr(anyJson) });
const hordeApproach = obj({
  closestMetres: nonNegative,
  stalledSimSeconds: nonNegative,
  resistedSimSeconds: nonNegative,
});
const horde = obj({
  id: str({ nonEmpty: true }),
  type: str({ id: true }),
  attention: vec3,
  target: vec3,
  mode: enumeration(HORDE_MODES),
  roamTimer: nonNegative,
  riledUntilSimSeconds: opt(nonNegative),
  followed: opt(obj({ tier: enumeration(['near', 'far']), source: str({ nonEmpty: true }) })),
  approach: opt(hordeApproach),
  siege: opt(obj({ leg: vec3, approach: hordeApproach })),
  refused: opt(obj({ leg: vec3, remainingSimSeconds: positive })),
  habituated: arr(obj({ source: str({ nonEmpty: true }), start: nonNegativeInt })),
  glass: glassMemory,
  lastNoiseId: nonNegativeInt,
  rng: tuple(safeInt, safeInt, safeInt, safeInt),
});
const lightSpot = { pos: vec3, seenFrom: positive, heightMetres: nonNegative, carried: bool };
const actor = obj({
  outfit: opt(str({ id: true })),
  carry: arr(lazy(() => itemSchema)),
  worn: record(
    lazy(() => itemSchema),
    str({ id: true }),
  ),
  agent: opt(
    obj({
      hordeId: opt(str({ nonEmpty: true })),
      hordeOffset: opt(vec3),
      home: vec3,
      mode: enumeration(['idle', 'stroll', 'hesitate', 'search', 'chase', 'investigate', 'return']),
      investigationTier: opt(enumeration(['near', 'far'])),
      hesitationFrom: opt(enumeration(['idle', 'stroll'])),
      refusedAt: opt(nonNegative),
      leanTarget: opt(vec3),
      behaviorRng: tuple(safeInt, safeInt, safeInt, safeInt),
      soundRng: tuple(safeInt, safeInt, safeInt, safeInt),
      glass: glassMemory,
      lastNoiseId: nullable(nonNegativeInt),
      lastAlertAt: opt(nonNegative),
      idleSoundTimer: nonNegative,
      modeTimer: finite,
      searchAnchor: opt(vec3),
      searchTimer: finite,
      searchStrolling: bool,
      searchHeading: vec3,
      strollHeading: vec3,
      obstacleWanderHeading: opt(vec3),
      obstacleWanderRemaining: nonNegative,
      wayAroundProbeWait: nonNegative,
      obstacleSlideSide: enumeration([-1, 0, 1]),
      bashResisted: bool,
      obstacleBashWait: nonNegative,
      bodyLookTarget: finite,
      headYawTarget: finite,
      lookTimer: finite,
      lastPerceived: opt(vec3),
      activeLight: opt(obj(lightSpot)),
      spentLights: arr(obj({ ...lightSpot, finishedAt: nonNegative })),
      stimulusAt: opt(nonNegative),
    }),
  ),
  type: str({ id: true }),
  figureSeed: safeInt,
  incapacitated: bool,
  searched: opt(bool),
  awaitsGround: opt(bool),
  body,
  facing: vec3,
  dismemberRng: tuple(safeInt, safeInt, safeInt, safeInt),
  horizontalSpeed: finite,
  obstacleContact: bool,
  headYaw: finite,
  swayValue: finite,
  swayStart: finite,
  swayTarget: finite,
  swayElapsed: finite,
  swayDuration: finite,
  lurchValue: finite,
  lurchStart: finite,
  lurchTarget: finite,
  lurchElapsed: finite,
  lurchDuration: finite,
  stumbleFactor: finite,
  stumbleElapsed: finite,
  stumbleDuration: finite,
  regions: record(nonNegative),
  attackWait: finite,
  attackWindup: finite,
  spitWindup: nonNegative,
  spitWait: nonNegative,
  pounceSimSeconds: opt(nonNegative),
  pounceWait: nonNegative,
  spitRng: tuple(safeInt, safeInt, safeInt, safeInt),
  gaitPhase: finite,
  footstepClock: obj({ distanceUntilStep: positive, nextLongStep: bool }),
  wanderClock: finite,
  stanceWeight: opt(finite),
  stepOffset: opt(finite),
  hitFlinchTime: opt(nonNegative),
  staggerSimSeconds: nonNegative,
  /** Bone ids severed so far — cumulative, never shrinks; see Actor.severed's own doc comment. */
  severed: arr(str()),
  /** Fused-mass voxel-grid cells knocked out by hits, ascending; see Actor.carved. */
  carved: arr(nonNegativeInt),
  chaseStance: bool,
  attributeMembers: arr(str({ nonEmpty: true })),
  attributes: record(positive),
});
const playerState = obj({
  body,
  yaw: finite,
  pitch: finite,
  walk: bool,
  stance: enumeration(PLAYER_STANCES),
  stanceTransition: nullable(
    obj({
      from: enumeration(PLAYER_STANCES),
      to: enumeration(PLAYER_STANCES),
      progress: num({ min: 0, max: 1 }),
      durationSimSeconds: nonNegative,
      pending: nullable(enumeration(['crouch', 'prone'])),
      phase: enumeration(['outbound', 'returning']),
    }),
  ),
  sprinting: bool,
  firearmReadyWalking: bool,
  snipingAdsUid: opt(positiveInt),
  handlingPausedForKnockout: bool,
  /** `LadderHoldState` (src/core/ladders.ts): on a face of a ladder, or grabbed and not reached yet. */
  ladder: nullable(
    union(
      obj({ on: enumeration([true]), side: enumeration(['front', 'back']) }),
      obj({ on: enumeration([false]), grabbedUid: positiveInt }),
    ),
  ),
  // The build and seat fitting the player sits in; see `src/core/vehicleSeat.ts`, `VehicleSeat`.
  seat: nullable(obj({ vehicleId: positiveInt, fittingId: str({ id: true }) })),
  driver: opt(driverSchema),
});
const meleeAction = nullable(
  obj({
    profile: enumeration(MELEE_PROFILES),
    hand: enumeration(['right', 'left']),
    twoHanded: bool,
    cooldown: positive,
    contactAt: positive,
    aimYaw: finite,
    aimPitch: finite,
    elapsed: nonNegative,
    hitResolved: bool,
    origin: vec3,
    direction: vec3,
    hands: obj({ right: nullable(positiveInt), left: nullable(positiveInt) }),
    chargeHeldSimSeconds: opt(nonNegative),
    weapon: obj({
      motion: enumeration(MELEE_MOTIONS),
      damage: positive,
      reach: positive,
      cooldown: positive,
      contactFraction: num({ min: 0, max: 1 }),
      windupCapSimSeconds: positive,
      stamina: nonNegative,
      impulse: nonNegative,
      damageVariance: opt(num({ min: 0, max: 1 })),
      headDamageMultiplier: opt(positive),
      limbDamageMultiplier: opt(positive),
      speedMultiplier: opt(positive),
      swingSound: opt(str({ id: true })),
      hitSound: opt(str({ id: true })),
      hitLayerSound: opt(str({ id: true })),
      type: str({ id: true }),
      charge: opt(
        obj({
          fullSimSeconds: positive,
          curveExponent: positive,
          damageMultiplier: positive,
          impulseMultiplier: positive,
          stamina: nonNegative,
        }),
      ),
    }),
  }),
);
const playerCombat = obj({
  playerAttackWait: nonNegative,
  meleeAction,
  nextFistHand: enumeration(['right', 'left']),
});
const aim = obj({
  lookYaw: finite,
  lookPitch: finite,
  recoilYaw: finite,
  recoilPitch: finite,
  lastYaw: finite,
  lastPitch: finite,
  hasLookSample: bool,
  frame: obj({ yaw: finite, pitch: finite }),
  wobbleNoise: obj({
    yaw: obj({ raw: finite, smooth: finite }),
    pitch: obj({ raw: finite, smooth: finite }),
    rng: tuple(safeInt, safeInt, safeInt, safeInt),
  }),
  breath: obj({ held: bool, recoveryRemainingSimSeconds: nonNegative }),
});
const playerStateInventory = obj({
  ...inventoryCore.fields,
});
const worldOptionsSchema = obj({
  startId: str({ id: true }),
  blockSize: positive,
  site: str({ nonEmpty: true }),
  storeys: num({ integer: true, safe: true, min: 1, max: 20 }),
  density: nullable(num({ min: 0, max: 1 })),
});
const worldIdentitySchema = obj({ ...worldOptionsSchema.fields, seed: safeInt, clock });
const versionComponentsSchema = obj({
  simulationHash: str(),
  schemaVersion: positiveInt,
  generators: record(str({ nonEmpty: true })),
  contentPacks: arr(obj({ id: str({ nonEmpty: true }), version: str({ nonEmpty: true }), canonicalHash: str() })),
});

const scenarioRun = nullable(
  obj({
    scenario: str({ id: true }),
    startedAtGameTimestamp: finite,
    completedAtGameTimestamp: nullable(finite),
    activeRealSeconds: nonNegative,
    distanceMetres: nonNegative,
    firstFurnitureReadAtGameTimestamp: nullable(finite),
    firstLadderUseAtGameTimestamp: nullable(finite),
    discovery: obj({
      clueRead: nullable(finite),
      landmarkArrival: nullable(finite),
      buildingArrival: nullable(finite),
      hatchEncounter: nullable(finite),
      hatchOpened: nullable(finite),
      entranceTravel: nullable(finite),
      sewerTravel: nullable(finite),
    }),
    ruleMembers: arr(str({ nonEmpty: true })),
    ruleAnchorsAtGameTimestamp: record(finite),
    eventsFiredAtGameTimestamp: record(finite),
  }),
);

const savedRun = obj({ start: nonNegativeInt, length: positiveInt, id: nonNegativeInt });

const powerState = obj({
  atGameMilliseconds: nonNegativeInt,
  devices: arr(
    obj({
      id: str({ nonEmpty: true }),
      type: str({ nonEmpty: true }),
      enabled: bool,
      fuelUnits: nonNegativeInt,
      storedMicrojoules: nonNegativeInt,
      powered: bool,
      restartBlocked: bool,
      running: bool,
      starts: nonNegativeInt,
    }),
  ),
});

const blockDamageSchema = obj({
  nextEpoch: positiveInt,
  entries: arr(obj({ cell: tuple(safeInt, safeInt, safeInt), damage: num(), epoch: safeInt })),
});

const fireSchema = obj({
  timeGameSeconds: num(),
  entries: arr(obj({ cell: tuple(safeInt, safeInt, safeInt), endsAtGameSeconds: num() })),
});

const rubbleSchema = obj({
  nextEpoch: positiveInt,
  entries: arr(obj({ cell: tuple(safeInt, safeInt, safeInt), epoch: safeInt, buried: opt(placedGrid) })),
});

const supportSchema = obj({
  placed: arr(tuple(safeInt, safeInt, safeInt)),
  frontier: arr(obj({ cell: tuple(safeInt, safeInt, safeInt), lostFloor: bool })),
  lost: arr(tuple(safeInt, safeInt, safeInt)),
});

const dugSchema = arr(tuple(safeInt, safeInt, safeInt));

const spawnTime = union(enumeration(SPAWN_TIME_NAMES), nonNegative);
const actorSpawnEligibility = obj({
  members: arr(str({ nonEmpty: true })),
  instances: arr(
    obj({
      key: str({ nonEmpty: true }),
      cx: safeInt,
      cz: safeInt,
      spawn: obj({
        outfitMix: opt(str({ id: true })),
        type: str({ id: true }),
        pos: vec3,
        window: obj({ fromGameTimeOfDay: spawnTime, toGameTimeOfDay: opt(spawnTime) }),
      }),
    }),
  ),
});

const wirePayloadSchema = obj({
  savedAtRealMs: nonNegativeInt,
  world: obj({
    id: str({ nonEmpty: true }),
    name: opt(str()),
    options: worldIdentitySchema,
    power: opt(powerState),
    vehicleMotion: opt(vehicleMotionSchema),
    regions: record(
      obj({
        chunks: arr(
          obj({
            cx: safeInt,
            cy: safeInt,
            cz: safeInt,
            order: nonNegativeInt,
            palette: arr(str({ id: true }), 1),
            runs: arr(savedRun, 1),
          }),
        ),
        actors: arr(obj({ order: nonNegativeInt, id: positiveInt, actor })),
        vehicles: arr(obj({ order: nonNegativeInt, id: positiveInt, vehicle: vehicleSchema })),
        entities: arr(obj({ order: nonNegativeInt, entity: blockEntitySchema })),
        piles: arr(obj({ order: nonNegativeInt, pile: pileSchema })),
        mounted: arr(obj({ order: nonNegativeInt, mounted: mountedSchema })),
      }),
    ),
    actorSystem: obj({
      nextEntityId: positiveInt,
      nextPuddleId: nonNegativeInt,
      hordes: arr(horde),
      acidGlobs: arr(acidGlob),
      acidPuddles: arr(acidPuddle),
      castVolleys: arr(castVolley),
      castProjectiles: arr(castProjectile),
    }),
    vehiclesNextId: positiveInt,
    vehiclesEnded: arr(str({ nonEmpty: true })),
    vehiclesUnsettled: arr(positiveInt),
    vehiclesSwings: partSwingsSchema,
    blockEntitiesNextUid: positiveInt,
    spawned: arr(str({ nonEmpty: true })),
    actorSpawnEligibility,
    rolledColumns: arr(str({ nonEmpty: true })),
    blockDamage: blockDamageSchema,
    fire: fireSchema,
    rubble: rubbleSchema,
    support: supportSchema,
    dug: dugSchema,
  }),
  character: obj({
    id: str({ nonEmpty: true }),
    progression,
    scenarioRun,
    simulation: simulationWithoutWorldIdentity,
    player: playerState,
    aim,
    inventory: playerStateInventory,
    longAction,
    playerCombat,
    lightUid: nullable(positiveInt),
    quickbar: arr(nullable(positiveInt)),
    handling,
    playerAudio,
  }),
});

// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: one schema dispatcher keeps exact required/unknown-field semantics auditable.
function validateSchema(schema: Schema, value: unknown, path: string, acceptTaggedNegativeZero = false): void {
  if (schema.kind === 'lazy') {
    validateSchema(schema.get(), value, path, acceptTaggedNegativeZero);
    return;
  }
  if (schema.kind === 'optional') {
    if (value !== undefined) {
      validateSchema(schema.schema, value, path, acceptTaggedNegativeZero);
    }
    return;
  }
  if (schema.kind === 'nullable') {
    if (value !== null) {
      validateSchema(schema.schema, value, path, acceptTaggedNegativeZero);
    }
    return;
  }
  if (schema.kind === 'union') {
    for (const variant of schema.variants) {
      try {
        validateSchema(variant, value, path, acceptTaggedNegativeZero);
        return;
      } catch {
        // Try the next strict object shape.
      }
    }
    throw new Error(`Invalid variant at ${path}`);
  }
  if (schema.kind === 'string') {
    if (typeof value !== 'string' || (schema.nonEmpty && value.length === 0) || (schema.id && !ID.test(value))) {
      throw new Error(`Invalid string at ${path}`);
    }
    return;
  }
  if (schema.kind === 'number') {
    if (
      typeof value !== 'number' ||
      !Number.isFinite(value) ||
      (schema.integer && !Number.isInteger(value)) ||
      (schema.safe && !Number.isSafeInteger(value)) ||
      (schema.min !== undefined && value < schema.min) ||
      (schema.max !== undefined && value > schema.max)
    ) {
      throw new Error(`Invalid number at ${path}`);
    }
    return;
  }
  if (schema.kind === 'boolean') {
    if (typeof value !== 'boolean') {
      throw new Error(`Invalid boolean at ${path}`);
    }
    return;
  }
  if (schema.kind === 'enum') {
    if (!schema.values.includes(value as never)) {
      throw new Error(`Invalid value at ${path}`);
    }
    return;
  }
  if (schema.kind === 'array') {
    if (
      !Array.isArray(value) ||
      (schema.minLength !== undefined && value.length < schema.minLength) ||
      (schema.maxLength !== undefined && value.length > schema.maxLength)
    ) {
      throw new Error(`Invalid array at ${path}`);
    }
    for (const [index, child] of value.entries()) {
      validateSchema(schema.item, child, `${path}[${index}]`, acceptTaggedNegativeZero);
    }
    return;
  }
  if (schema.kind === 'tuple') {
    if (!Array.isArray(value) || value.length !== schema.items.length) {
      throw new Error(`Invalid tuple at ${path}`);
    }
    for (const [index, child] of schema.items.entries()) {
      validateSchema(child, value[index], `${path}[${index}]`, acceptTaggedNegativeZero);
    }
    return;
  }
  if (schema.kind === 'object') {
    if (!isRecord(value)) {
      throw new Error(`Invalid object at ${path}`);
    }
    for (const key of Object.keys(value)) {
      if (!Object.hasOwn(schema.fields, key)) {
        throw new Error(`Unknown field ${path}.${key}`);
      }
    }
    for (const [key, field] of Object.entries(schema.fields)) {
      if (Object.hasOwn(value, key)) {
        validateSchema(field, value[key], `${path}.${key}`, acceptTaggedNegativeZero);
      } else if (field.kind !== 'optional') {
        throw new Error(`Missing field ${path}.${key}`);
      }
    }
    return;
  }
  if (schema.kind === 'record') {
    if (!isRecord(value)) {
      throw new Error(`Invalid record at ${path}`);
    }
    for (const [key, child] of Object.entries(value)) {
      if (schema.key) {
        validateSchema(schema.key, key, `${path}.${key}`, acceptTaggedNegativeZero);
      }
      validateSchema(schema.value, child, `${path}.${key}`, acceptTaggedNegativeZero);
    }
    return;
  }
  if (schema.kind === 'json') {
    canonicalStringify(value, path, { acceptTaggedNegativeZero });
    return;
  }
  throw new Error(`Unsupported schema at ${path}`);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    Object.getPrototypeOf(value) === Object.prototype
  );
}

async function sha256(bytes: Uint8Array): Promise<string> {
  const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes.slice().buffer as ArrayBuffer);
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

/** Returns undefined once more than `maxBytes` arrive, without reading the rest. */
async function readStream(
  stream: ReadableStream<Uint8Array>,
  maxBytes = Number.POSITIVE_INFINITY,
): Promise<Uint8Array | undefined> {
  const reader = stream.getReader();
  const parts: Uint8Array[] = [];
  let length = 0;
  for (;;) {
    // biome-ignore lint/performance/noAwaitInLoops: stream chunks arrive in order.
    const { done, value } = await reader.read();
    if (done) {
      break;
    }
    length += value.byteLength;
    if (length > maxBytes) {
      await reader.cancel();
      return undefined;
    }
    parts.push(value);
  }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const part of parts) {
    bytes.set(part, offset);
    offset += part.byteLength;
  }
  return bytes;
}

async function gzip(bytes: Uint8Array): Promise<Uint8Array> {
  const compressed = new Blob([bytes.slice()]).stream().pipeThrough(new CompressionStream('gzip'));
  return (await readStream(compressed))!;
}

const envelopeLimit = (maxPayloadBytes: number): number => maxPayloadBytes + 1024 * 1024;

async function gunzipBounded(bytes: Uint8Array<ArrayBuffer>, maxBytes: number): Promise<Uint8Array> {
  // A small record must not inflate without limit, so the bound applies while streaming.
  let inflated: Uint8Array | undefined;
  try {
    inflated = await readStream(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip')), maxBytes);
  } catch (error) {
    throw new Error('Invalid or truncated compressed save', { cause: error });
  }
  if (!inflated) {
    throw new Error('Save envelope exceeds configured limit');
  }
  return inflated;
}

function validateVersion(version: SaveVersionComponents, requireCurrentSchema = true): void {
  validateSchema(versionComponentsSchema, version, 'version');
  if (requireCurrentSchema && version.schemaVersion !== SAVE_SCHEMA_VERSION) {
    throw new Error(`Unsupported save schema version ${version.schemaVersion}`);
  }
  if (!HASH.test(version.simulationHash)) {
    throw new Error('Invalid simulation source hash');
  }
  const packIds = new Set<string>();
  for (const pack of version.contentPacks) {
    if (!HASH.test(pack.canonicalHash)) {
      throw new Error(`Invalid content hash for pack ${pack.id}`);
    }
    if (packIds.has(pack.id)) {
      throw new Error(`Duplicate content pack id ${pack.id}`);
    }
    packIds.add(pack.id);
  }
}

export function contentPackDifferences(
  saved: SaveVersionComponents['contentPacks'],
  running: SaveVersionComponents['contentPacks'],
): SaveVersionDifference[] {
  const differences: SaveVersionDifference[] = [];
  for (const pack of saved) {
    const loaded = running.find(({ id }) => id === pack.id);
    if (!loaded) {
      differences.push({ kind: 'missing-mod', id: pack.id });
    } else if (loaded.version !== pack.version || loaded.canonicalHash !== pack.canonicalHash) {
      differences.push({ kind: 'different-mod', id: pack.id });
    }
  }
  for (const pack of running) {
    if (!saved.some(({ id }) => id === pack.id)) {
      differences.push({ kind: 'additional-mod', id: pack.id });
    }
  }
  if (differences.length === 0 && saved.some((pack, index) => pack.id !== running[index]?.id)) {
    differences.push({ kind: 'mod-order' });
  }
  return differences;
}

export type SaveVersionDifference =
  | { readonly kind: 'missing-mod' | 'different-mod' | 'additional-mod'; readonly id: string }
  | { readonly kind: 'simulation' | 'schema' | 'mod-order' }
  | { readonly kind: 'generator'; readonly name: string };

export function saveVersionDifferenceText(difference: SaveVersionDifference): string {
  switch (difference.kind) {
    case 'missing-mod':
      return `Missing mod: ${difference.id}`;
    case 'different-mod':
      return `Different mod: ${difference.id}`;
    case 'additional-mod':
      return `Additional mod: ${difference.id}`;
    case 'mod-order':
      return 'Different mod order';
    case 'simulation':
      return 'simulation source hashes differ';
    case 'schema':
      return 'schema versions differ';
    default:
      return `generator versions differ for ${difference.name}`;
  }
}

export class SaveCompatibilityError extends Error {
  readonly differences: readonly SaveVersionDifference[];
  constructor(differences: readonly SaveVersionDifference[], detail: string) {
    super(`Save version mismatch (${differences.map(saveVersionDifferenceText).join('; ')}): ${detail}`);
    this.differences = differences;
    this.name = 'SaveCompatibilityError';
  }
}

export function versionDifferences(
  saved: SaveVersionComponents,
  running: SaveVersionComponents,
): SaveVersionDifference[] {
  const differences: SaveVersionDifference[] = [];
  if (saved.simulationHash !== running.simulationHash) {
    differences.push({ kind: 'simulation' });
  }
  if (saved.schemaVersion !== running.schemaVersion) {
    differences.push({ kind: 'schema' });
  }
  const generatorNames = [...new Set([...Object.keys(saved.generators), ...Object.keys(running.generators)])].sort();
  for (const name of generatorNames) {
    if (saved.generators[name] !== running.generators[name]) {
      differences.push({ kind: 'generator', name });
    }
  }
  differences.push(...contentPackDifferences(saved.contentPacks, running.contentPacks));
  return differences;
}

function identityTuple(version: SaveVersionComponents): unknown[] {
  return [
    version.simulationHash,
    version.schemaVersion,
    Object.fromEntries(Object.entries(version.generators).sort(([a], [b]) => compareCodeUnits(a, b))),
    version.contentPacks.map(({ id, version: packVersion, canonicalHash }) => [id, packVersion, canonicalHash]),
  ];
}

function versionDigest(version: SaveVersionComponents): Promise<string> {
  return sha256(canonicalBytes(identityTuple(version)));
}

/** A bundled mod applied to the running content, identified by the hash of its data. */
export interface ActiveBundledMod {
  id: string;
  version: string;
  data: unknown;
}

export type ActiveBrowserMod = ActiveBundledMod;

/** A bundled mod as admitted: a single-file mod by its data, an opt-in folder pack by its build identity entry. */
export type AdmittedBundledMod = ActiveBundledMod | SaveVersionComponents['contentPacks'][number];

/** Records bundled mods in the order given, which is their load order, so a reordered stack is another identity. */
export async function currentSaveVersionIdentity(
  bundledMods: readonly AdmittedBundledMod[] = [],
  browserMods: readonly ActiveBrowserMod[] = [],
): Promise<SaveVersionIdentity> {
  const components = structuredClone(defaultVersion());
  const packs = await Promise.all(
    bundledMods.map(async (mod) =>
      'canonicalHash' in mod
        ? mod
        : { id: `bundled.${mod.id}`, version: mod.version, canonicalHash: await sha256(canonicalBytes(mod.data)) },
    ),
  );
  const browserPacks = await Promise.all(
    browserMods.map(async (mod) => ({
      id: `browser.${mod.id}`,
      version: mod.version,
      canonicalHash: await sha256(canonicalBytes(mod.data)),
    })),
  );
  components.contentPacks.push(...packs, ...browserPacks);
  validateVersion(components);
  return {
    digest: await versionDigest(components),
    components,
    buildRevision: getBuildRevision(),
  };
}

/** The region a vehicle stands in, which its pose may have carried far from the one it was placed in. */
function vehicleRegion(
  { origin, pose }: SavedVehiclesState['instances'][number]['vehicle'],
  blockSize: number,
): [number, number] {
  const stands = pose
    ? applyPose(pose, [origin[0] * blockSize, origin[1] * blockSize, origin[2] * blockSize]).map(
        (metres) => metres / blockSize,
      )
    : origin;
  return [regionIndex(stands[0]!, blockSize), regionIndex(stands[2]!, blockSize)];
}

function parseRegionKey(key: string): [number, number] {
  const parts = REGION_KEY.exec(key);
  if (!parts) {
    throw new Error(`Invalid region key ${key}`);
  }
  const x = Number(parts[1]);
  const z = Number(parts[2]);
  if (!(Number.isSafeInteger(x) && Number.isSafeInteger(z))) {
    throw new Error(`Invalid region key ${key}`);
  }
  return [x, z];
}

function makeWirePayload(snapshot: SaveSnapshot, worldOptions: SaveWorldOptions, savedAtRealMs: number): WirePayload {
  const regionChunks = WORLD_REGION_METRES / (CHUNK * worldOptions.blockSize);
  if (!Number.isSafeInteger(regionChunks) || regionChunks <= 0) {
    throw new Error('World block size does not map chunks to 512 m regions');
  }
  // The wire keeps one world seed, so any baselines read must already derive from it.
  const entitySeed = snapshot.character.inventory.entities.seed;
  if (entitySeed !== undefined && entitySeed !== snapshot.character.simulation.seed) {
    throw new Error('Block entity seed differs from the world seed');
  }
  const regions = new Map<string, Region>();
  const getRegion = (x: number, z: number): Region => {
    const key = `${x},${z}`;
    let region = regions.get(key);
    if (!region) {
      region = { chunks: [], actors: [], entities: [], piles: [], vehicles: [], mounted: [] };
      regions.set(key, region);
    }
    return region;
  };
  let chunkOrder = 0;
  for (const { cx, cz, chunks } of snapshot.world.columns) {
    const region = getRegion(Math.floor(cx / regionChunks), Math.floor(cz / regionChunks));
    for (const chunk of chunks) {
      region.chunks.push({ cx, cz, order: chunkOrder, ...chunk });
      chunkOrder += 1;
    }
  }
  snapshot.world.actors.actors.forEach((entry, order) => {
    const [x, , z] = entry.actor.body.pos;
    getRegion(regionIndex(x, worldOptions.blockSize), regionIndex(z, worldOptions.blockSize)).actors.push({
      ...entry,
      order,
    });
  });
  snapshot.world.vehicles.instances.forEach(({ id, vehicle }, order) => {
    getRegion(...vehicleRegion(vehicle, worldOptions.blockSize)).vehicles.push({ order, id, vehicle });
  });
  snapshot.character.inventory.entities.entities.forEach((entity, order) => {
    getRegion(
      regionIndex(entity.pos[0], worldOptions.blockSize),
      regionIndex(entity.pos[2], worldOptions.blockSize),
    ).entities.push({ order, entity });
  });
  snapshot.character.inventory.piles.forEach((pile, order) => {
    getRegion(
      regionIndex(pile.pos[0], worldOptions.blockSize),
      regionIndex(pile.pos[2], worldOptions.blockSize),
    ).piles.push({ order, pile });
  });
  const { inventory: savedInventory } = snapshot.character;
  savedInventory.mounted.forEach((mounted, order) => {
    const { anchor } = mounted;
    const pos =
      anchor.kind === 'cell'
        ? anchor.cell
        : savedInventory.entities.entities.find(({ uid }) => uid === anchor.uid)?.pos;
    if (!pos) {
      throw new Error('Missing mounted support');
    }
    getRegion(regionIndex(pos[0], worldOptions.blockSize), regionIndex(pos[2], worldOptions.blockSize)).mounted.push({
      order,
      mounted,
    });
  });
  const wire: WirePayload = {
    savedAtRealMs,
    world: {
      id: snapshot.world.id,
      ...(snapshot.world.name === undefined ? {} : { name: snapshot.world.name }),
      ...(snapshot.world.power ? { power: structuredClone(snapshot.world.power) } : {}),
      ...(snapshot.world.vehicleMotion ? { vehicleMotion: structuredClone(snapshot.world.vehicleMotion) } : {}),
      options: {
        ...worldOptions,
        seed: snapshot.character.simulation.seed,
        clock: snapshot.character.simulation.clock,
      },
      regions: Object.fromEntries(regions),
      actorSystem: {
        nextEntityId: snapshot.world.actors.nextEntityId,
        nextPuddleId: snapshot.world.actors.nextPuddleId,
        hordes: [...snapshot.world.actors.hordes],
        acidGlobs: [...snapshot.world.actors.acidGlobs],
        acidPuddles: [...snapshot.world.actors.acidPuddles],
        castVolleys: [...snapshot.world.actors.castVolleys],
        castProjectiles: [...snapshot.world.actors.castProjectiles],
      },
      vehiclesNextId: snapshot.world.vehicles.nextId,
      vehiclesEnded: [...snapshot.world.vehicles.ended],
      vehiclesUnsettled: [...snapshot.world.vehicles.unsettled],
      vehiclesSwings: structuredClone(snapshot.world.vehicles.swings),
      blockEntitiesNextUid: savedInventory.entities.nextUid,
      spawned: [...snapshot.world.spawned],
      actorSpawnEligibility: structuredClone(snapshot.world.actorSpawnEligibility),
      rolledColumns: [...snapshot.world.rolledColumns],
      blockDamage: structuredClone(snapshot.world.blockDamage),
      fire: structuredClone(snapshot.world.fire),
      rubble: structuredClone(snapshot.world.rubble),
      support: structuredClone(snapshot.world.support),
      dug: structuredClone(snapshot.world.dug),
    },
    character: {
      id: snapshot.character.id,
      progression: snapshot.character.progression,
      simulation: {
        time: snapshot.character.simulation.time,
        enteredAt: snapshot.character.simulation.enteredAt,
        scheduler: snapshot.character.simulation.scheduler,
        needs: snapshot.character.simulation.needs,
        body: snapshot.character.simulation.body,
        exposures: snapshot.character.simulation.exposures,
        compression: snapshot.character.simulation.compression,
        ...(snapshot.character.simulation.pendingInterrupt === undefined
          ? {}
          : { pendingInterrupt: snapshot.character.simulation.pendingInterrupt }),
        ...(snapshot.character.simulation.dead === undefined ? {} : { dead: snapshot.character.simulation.dead }),
      },
      player: snapshot.character.player,
      aim: snapshot.character.aim,
      inventory: {
        nextItemUid: savedInventory.nextItemUid,
        nextDeadBodyId: savedInventory.nextDeadBodyId,
        deadBodies: savedInventory.deadBodies,
        deadBodyOrigins: savedInventory.deadBodyOrigins,
        pendingPiles: savedInventory.pendingPiles,
        hands: savedInventory.hands,
        worn: savedInventory.worn,
        looted: savedInventory.looted,
        quickbarOrigins: savedInventory.quickbarOrigins,
      },
      longAction: snapshot.character.longAction,
      playerCombat: snapshot.character.playerCombat,
      lightUid: snapshot.character.lightUid,
      quickbar: [...snapshot.character.quickbar],
      handling: snapshot.character.handling,
      playerAudio: snapshot.character.playerAudio,
      scenarioRun: snapshot.character.scenarioRun,
    },
  };
  return wire;
}

function restoreWirePayload(wire: WirePayload): SaveSnapshot {
  const chunks: EncodedChunk[] = [];
  const actors: { order: number; id: number; actor: ActorState }[] = [];
  const entities: BlockEntityState[] = [];
  const piles: InventoryState['piles'] = [];
  for (const region of Object.values(wire.world.regions)) {
    chunks.push(...region.chunks);
    actors.push(...region.actors);
    entities.push(...region.entities.map(({ order: _order, entity }) => entity));
    piles.push(...region.piles.map(({ order: _order, pile }) => pile));
  }
  const ordered = <T extends { order: number }>(values: T[]): T[] => values.sort((a, b) => a.order - b.order);
  // A column's chunks are consecutive in order, so a change of column starts the next one.
  const columns: SavedColumn[] = [];
  for (const { cx, cz, order: _order, ...chunk } of ordered(chunks)) {
    const column = columns.at(-1);
    if (column?.cx === cx && column.cz === cz) {
      column.chunks.push(chunk);
    } else {
      columns.push({ cx, cz, chunks: [chunk] });
    }
  }
  const snapshot: SaveSnapshot = {
    world: {
      id: wire.world.id,
      ...(wire.world.name === undefined ? {} : { name: wire.world.name }),
      ...(wire.world.power ? { power: structuredClone(wire.world.power) } : {}),
      ...(wire.world.vehicleMotion ? { vehicleMotion: structuredClone(wire.world.vehicleMotion) } : {}),
      columns,
      vehicles: {
        nextId: wire.world.vehiclesNextId,
        instances: ordered(Object.values(wire.world.regions).flatMap((region) => region.vehicles)).map(
          ({ order: _order, ...entry }) => entry,
        ),
        ended: [...wire.world.vehiclesEnded],
        unsettled: [...wire.world.vehiclesUnsettled],
        swings: structuredClone(wire.world.vehiclesSwings),
      },
      actors: { ...wire.world.actorSystem, actors: ordered(actors).map(({ order: _order, ...entry }) => entry) },
      spawned: [...wire.world.spawned],
      actorSpawnEligibility: structuredClone(wire.world.actorSpawnEligibility),
      rolledColumns: [...wire.world.rolledColumns],
      blockDamage: structuredClone(wire.world.blockDamage),
      fire: structuredClone(wire.world.fire),
      rubble: structuredClone(wire.world.rubble),
      support: structuredClone(wire.world.support),
      dug: structuredClone(wire.world.dug),
    },
    character: {
      ...wire.character,
      simulation: { ...wire.character.simulation, seed: wire.world.options.seed, clock: wire.world.options.clock },
      inventory: {
        ...wire.character.inventory,
        mounted: ordered(Object.values(wire.world.regions).flatMap((region) => region.mounted)).map(
          ({ mounted }) => mounted,
        ),
        piles: ordered(Object.values(wire.world.regions).flatMap((region) => region.piles)).map(({ pile }) => pile),
        entities: {
          nextUid: wire.world.blockEntitiesNextUid,
          seed: wire.world.options.seed,
          entities: ordered(Object.values(wire.world.regions).flatMap((region) => region.entities)).map(
            ({ entity }) => entity,
          ),
        },
      },
    },
  };
  return snapshot;
}

/** Runs cover the chunk in order and are maximal, so each chunk has exactly one encoding. */
function validateSavedChunk(chunk: SavedChunk, path: string): void {
  if (chunk.palette.some((id, i) => i > 0 && chunk.palette[i - 1]! >= id)) {
    throw new Error(`Invalid RLE palette at ${path}.palette`);
  }
  const used = new Set<number>();
  let end = 0;
  let previousId: number | undefined;
  for (const [ri, run] of chunk.runs.entries()) {
    if (run.length === 0 || run.start !== end || run.id >= chunk.palette.length) {
      throw new Error(`Malformed RLE run at ${path}.runs[${ri}]`);
    }
    if (run.id === previousId) {
      throw new Error(`Non-maximal RLE runs at ${path}.runs[${ri}]`);
    }
    used.add(run.id);
    end = run.start + run.length;
    previousId = run.id;
  }
  if (end !== CHUNK_VOLUME) {
    throw new Error(`RLE runs do not cover the chunk at ${path}.runs`);
  }
  if (used.size !== chunk.palette.length) {
    throw new Error(`Unused RLE palette entry at ${path}.palette`);
  }
}

function validateSavedColumns(columns: readonly SavedColumn[]): void {
  for (const [index, column] of columns.entries()) {
    const path = `world.columns[${index}]`;
    const previous = columns[index - 1];
    if (previous && (previous.cx > column.cx || (previous.cx === column.cx && previous.cz >= column.cz))) {
      throw new Error(`Unsorted or duplicate saved column at ${path}`);
    }
    if (column.chunks.length === 0) {
      throw new Error(`Empty saved column at ${path}`);
    }
    for (const [ci, chunk] of column.chunks.entries()) {
      if (ci > 0 && column.chunks[ci - 1]!.cy >= chunk.cy) {
        throw new Error(`Unsorted or duplicate saved chunk at ${path}.chunks[${ci}]`);
      }
      validateSavedChunk(chunk, `${path}.chunks[${ci}]`);
    }
  }
}

// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: cross-region ID, ordering, and ownership checks are intentionally centralized before restore.
function validateWire(wire: WirePayload, lookup?: SaveContentLookup): SaveSnapshot {
  validateSchema(wirePayloadSchema, wire, 'payload');
  const worldOptions = wire.world.options;
  assertClockHistory(worldOptions.clock, wire.character.simulation.time);
  assertScenarioRun(wire.character.scenarioRun, {
    calendar: calendarAt(worldOptions.clock, wire.character.simulation.time),
    dead: wire.character.simulation.dead !== undefined,
  });
  if ((wire.character.scenarioRun?.scenario ?? worldOptions.site) !== worldOptions.site) {
    throw new Error('Scenario run does not match saved site');
  }
  if (wire.character.handling.jobs.length > 0) {
    throw new Error('Pending handling jobs are not supported in save payloads');
  }
  const regions = new Set<string>();
  const chunkSet = new Set<string>();
  const entityIds = new Set<number>();
  const actorIds = new Set<number>();
  const origins = new Set<string>();
  const spawnKeys = new Set<string>();
  const regionChunks = WORLD_REGION_METRES / (CHUNK * worldOptions.blockSize);
  if (!Number.isSafeInteger(regionChunks) || regionChunks <= 0) {
    throw new Error('Invalid world region layout');
  }
  const chunkOrders: number[] = [];
  const actorOrders: number[] = [];
  const entityOrders: number[] = [];
  const pileOrders: number[] = [];
  const mountedOrders: number[] = [];
  const vehicleOrders: number[] = [];
  for (const [regionKey, region] of Object.entries(wire.world.regions)) {
    const [regionX, regionZ] = parseRegionKey(regionKey);
    if (regions.has(regionKey)) {
      throw new Error(`Duplicate region ${regionKey}`);
    }
    regions.add(regionKey);
    if (
      region.chunks.length +
        region.actors.length +
        region.entities.length +
        region.piles.length +
        region.mounted.length +
        region.vehicles.length ===
      0
    ) {
      throw new Error(`Empty region ${regionKey}`);
    }
    for (const { order, vehicle } of region.vehicles) {
      vehicleOrders.push(order);
      const [x, z] = vehicleRegion(vehicle, worldOptions.blockSize);
      if (x !== regionX || z !== regionZ) {
        throw new Error('Vehicle is in the wrong region');
      }
    }
    for (const chunk of region.chunks) {
      chunkOrders.push(chunk.order);
      const key = `${chunk.cx},${chunk.cy},${chunk.cz}`;
      if (chunkSet.has(key)) {
        throw new Error(`Duplicate chunk ${key}`);
      }
      chunkSet.add(key);
      if (Math.floor(chunk.cx / regionChunks) !== regionX || Math.floor(chunk.cz / regionChunks) !== regionZ) {
        throw new Error(`Chunk ${key} is in the wrong region`);
      }
    }
    for (const { order, id, actor: saved } of region.actors) {
      actorOrders.push(order);
      if (actorIds.has(id)) {
        throw new Error(`Duplicate actor id ${id}`);
      }
      actorIds.add(id);
      if (
        regionIndex(saved.body.pos[0], worldOptions.blockSize) !== regionX ||
        regionIndex(saved.body.pos[2], worldOptions.blockSize) !== regionZ
      ) {
        throw new Error(`Actor ${id} is in the wrong region`);
      }
    }
    for (const { order, entity } of region.entities) {
      entityOrders.push(order);
      if (entityIds.has(entity.uid)) {
        throw new Error(`Duplicate block entity id ${entity.uid}`);
      }
      entityIds.add(entity.uid);
      const origin = entity.origin.join(',');
      if (origins.has(origin)) {
        throw new Error(`Duplicate block entity origin ${origin}`);
      }
      origins.add(origin);
      if (
        regionIndex(entity.pos[0], worldOptions.blockSize) !== regionX ||
        regionIndex(entity.pos[2], worldOptions.blockSize) !== regionZ
      ) {
        throw new Error(`Block entity ${entity.uid} is in the wrong region`);
      }
    }
    for (const { order, mounted } of region.mounted) {
      mountedOrders.push(order);
      const { anchor } = mounted;
      if (!validFaceAnchor(anchor)) {
        throw new Error('Invalid mounted anchor');
      }
      const entity =
        anchor.kind === 'piece'
          ? Object.values(wire.world.regions)
              .flatMap((entry) => entry.entities)
              .find((entry) => entry.entity.uid === anchor.uid)?.entity
          : undefined;
      const pos = anchor.kind === 'cell' ? anchor.cell : entity?.pos;
      if (!pos || entity?.carried || (anchor.kind === 'piece' && anchor.part === 'leaf' && entity?.broken)) {
        throw new Error('Missing mounted support');
      }
      if (
        regionIndex(pos[0], worldOptions.blockSize) !== regionX ||
        regionIndex(pos[2], worldOptions.blockSize) !== regionZ
      ) {
        throw new Error('Mounted item is in the wrong region');
      }
    }
    for (const { order, pile } of region.piles) {
      pileOrders.push(order);
      if (
        regionIndex(pile.pos[0], worldOptions.blockSize) !== regionX ||
        regionIndex(pile.pos[2], worldOptions.blockSize) !== regionZ
      ) {
        throw new Error(`Pile at ${pile.pos.join(',')} is in the wrong region`);
      }
    }
  }
  const checkOrder = (orders: number[], label: string) => {
    const sorted = [...orders].sort((a, b) => a - b);
    if (sorted.some((order, index) => order !== index)) {
      throw new Error(`Invalid ${label} order`);
    }
  };
  checkOrder(chunkOrders, 'chunk');
  checkOrder(actorOrders, 'actor');
  checkOrder(entityOrders, 'block entity');
  checkOrder(pileOrders, 'pile');
  checkOrder(mountedOrders, 'mounted item');
  checkOrder(vehicleOrders, 'vehicle');
  if (
    new Set(wire.world.rolledColumns).size !== wire.world.rolledColumns.length ||
    wire.world.rolledColumns.some((key) => {
      const parts = key.split(',').map(Number);
      return parts.length !== 2 || parts.some((part) => !Number.isSafeInteger(part)) || parts.join(',') !== key;
    })
  ) {
    throw new Error('Invalid rolled column keys');
  }
  if (new Set(wire.world.spawned).size !== wire.world.spawned.length) {
    throw new Error('Duplicate actor spawn key');
  }
  for (const key of wire.world.spawned) {
    spawnKeys.add(key);
  }
  const snapshot = restoreWirePayload(wire);
  assertStanceTransition(snapshot);
  const spawner = new ActorSpawner();
  spawner.restoreState(snapshot.world.spawned);
  spawner.restoreEligibility(snapshot.world.actorSpawnEligibility, (id) => !lookup || lookup('actor', id));
  const { progression: savedProgression } = snapshot.character;
  assertMemberKeys(
    savedProgression.members.attributes,
    Object.keys(savedProgression.attributes),
    'character attributes',
  );
  assertMemberKeys(savedProgression.members.skills, Object.keys(savedProgression.skills), 'character skills');
  assertMemberKeys(savedProgression.members.skills, Object.keys(savedProgression.practice), 'character practice');
  const { scheduler: savedScheduler } = snapshot.character.simulation;
  assertMemberKeys(
    savedScheduler.registrations,
    savedScheduler.systems.map(({ id }) => id),
    'scheduler registrations',
  );
  for (const { actor: savedActor } of snapshot.world.actors.actors) {
    assertMemberKeys(savedActor.attributeMembers, Object.keys(savedActor.attributes), 'actor attributes');
  }
  assertSavedVehicleState(snapshot.world.vehicles, snapshot.world.vehicleMotion?.vehicleId);
  assertVehicleMotion(snapshot);
  validateSavedColumns(snapshot.world.columns);
  assertAimState(snapshot.character.aim);
  assertAimWobbleNoiseState(snapshot.character.aim.wobbleNoise);
  assertBreathHoldState(snapshot.character.aim.breath);
  validateActionReferences(snapshot, lookup);
  assertCastState(snapshot);
  collectItemIds(savedForest(snapshot), snapshot.character.inventory.nextItemUid);
  for (const { item, path } of savedForest(snapshot)) {
    if (item.firearm) {
      if (item.count !== 1) {
        throw new Error(`Mechanical firearm state needs one item at ${path}`);
      }
      assertFirearmState(item.firearm);
    }
  }
  const maxEntity = [...entityIds].reduce((maximum, id) => Math.max(maximum, id), 0);
  if (wire.world.blockEntitiesNextUid <= maxEntity) {
    throw new Error('Invalid next block entity id');
  }
  const maxActor = [...actorIds].reduce((maximum, id) => Math.max(maximum, id), 0);
  if (snapshot.world.actors.nextEntityId <= maxActor) {
    throw new Error('Next actor id does not exceed saved actor ids');
  }
  if (snapshot.world.id === snapshot.character.id) {
    throw new Error('World and character IDs must be distinct');
  }
  if (new Set(snapshot.world.actors.actors.map(({ id }) => id)).size !== snapshot.world.actors.actors.length) {
    throw new Error('Duplicate actor id');
  }
  if (
    new Set(snapshot.character.inventory.looted.map(([id]) => id)).size !== snapshot.character.inventory.looted.length
  ) {
    throw new Error('Duplicate looted item type');
  }
  if (
    new Set(snapshot.character.playerAudio.soundPicker.events.map(({ event }) => event)).size !==
    snapshot.character.playerAudio.soundPicker.events.length
  ) {
    throw new Error('Duplicate sound picker event');
  }
  if (lookup) {
    validateContentReferences(snapshot, worldOptions.startId, lookup);
  }
  return snapshot;
}

function assertMemberKeys(members: readonly string[], keys: readonly string[], label: string): void {
  if (!memberKeysMatch(members, keys)) {
    throw new Error(`Invalid saved membership for ${label}`);
  }
}

/**
 * A snapshot's parts are not all in it while a build is saved without them, so a reference that finds nothing may
 * point into one. It is refused by the load instead, which checks the whole again (`assertPartReferences`).
 */
const partsHidden = ({ world }: SaveSnapshot): boolean =>
  world.vehicles.instances.some(({ vehicle }) => !vehicle.fittings);

function validateWorkItems(
  tree: readonly { item: ItemState }[],
  itemsByUid: ReadonlyMap<number, ItemState>,
  hidden: boolean,
): void {
  for (const { item } of tree) {
    if (item.work && item.work.elapsed > item.work.duration) {
      throw new Error('Invalid craft work payload');
    }
    if (item.work?.repairTarget?.kind === 'item') {
      const target = itemsByUid.get(item.work.repairTarget.uid);
      if (target ? target.uid === item.uid || target.count !== 1 : !hidden) {
        throw new Error('Missing repair target');
      }
    }
  }
}

function ownsLongActionItem(
  job: SaveSnapshot['character']['longAction']['job'],
  tree: readonly { item: ItemState }[],
): boolean {
  if (job?.jobType === 'craft') {
    return tree.some(({ item }) => item.uid === job.workUid && item.work !== undefined);
  }
  if (job?.jobType === 'reading') {
    return tree.some(({ item }) => item.uid === job.bookUid && item.work === undefined);
  }
  if (job?.jobType === 'forceDoor' || job?.jobType === 'cutCell') {
    return tree.some(({ item }) => item.uid === job.toolUid && item.work === undefined);
  }
  if (job?.jobType === 'treatment') {
    return tree.some(({ item }) => item.uid === job.itemUid && item.type === job.itemType);
  }
  return true;
}

/** What furniture holds, capturing the piece's index among the saved ones. */
const IN_FURNITURE_PATH = /\.entities\[(\d+)\]\.pockets\[/;

/**
 * A cold store's food is saved as power last settled it, so it may trail the save; everything else is settled by the
 * capture. Which pieces are cold stores is content, so without `lookup` any piece's food may trail.
 */
function validateFoodWatermarks(
  snapshot: SaveSnapshot,
  tree: readonly { item: ItemState; path: string }[],
  lookup?: SaveContentLookup,
): void {
  const { clock: savedClock, time } = snapshot.character.simulation;
  const foodTimestamp = foodMillisecondsAt(calendarAt(savedClock, time));
  const mayTrail = (path: string): boolean => {
    const piece = IN_FURNITURE_PATH.exec(path);
    if (!piece) {
      return false;
    }
    return !lookup || lookup('coldStore', snapshot.character.inventory.entities.entities[Number(piece[1])]!.type);
  };
  for (const { item, path } of tree) {
    const behind = item.foodExposure && foodTimestamp - item.foodExposure.settledAtGameMilliseconds;
    if (behind !== undefined && (behind < 0 || (behind > 0 && !mayTrail(path)))) {
      throw new Error('Food exposure watermark differs from snapshot');
    }
  }
}

function validateSnipingAcquisition(snapshot: SaveSnapshot): void {
  const adsUid = snapshot.character.player.snipingAdsUid;
  if (adsUid !== undefined && !Object.values(snapshot.character.inventory.hands).some((item) => item?.uid === adsUid)) {
    throw new Error('Saved Sniping acquisition firearm is not held');
  }
}

/** The seat the player sits in is a fitting of a build the save holds. */
function validateSeatReference(snapshot: SaveSnapshot): void {
  const { seat } = snapshot.character.player;
  if (
    seat &&
    !snapshot.world.vehicles.instances.some(
      ({ id, vehicle }) =>
        id === seat.vehicleId && (vehicle.fittings?.some((fitting) => fitting.id === seat.fittingId) ?? true),
    )
  ) {
    throw new Error('Missing occupied seat');
  }
}

function missingJobItem(job: SaveSnapshot['character']['longAction']['job']): string {
  if (job?.jobType === 'reading') {
    return 'Missing reading book';
  }
  if (job && isStrikeJob(job.jobType)) {
    return 'Missing striking tool';
  }
  return job?.jobType === 'treatment' ? 'Missing treatment item' : 'Missing craft work item';
}

function validateActionReferences(snapshot: SaveSnapshot, lookup?: SaveContentLookup): void {
  validateSnipingAcquisition(snapshot);
  const { job } = snapshot.character.longAction;
  validateLongJob(job, snapshot.character.simulation.time);
  if (
    job &&
    alwaysRunsAt1x(job.jobType) &&
    !job.stopped &&
    (snapshot.character.simulation.compression.active || snapshot.character.simulation.compression.c !== 1)
  ) {
    throw new Error('Running forcing action cannot use compression');
  }
  const tree = [...savedForest(snapshot)];
  validateFoodWatermarks(snapshot, tree, lookup);
  const itemsByUid = new Map(tree.map(({ item }) => [item.uid, item]));
  const hidden = partsHidden(snapshot);
  validateWorkItems(tree, itemsByUid, hidden);
  if (!(ownsLongActionItem(job, tree) || hidden)) {
    throw new Error(missingJobItem(job));
  }
  if (
    job?.jobType === 'forceDoor' &&
    !snapshot.character.inventory.entities.entities.some(({ uid }) => uid === job.entityUid)
  ) {
    throw new Error('Missing forcing target');
  }
  if (snapshot.character.player.ladder?.on === false && !grabbedLadder(snapshot)) {
    throw new Error('Missing grabbed ladder');
  }
  validateSeatReference(snapshot);
}

/** The entity a pending ladder grab names, when the save holds it; its content check makes it a ladder. */
function grabbedLadder(
  snapshot: SaveSnapshot,
): SaveSnapshot['character']['inventory']['entities']['entities'][number] | undefined {
  const { ladder } = snapshot.character.player;
  return ladder?.on === false
    ? snapshot.character.inventory.entities.entities.find(({ uid }) => uid === ladder.grabbedUid)
    : undefined;
}

function validatePieceDisassemblyReferences(
  work: Extract<NonNullable<ItemState['work']>, { kind: 'pieceDisassembly' }>,
  path: string,
  check: (kind: Exclude<SaveContentKind, 'wearSlot'>, id: string, path: string) => void,
): void {
  check('furniture', work.furniture, `${path}.furniture`);
  if (work.boarding) {
    check('boarding', work.boarding, `${path}.boarding`);
  }
  work.outputs.forEach((output, index) => {
    check('item', output.item, `${path}.outputs[${index}].item`);
  });
}

const savedForest = (snapshot: SaveSnapshot) =>
  savedItemTree(snapshot.character.inventory, snapshot.world.vehicles, 'character.inventory', {
    rubble: snapshot.world.rubble,
    actors: snapshot.world.actors.actors,
  });

/**
 * The checks that read vehicle parts: unique uids under the next one, and every reference to a part. A snapshot that
 * leaves some parts out passes them only as far as it can, so the whole is checked before it is written and after a
 * load has built the parts again.
 */
export function assertPartReferences(snapshot: SaveSnapshot): void {
  collectItemIds(savedForest(snapshot), snapshot.character.inventory.nextItemUid);
  validateActionReferences(snapshot);
}

function validatePartServiceReferences(
  { site, part }: Extract<NonNullable<ItemState['work']>, { kind: 'partService' }>,
  path: string,
  check: (kind: 'furniture' | 'item', id: string, path: string) => void,
): void {
  if (site.kind === 'slot') {
    check('furniture', site.furniture, `${path}.site.furniture`);
  }
  check('item', part, `${path}.part`);
}

function validateItemContentReferences(
  snapshot: SaveSnapshot,
  check: (kind: Exclude<SaveContentKind, 'wearSlot'>, id: string, path: string, item?: ItemState) => void,
): void {
  for (const { item, path } of savedForest(snapshot)) {
    check('item', item.type, `${path}.type`, item);
    if (item.firearm?.roundType) {
      check('item', item.firearm.roundType, `${path}.firearm.roundType`);
    }
    item.firearm?.cylinder?.chambers.forEach((chamber, index) => {
      if (chamber.state === 'round') {
        check('item', chamber.roundType, `${path}.firearm.cylinder.chambers[${index}].roundType`);
      }
    });
    if (item.firearm?.retainedRoundType) {
      check('item', item.firearm.retainedRoundType, `${path}.firearm.retainedRoundType`);
    }
    item.firearm?.tube?.forEach((type, index) => {
      check('item', type, `${path}.firearm.tube[${index}]`);
    });
    item.firearm?.landings?.forEach(({ type }, index) => {
      check('item', type, `${path}.firearm.landings[${index}].type`);
    });
    item.cartridges?.forEach((type, index) => {
      check('item', type, `${path}.cartridges[${index}]`);
    });
    if (item.work?.kind === 'craft') {
      check('recipe', item.work.recipe, `${path}.work.recipe`);
    } else if (item.work?.kind === 'disassembly') {
      check('item', item.work.source, `${path}.work.source`);
      item.work.outputs.forEach((output, index) => {
        check('item', output.item, `${path}.work.outputs[${index}].item`);
      });
    } else if (item.work?.kind === 'pieceDisassembly') {
      validatePieceDisassemblyReferences(item.work, `${path}.work`, check);
    } else if (item.work?.kind === 'cellDisassembly') {
      check('block', item.work.target.block, `${path}.work.target.block`);
      item.work.outputs.forEach((output, index) => {
        check('item', output.item, `${path}.work.outputs[${index}].item`);
      });
    } else if (item.work?.kind === 'partService') {
      validatePartServiceReferences(item.work, `${path}.work`, check);
    }
  }
}

function validateDamageReferences(
  snapshot: SaveSnapshot,
  check: (kind: Exclude<SaveContentKind, 'wearSlot'>, id: string, path: string) => void,
): void {
  for (const [index, exposure] of snapshot.character.simulation.exposures.exposures.entries()) {
    check('damageKind', exposure.kind, `character.simulation.exposures.exposures[${index}].kind`);
  }
  const { meleeAction: action } = snapshot.character.playerCombat;
  if (action) {
    check('meleeDamageKind', action.weapon.type, 'character.playerCombat.meleeAction.weapon.type');
  }
}

function validateProgressionReferences(
  saved: SaveSnapshot['character']['progression'],
  check: (kind: Exclude<SaveContentKind, 'wearSlot'>, id: string, path: string) => void,
): void {
  for (const attribute of saved.members.attributes) {
    check('attribute', attribute, `character.progression.attributes.${attribute}`);
  }
  for (const skill of Object.keys(saved.skills)) {
    check('skill', skill, `character.progression.skills.${skill}`);
  }
  for (const skill of Object.keys(saved.waitingPractice)) {
    check('skill', skill, `character.progression.waitingPractice.${skill}`);
  }
  for (const skill of Object.keys(saved.practice)) {
    check('skill', skill, `character.progression.practice.${skill}`);
  }
  for (const [index, recipe] of saved.learnedRecipes.entries()) {
    check('recipe', recipe, `character.progression.learnedRecipes[${index}]`);
  }
  if (new Set(saved.learnedRecipes).size !== saved.learnedRecipes.length) {
    throw new Error('Duplicate learned recipe');
  }
  for (const ability of Object.keys(saved.abilities)) {
    check('ability', ability, `character.progression.abilities.${ability}`);
  }
  for (const pool of Object.keys(saved.pools)) {
    check('pool', pool, `character.progression.pools.${pool}`);
  }
}

function validateActorAttributeReferences(
  actors: ActorSystemState['actors'],
  check: (kind: Exclude<SaveContentKind, 'wearSlot'>, id: string, path: string) => void,
): void {
  for (const [index, savedActor] of actors.entries()) {
    check('actor', savedActor.actor.type, `world.actors[${index}].type`);
    for (const attribute of savedActor.actor.attributeMembers) {
      check('attribute', attribute, `world.actors[${index}].attributes.${attribute}`);
    }
  }
}

function validateWornReferences(
  worn: SaveSnapshot['character']['inventory']['worn'],
  lookup: SaveContentLookup,
  path = 'character.inventory.worn',
): void {
  for (const [slot, item] of Object.entries(worn)) {
    if (item === undefined || !lookup('wearSlot', slot, item)) {
      throw new Error(`Invalid wearSlot content id "${slot}" or occupant at ${path}.${slot}`);
    }
  }
}

function validateActorEquipmentReferences(
  snapshot: SaveSnapshot,
  lookup: SaveContentLookup,
  check: (kind: Exclude<SaveContentKind, 'wearSlot'>, id: string, path: string) => void,
): void {
  for (const [index, { spawn }] of snapshot.world.actorSpawnEligibility.instances.entries()) {
    if (spawn.outfitMix !== undefined) {
      check('outfitMix', spawn.outfitMix, `world.actorSpawnEligibility.instances[${index}].spawn.outfitMix`);
    }
  }
  for (const deadRecord of snapshot.character.inventory.deadBodies) {
    check(
      'actor' in deadRecord.look ? 'actor' : 'furniture',
      'actor' in deadRecord.look ? deadRecord.look.actor : deadRecord.look.type,
      `inventory.deadBodies.${deadRecord.id}.look`,
    );
    validateWornReferences(deadRecord.worn, lookup, `inventory.deadBodies.${deadRecord.id}.worn`);
  }
  for (const [index, savedActor] of snapshot.world.actors.actors.entries()) {
    if (savedActor.actor.outfit !== undefined) {
      check('actorOutfit', savedActor.actor.outfit, `world.actors[${index}].outfit`);
    }
    validateWornReferences(savedActor.actor.worn, lookup, `world.actors[${index}].worn`);
  }
}

function validateContentReferences(snapshot: SaveSnapshot, startId: string, lookup: SaveContentLookup): void {
  const check = (kind: Exclude<SaveContentKind, 'wearSlot'>, id: string, path: string, item?: ItemState) => {
    if (!lookup(kind, id, item)) {
      throw new Error(`Unknown ${kind} content id "${id}" at ${path}`);
    }
  };
  check('start', startId, 'world.options.startId');
  validateWornReferences(snapshot.character.inventory.worn, lookup);
  const savedBlocks = snapshot.world.columns.flatMap(({ cx, cz, chunks }) =>
    chunks.flatMap(({ cy, palette }) =>
      palette.map((id, index) => ({ id, path: `world.columns.${cx},${cy},${cz}.palette[${index}]` })),
    ),
  );
  for (const { id, path } of savedBlocks) {
    check('block', id, path);
  }
  if (snapshot.character.scenarioRun) {
    check('scenario', snapshot.character.scenarioRun.scenario, 'character.scenarioRun.scenario');
  }
  validateProgressionReferences(snapshot.character.progression, check);
  validateDamageReferences(snapshot, check);
  validateItemContentReferences(snapshot, check);
  for (const { id, vehicle } of snapshot.world.vehicles.instances) {
    if (vehicle.blueprint !== undefined) {
      check('vehicleBlueprint', vehicle.blueprint, `world.vehicles.${id}.blueprint`);
    }
    vehicle.sites?.forEach(({ site }, index) => {
      if (site) {
        check('item', site.provider, `world.vehicles.${id}.sites[${index}].site.provider`);
      }
    });
  }
  for (const [ei, entity] of snapshot.character.inventory.entities.entities.entries()) {
    check('furniture', entity.type, `character.inventory.entities[${ei}].type`);
    if (entity.process) {
      check('recipe', entity.process.recipe, `character.inventory.entities[${ei}].process.recipe`);
    }
  }
  const grabbed = grabbedLadder(snapshot);
  if (grabbed) {
    check('climbable', grabbed.type, 'character.player.ladder.grabbedUid');
  }
  snapshot.world.actors.acidPuddles.forEach((puddle, index) => {
    check('actor', puddle.type, `world.actors.acidPuddles[${index}].type`);
  });
  for (const [index, glob] of snapshot.world.actors.acidGlobs.entries()) {
    check('actor', glob.type, `world.actors.acidGlobs[${index}].type`);
  }
  for (const [index, { request }] of snapshot.world.actors.castVolleys.entries()) {
    check('ability', request.abilityId, `world.actors.castVolleys[${index}].request.abilityId`);
    check('damageKind', request.damageKind, `world.actors.castVolleys[${index}].request.damageKind`);
  }
  for (const [index, projectile] of snapshot.world.actors.castProjectiles.entries()) {
    check('ability', projectile.abilityId, `world.actors.castProjectiles[${index}].abilityId`);
    check('damageKind', projectile.damageKind, `world.actors.castProjectiles[${index}].damageKind`);
  }
  validateActorAttributeReferences(snapshot.world.actors.actors, check);
  validateActorEquipmentReferences(snapshot, lookup, check);
  for (const [index, [id]] of snapshot.character.inventory.looted.entries()) {
    check('item', id, `character.inventory.looted[${index}][0]`);
  }
  for (const [index, state] of snapshot.character.playerAudio.soundPicker.events.entries()) {
    check('sound', state.event, `character.playerAudio.soundPicker.events[${index}].event`);
  }
  for (const [index, system] of snapshot.character.simulation.scheduler.systems.entries()) {
    check('scheduler', system.id, `character.simulation.scheduler.systems[${index}].id`);
  }
}

function assertAcidGlobSources(state: ActorSystemState): void {
  for (const glob of state.acidGlobs) {
    if (glob.source >= state.nextEntityId) {
      throw new Error('Invalid acid glob source');
    }
  }
}

/** A paid volley names an item the save has issued; its source may since have left the world. */
function assertCastState(snapshot: SaveSnapshot): void {
  const { castVolleys, castProjectiles } = snapshot.world.actors;
  for (const volley of castVolleys) {
    if (!validCastVolleyState(volley) || volley.request.sourceItemUid >= snapshot.character.inventory.nextItemUid) {
      throw new Error('Invalid cast volley state');
    }
  }
  if (!castProjectiles.every(validCastProjectileState)) {
    throw new Error('Invalid cast projectile state');
  }
}

function assertStanceTransition(snapshot: SaveSnapshot): void {
  const { player } = snapshot.character;
  const t = player.stanceTransition;
  if (
    t &&
    (t.from !== player.stance ||
      (nextStance(t.from, 'crouch') !== t.to && nextStance(t.from, 'prone') !== t.to) ||
      (t.phase === 'returning' && PLAYER_STANCES.indexOf(t.to) >= PLAYER_STANCES.indexOf(t.from)))
  ) {
    throw new Error('Invalid stance transition');
  }
}

function assertSnapshot(snapshot: SaveSnapshot): void {
  canonicalStringify(snapshot, 'snapshot');
  validateSchema(
    obj({
      world: obj({
        id: str({ nonEmpty: true }),
        name: opt(str()),
        vehicles: vehiclesStateSchema,
        power: opt(powerState),
        vehicleMotion: opt(vehicleMotionSchema),
        columns: arr(
          obj({
            cx: safeInt,
            cz: safeInt,
            chunks: arr(obj({ cy: safeInt, palette: arr(str({ id: true }), 1), runs: arr(savedRun, 1) }), 1),
          }),
        ),
        actors: obj({
          nextEntityId: positiveInt,
          nextPuddleId: nonNegativeInt,
          actors: arr(obj({ id: positiveInt, actor })),
          hordes: arr(horde),
          acidGlobs: arr(acidGlob),
          acidPuddles: arr(acidPuddle),
          castVolleys: arr(castVolley),
          castProjectiles: arr(castProjectile),
        }),
        spawned: arr(str({ nonEmpty: true })),
        actorSpawnEligibility,
        rolledColumns: arr(str({ nonEmpty: true })),
        blockDamage: blockDamageSchema,
        fire: fireSchema,
        rubble: rubbleSchema,
        support: supportSchema,
        dug: dugSchema,
      }),
      character: obj({
        id: str({ nonEmpty: true }),
        progression,
        scenarioRun,
        simulation,
        player: playerState,
        aim,
        inventory,
        longAction,
        playerCombat,
        lightUid: nullable(positiveInt),
        quickbar: arr(nullable(positiveInt)),
        handling: obj({ jobs: arr(anyJson, 0) }),
        playerAudio,
      }),
    }),
    snapshot,
    'snapshot',
  );
  assertStanceTransition(snapshot);
  validateSavedColumns(snapshot.world.columns);
  assertAimState(snapshot.character.aim);
  assertAimWobbleNoiseState(snapshot.character.aim.wobbleNoise);
  assertBreathHoldState(snapshot.character.aim.breath);
  validateActionReferences(snapshot);
  assertAcidGlobSources(snapshot.world.actors);
  assertCastState(snapshot);
  const hordes = new Map<string, HordeState>();
  for (const hordeState of snapshot.world.actors.hordes) {
    if (hordes.has(hordeState.id)) {
      throw new Error(`Duplicate horde ${hordeState.id}`);
    }
    hordes.set(hordeState.id, hordeState);
  }
  for (const { actor: actorState } of snapshot.world.actors.actors) {
    if ((actorState.agent?.hordeId === undefined) !== (actorState.agent?.hordeOffset === undefined)) {
      throw new Error('Incomplete actor horde membership');
    }
    if (actorState.agent?.hordeId !== undefined) {
      const hordeState = hordes.get(actorState.agent.hordeId);
      if (!hordeState || hordeState.type !== actorState.type) {
        throw new Error(`Invalid horde membership ${actorState.agent.hordeId}`);
      }
    }
  }
  assertSavedVehicleState(snapshot.world.vehicles, snapshot.world.vehicleMotion?.vehicleId);
  assertVehicleMotion(snapshot);
  collectItemIds(savedForest(snapshot), snapshot.character.inventory.nextItemUid);
  const blockEntities = snapshot.character.inventory.entities;
  if (blockEntities.nextUid <= Math.max(0, ...blockEntities.entities.map(({ uid }) => uid))) {
    throw new Error('Invalid next block entity id');
  }
  if (snapshot.world.actors.nextEntityId <= Math.max(0, ...snapshot.world.actors.actors.map(({ id }) => id))) {
    throw new Error('Next actor id does not exceed saved actor ids');
  }
  if (WORLD_REGION_METRES / (CHUNK * 0.5) <= 0) {
    throw new Error('Invalid region layout');
  }
}

function packPayload(snapshot: SaveSnapshot, worldOptions: SaveWorldOptions, savedAtRealMs: number): WirePayload {
  assertSnapshot(snapshot);
  validateSchema(worldOptionsSchema, worldOptions, 'worldOptions');
  const wire = makeWirePayload(snapshot, worldOptions, savedAtRealMs);
  return wire;
}

export async function encodeSave(snapshot: SaveSnapshot, options: EncodeSaveOptions): Promise<Uint8Array> {
  const {
    version: requestedVersion,
    worldOptions: requestedWorldOptions,
    generation,
    maxPayloadBytes: configuredLimit,
    buildRevision: requestedBuildRevision,
  } = options;
  const snapshotCopy = structuredClone(snapshot);
  const version = structuredClone(requestedVersion ?? defaultVersion());
  const worldOptions = structuredClone(requestedWorldOptions);
  const maxPayloadBytes = configuredLimit ?? DEFAULT_MAX_PAYLOAD_BYTES;
  validateVersion(version);
  if (!Number.isSafeInteger(generation) || generation < 1) {
    throw new Error('Invalid save generation');
  }
  if (!Number.isSafeInteger(maxPayloadBytes) || maxPayloadBytes < 1) {
    throw new Error('Invalid payload limit');
  }
  const payload = packPayload(snapshotCopy, worldOptions, options.savedAtRealMs ?? 0);
  validateSchema(wirePayloadSchema, payload, 'payload');
  validateWire(payload);
  const payloadText = canonicalStringify(payload);
  const payloadBytes = new TextEncoder().encode(payloadText);
  if (payloadBytes.byteLength > maxPayloadBytes) {
    throw new Error(`Payload exceeds configured limit (${payloadBytes.byteLength} > ${maxPayloadBytes} bytes)`);
  }
  const identity: SaveVersionIdentity = {
    digest: await versionDigest(version),
    components: structuredClone(version),
    buildRevision: requestedBuildRevision ?? getBuildRevision(),
  };
  const envelope: Omit<Envelope, 'payload'> = {
    magic: MAGIC,
    schemaVersion: SAVE_SCHEMA_VERSION,
    versionIdentity: identity,
    generation,
    payloadByteLength: payloadBytes.byteLength,
    checksum: await sha256(payloadBytes),
  };
  const members = Object.entries(envelope).map(([key, value]) => [key, canonicalStringify(value)]);
  return gzip(new TextEncoder().encode(canonicalJsonObject({ ...Object.fromEntries(members), payload: payloadText })));
}

/** Unchecked version metadata of a save this build may refuse, for describing it to the player. */
export async function readSaveVersionMetadata(input: Uint8Array): Promise<Partial<SaveVersionIdentity> | undefined> {
  const envelopeBytes = await gunzipBounded(input.slice(), envelopeLimit(DEFAULT_MAX_PAYLOAD_BYTES));
  const envelope = JSON.parse(new TextDecoder().decode(envelopeBytes)) as unknown;
  return isRecord(envelope) && isRecord(envelope.versionIdentity)
    ? (envelope.versionIdentity as Partial<SaveVersionIdentity>)
    : undefined;
}

// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: ordered refusal gates must remain visible in the public decoder path.
export async function decodeSave(input: Uint8Array | ArrayBuffer, options: DecodeSaveOptions): Promise<DecodedSave> {
  const bytes = input instanceof Uint8Array ? input.slice() : new Uint8Array(input.slice(0));
  const {
    version: expectedVersion,
    buildRevision: runningBuildRevision,
    contentLookup,
    maxPayloadBytes: configuredLimit,
  } = options;
  const running = structuredClone(expectedVersion ?? defaultVersion());
  const maxPayloadBytes = configuredLimit ?? DEFAULT_MAX_PAYLOAD_BYTES;
  if (!Number.isSafeInteger(maxPayloadBytes) || maxPayloadBytes < 1) {
    throw new Error('Invalid payload limit');
  }
  const maxEnvelopeBytes = envelopeLimit(maxPayloadBytes);
  if (bytes.byteLength > maxEnvelopeBytes) {
    throw new Error('Save envelope exceeds configured limit');
  }
  const envelopeBytes = await gunzipBounded(bytes, maxEnvelopeBytes);
  let raw: string;
  let envelope: unknown;
  try {
    raw = new TextDecoder('utf-8', { fatal: true }).decode(envelopeBytes);
    envelope = JSON.parse(raw) as unknown;
  } catch (error) {
    throw new Error('Invalid or truncated UTF-8 JSON save', { cause: error });
  }
  if (!isRecord(envelope)) {
    throw new Error('Invalid save envelope');
  }
  const headerSchema = obj({
    magic: enumeration([MAGIC]),
    schemaVersion: positiveInt,
    versionIdentity: obj({
      digest: str(),
      components: versionComponentsSchema,
      buildRevision: str({ nonEmpty: true }),
    }),
    generation: positiveInt,
    payloadByteLength: nonNegativeInt,
    checksum: str(),
    payload: record(anyJson),
  });
  validateSchema(headerSchema, envelope, 'envelope', true);
  const parsed = envelope as unknown as Envelope;
  if (parsed.schemaVersion !== SAVE_SCHEMA_VERSION) {
    throw new SaveCompatibilityError(
      [{ kind: 'schema' }],
      `Save schema mismatch: saved ${parsed.schemaVersion}, running ${SAVE_SCHEMA_VERSION}`,
    );
  }
  validateVersion(parsed.versionIdentity.components, false);
  if (
    !HASH.test(parsed.versionIdentity.digest) ||
    (await versionDigest(parsed.versionIdentity.components)) !== parsed.versionIdentity.digest
  ) {
    throw new Error('Invalid save version identity digest');
  }
  if (parsed.versionIdentity.components.schemaVersion !== parsed.schemaVersion) {
    throw new SaveCompatibilityError([{ kind: 'schema' }], 'Save identity schema does not match its envelope');
  }
  validateVersion(running, false);
  const differences = versionDifferences(parsed.versionIdentity.components, running);
  if (differences.length > 0) {
    throw new SaveCompatibilityError(
      differences,
      `saved simulation ${parsed.versionIdentity.components.simulationHash} (build ${parsed.versionIdentity.buildRevision}), running simulation ${running.simulationHash} (build ${runningBuildRevision ?? getBuildRevision()})`,
    );
  }
  const payloadBytes = canonicalBytes(parsed.payload, { acceptTaggedNegativeZero: true });
  if (parsed.payloadByteLength > maxPayloadBytes || payloadBytes.byteLength > maxPayloadBytes) {
    throw new Error(`Payload exceeds configured limit (${payloadBytes.byteLength} > ${maxPayloadBytes} bytes)`);
  }
  if (parsed.payloadByteLength !== payloadBytes.byteLength) {
    throw new Error(`Payload length mismatch: declared ${parsed.payloadByteLength}, actual ${payloadBytes.byteLength}`);
  }
  if (!HASH.test(parsed.checksum) || (await sha256(payloadBytes)) !== parsed.checksum) {
    throw new Error('Save checksum mismatch');
  }
  if (canonicalStringify(envelope, '$', { acceptTaggedNegativeZero: true }) !== raw) {
    throw new Error('Non-canonical save encoding');
  }
  const payload = decodeNumberTags(parsed.payload) as WirePayload;
  validateSchema(wirePayloadSchema, payload, 'payload');
  const worldOptions = payload.world.options;
  const snapshot = validateWire(payload, contentLookup);
  if (options.addressedWorld !== undefined && snapshot.world.id !== options.addressedWorld) {
    throw new Error('Save payload world does not match its storage address');
  }
  return {
    snapshot: freezeSnapshot(snapshot),
    versionIdentity: {
      digest: parsed.versionIdentity.digest,
      components: freezeSnapshot(structuredClone(parsed.versionIdentity.components)) as SaveVersionComponents,
      buildRevision: parsed.versionIdentity.buildRevision,
    },
    generation: parsed.generation,
    savedAtRealMs: payload.savedAtRealMs,
    worldOptions: freezeSnapshot(structuredClone(worldOptions)) as SaveWorldIdentity,
  };
}
