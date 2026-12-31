import type { ActorRegions } from './actorRegions.ts';
import type { ActorDef } from './content.ts';
import type { Vec3 } from './coords.ts';
import type { ActorFootstepClock } from './footsteps.ts';
import { protectedCoreCell } from './fusedMassCarving.ts';
import type { FusedMassFigure } from './fusedMassFigure.ts';
import type { GlassMemory } from './glassHearing.ts';
import { type Item, type ItemState, snapshotItem } from './items.ts';
import type { WornItems } from './itemTree.ts';
import type { LightSpot, SpentLight } from './lightMemory.ts';
import type { Modifier } from './modifiers.ts';
import type { Body } from './physics.ts';
import type { Rng, RngState } from './random.ts';
import type { ActorBody } from './schema/actors.ts';
import type { Familiar } from './soundFamiliarity.ts';
import { actorBodyDimensions as measureActorBody } from './spawnClearance.ts';

export type ActorTier = 'active' | 'background' | 'unloaded';
export type AgentMode = 'idle' | 'stroll' | 'hesitate' | 'search' | 'chase' | 'investigate' | 'return';
export const actorBodyDimensions = measureActorBody;

export const requiredFigureSeeds = (type: ActorDef): readonly number[] => {
  if (type.figureSeeds === undefined) {
    throw new Error(`Actor type ${type.id} is missing its authored figureSeeds`);
  }
  return type.figureSeeds;
};

export const requiredGrabBand = (type: ActorDef): number => {
  if (type.attack?.grabBandMetres === undefined) {
    throw new Error(`Actor type ${type.id} is missing its authored attack.grabBandMetres`);
  }
  return type.attack.grabBandMetres;
};

export const actorAttackReachForDef = (type: ActorDef, body: ActorBody): number => {
  if (!type.attack) {
    return 0;
  }
  return type.model === 'fused-mass' ? type.attack.reach * body.scale : type.attack.reach;
};

/**
 * Effective eye-to-hand reach in metres, including leaning into a swing; weapon reach extends beyond it.
 * It applies to every melee weapon, not only the bare-handed attack, so it stays in code rather than on the fists class.
 */
export const PLAYER_ARM_REACH_M = 1.2;

export const validHitFlinchTime = (time: number | undefined): boolean =>
  time === undefined || (Number.isFinite(time) && time >= 0);
export const validStanceWeight = (weight: number | undefined): boolean =>
  weight === undefined || (Number.isFinite(weight) && weight >= 0 && weight <= 1);
export const validStepOffset = (offset: number | undefined): boolean =>
  offset === undefined || (Number.isFinite(offset) && Math.abs(offset) <= 0.5001);

export interface AgentState {
  hordeId?: string | undefined;
  hordeOffset?: Vec3 | undefined;
  home: Vec3;
  mode: AgentMode;
  investigationTier?: 'near' | 'far' | undefined;
  /** Per-body behavior stream; draws never perturb another body. */
  behaviorRng: Rng;
  /** Separate seeded stream keeps ambient sound timing from changing movement decisions. */
  soundRng: Rng;
  idleSoundTimer: number;
  glass: GlassMemory;
  lastNoiseId?: number | undefined;
  modeTimer: number;
  hesitationFrom?: 'idle' | 'stroll' | undefined;
  refusedAt?: number | undefined;
  leanTarget?: Vec3 | undefined;
  searchAnchor?: Vec3 | undefined;
  searchTimer: number;
  searchStrolling: boolean;
  searchHeading: Vec3;
  strollHeading: Vec3;
  obstacleWanderHeading?: Vec3 | undefined;
  obstacleWanderRemaining: number;
  /** Sim seconds until the actor next probes for a way past what holds it, whatever the last probe found. */
  wayAroundProbeWait: number;
  obstacleSlideSide: -1 | 0 | 1;
  /** Whether the last blow on a piece in the way did it no harm, so the horde stops counting it as progress in time. */
  bashResisted: boolean;
  obstacleBashWait: number;
  bodyLookTarget: number;
  headYawTarget: number;
  lookTimer: number;
  lastPerceived?: Vec3 | undefined;
  activeLight?: LightSpot | undefined;
  /** Every lamp finished with and neither forgotten nor seen dark since, oldest first. */
  spentLights: SpentLight[];
  /** The engine run being investigated. */
  engine?: { source: string; start: number } | undefined;
  /** The world sounds got used to; a horde member's are its horde's. */
  familiar: Familiar[];
  stimulusAt?: number | undefined;
  lastAlertAt?: number | undefined;
}

export interface Actor {
  outfit?: string;
  readonly carry: Item[];
  readonly worn: WornItems<Item>;
  agent?: AgentState;
  type: ActorDef;
  modifiers: Modifier[];
  /** Innate attribute values, before any modifier, on the ratio scale; one left out is average. */
  attributes: Record<string, number>;
  /** Derived tier; a single entity moves between update schedules without duplicating ownership. */
  tier?: ActorTier | undefined;
  body: Body;
  facing: Vec3;
  /** Separate seeded stream keeps melee damage variation and dismemberment rolls (both external hit
   * events) from shifting behaviorRng-driven AI. Each class weapon consumes one damage draw before its
   * dismemberment rolls, including zero-spread weapons, so contact draw order is stable. */
  dismemberRng: Rng;
  horizontalSpeed: number;
  obstacleContact: boolean;
  headYaw: number;
  chaseStance: boolean;
  swayValue: number;
  swayStart: number;
  swayTarget: number;
  swayElapsed: number;
  swayDuration: number;
  lurchValue: number;
  lurchStart: number;
  lurchTarget: number;
  lurchElapsed: number;
  lurchDuration: number;
  stumbleFactor: number;
  stumbleElapsed: number;
  stumbleDuration: number;
  /** Previous fixed-step pose used only by rendering interpolation. */
  renderPrevious: { pos: Vec3; facing: Vec3; headYaw: number; gaitPhase: number; time?: number };
  regions: ActorRegions;
  /** Exact mobgen actor seed shared with the renderer and persisted as simulation state. */
  figureSeed: number;
  /** A destroyed torso leaves an inert, gravity-bound entity that may be revived by a later system. */
  incapacitated: boolean;
  /** An incapacitated actor the player has searched: its worn and carried things are then in reach like a body's. */
  searched?: boolean;
  /** Set where the actor was put before its blocks were read; cleared once it is asked whether it stands clear. */
  awaitsGround?: boolean | undefined;
  attackWait: number;
  /** Seconds left in the current attack's telegraph windup; 0 = not winding up. Set to
   * type.attack.windup when an attack starts (alongside attackWait), counts down to exactly 0, then the
   * hit resolves (hurtPlayer or a miss) if the target is still in reach/LOS. */
  attackWindup: number;
  /** `acidSpit` telegraph: seconds left in the wind-up, 0 = not winding up. Progress for presentation is
   * `acidSpitWindupProgress`. */
  spitWindup: number;
  /** Seconds that the last heavy enough hit still holds it from moving and starting an attack; 0 = none. */
  staggerSimSeconds: number;
  /** Seconds until the next spit may start; counts down whatever the actor is doing. */
  spitWait: number;
  /** Sim seconds into a `pounce`, whose figure clip times its travel and hit; undefined while not pouncing. */
  pounceSimSeconds?: number | undefined;
  /** Seconds until the next pounce may start; counts down whatever the actor is doing. */
  pounceWait: number;
  /** Seeded stream for the spit's aim, apart from behaviorRng so a spit never shifts movement draws. */
  spitRng: Rng;
  /** Unwrapped gait phase; advances by π for each travelled stepLength metres. */
  gaitPhase: number;
  /** Surface footfall cadence advances only with grounded travel. */
  footstepClock: ActorFootstepClock;
  /** Elapsed wandering time, independent of the distance-driven gait. */
  wanderClock: number;
  /** Fixed-step slack/aggravated stance cross-fade (0..1); optional for backward-compatible saves. */
  stanceWeight?: number | undefined;
  /** Fixed-step visual root compensation for a one-step terrain snap, in metres. */
  stepOffset?: number | undefined;
  /** Fixed-step hit reaction time; optional for backward-compatible saves. */
  hitFlinchTime?: number | undefined;
  /** Bone ids severed so far, each one a bone whose disposition is `sever` (the built body's `severableParts`) —
   * cumulative, never un-severed. A renderer derives what to hide via `severedBoneSet` (src/core/boneTree.ts), not
   * stored pre-expanded here (a cut part already implies everything below it). */
  severed: string[];
  /** Voxel-grid cells of a fused mass's realized figure that hits have knocked out, ascending; empty for every
   * other type. Holes never change region health, damage or severing, but they change contact: a ray strikes
   * the flesh behind a hole or passes through it, and the body's collision shape, which terrain and other bodies
   * meet, loses them. See `src/core/fusedMassCarving.ts`, `fleshHit`; `src/core/fusedMassShape.ts`,
   * `FusedMassShape.keep`; and `src/core/physics.ts`, `overlapsBox`. */
  carved: number[];
}

export interface FusedMassMemberContribution {
  readonly partId: string;
  readonly rootBone: string;
  readonly regionIds: readonly string[];
}

/** Active member ownership is the seam for per-member attacks and reach; core is never a severable member. */
export const activeFusedMassMembers = (
  actor: Pick<Actor, 'type' | 'severed'>,
  body: ActorBody,
): readonly FusedMassMemberContribution[] => {
  if (actor.type.model !== 'fused-mass') {
    return [];
  }
  const severed = new Set(actor.severed);
  return (body.manifest?.parts ?? [])
    .filter((part) => part.severable && !severed.has(part.id))
    .map((part) => ({ partId: part.id, rootBone: part.rootBone, regionIds: part.regionIds }));
};

/** Remaining manifest members share the authored attack reach; with none, the unseverable core cannot attack. */
export const actorAttackReachMetres = (actor: Pick<Actor, 'type' | 'severed'>, body: ActorBody): number => {
  if (actor.type.model !== 'fused-mass' || activeFusedMassMembers(actor, body).length === 0) {
    return actor.type.model === 'fused-mass' ? 0 : (actor.type.attack?.reach ?? 0);
  }
  return actorAttackReachForDef(actor.type, body);
};

export type SavedAgentState = Omit<AgentState, 'behaviorRng' | 'soundRng' | 'lastNoiseId'> & {
  behaviorRng: RngState;
  soundRng: RngState;
  lastNoiseId: number | null;
};
export type ActorState = Omit<
  Actor,
  'agent' | 'type' | 'tier' | 'dismemberRng' | 'spitRng' | 'renderPrevious' | 'modifiers' | 'worn' | 'carry'
> & {
  attributeMembers: string[];
  agent?: SavedAgentState;
  type: string;
  dismemberRng: RngState;
  spitRng: RngState;
  worn: WornItems<ItemState>;
  carry: ItemState[];
};

export const validRngState = (state: unknown): state is RngState =>
  Array.isArray(state) && state.length === 4 && state.every((word) => Number.isSafeInteger(word));
export const validSpitTimers = (actor: ActorState): boolean =>
  Number.isFinite(actor.spitWindup) && actor.spitWindup >= 0 && Number.isFinite(actor.spitWait) && actor.spitWait >= 0;
export const validPounceTimers = (actor: ActorState): boolean =>
  (actor.pounceSimSeconds === undefined || (Number.isFinite(actor.pounceSimSeconds) && actor.pounceSimSeconds >= 0)) &&
  Number.isFinite(actor.pounceWait) &&
  actor.pounceWait >= 0;
export const validStaggerTime = (actor: ActorState): boolean =>
  Number.isFinite(actor.staggerSimSeconds) && actor.staggerSimSeconds >= 0;
const validActorFootstepClock = (clock: ActorFootstepClock): boolean =>
  Boolean(clock) &&
  Number.isFinite(clock.distanceUntilStep) &&
  clock.distanceUntilStep > 0 &&
  typeof clock.nextLongStep === 'boolean';
export const validActorBodyEventState = (actor: ActorState): boolean =>
  typeof actor.obstacleContact === 'boolean' &&
  Array.isArray(actor.severed) &&
  actor.severed.every((part) => typeof part === 'string') &&
  Array.isArray(actor.carved) &&
  actor.carved.every(
    (cell, index) => Number.isSafeInteger(cell) && cell >= 0 && (index === 0 || cell > actor.carved[index - 1]!),
  ) &&
  validActorFootstepClock(actor.footstepClock);
/** Holes play could make: only a type that carves has any, each on flesh in its grid, never the core cell. */
export const validCarvedCells = (figure: FusedMassFigure | undefined, carved: readonly number[]): boolean => {
  if (!figure) {
    return carved.length === 0;
  }
  const { owner } = figure.grid;
  const keep = protectedCoreCell(figure);
  return carved.every((cell) => cell < owner.length && owner[cell]! > 0 && cell !== keep);
};
export const validVec3State = (value: unknown): boolean =>
  Array.isArray(value) && value.length === 3 && value.every(Number.isFinite);

export const copy = (v: Vec3): Vec3 => [v[0], v[1], v[2]];

const actorSnapshotFields = [
  'outfit',
  'carry',
  'worn',
  'type',
  'body',
  'facing',
  'dismemberRng',
  'spitRng',
  'horizontalSpeed',
  'obstacleContact',
  'headYaw',
  'swayValue',
  'swayStart',
  'swayTarget',
  'swayElapsed',
  'swayDuration',
  'lurchValue',
  'lurchStart',
  'lurchTarget',
  'lurchElapsed',
  'lurchDuration',
  'stumbleFactor',
  'stumbleElapsed',
  'stumbleDuration',
  'regions',
  'figureSeed',
  'incapacitated',
  'searched',
  'awaitsGround',
  'attackWait',
  'attackWindup',
  'spitWindup',
  'staggerSimSeconds',
  'spitWait',
  'pounceSimSeconds',
  'pounceWait',
  'gaitPhase',
  'footstepClock',
  'wanderClock',
  'stanceWeight',
  'stepOffset',
  'hitFlinchTime',
  'severed',
  'carved',
  'agent',
  'chaseStance',
  'attributeMembers',
  'attributes',
] as const satisfies readonly (keyof ActorState)[];
type ActorSnapshotField = (typeof actorSnapshotFields)[number];
type ActorSnapshot = Pick<ActorState, ActorSnapshotField> &
  Record<Exclude<keyof ActorState, ActorSnapshotField>, never>;

type ActorSnapshotProjectors = {
  [K in ActorSnapshotField]-?: (actor: Actor) => ActorSnapshot[K];
} & Record<Exclude<keyof ActorState, ActorSnapshotField>, never>;

export const projectSnapshot = <Source extends object>(
  source: Source,
  projectors: Record<string, (source: Source) => unknown>,
): Record<string, unknown> =>
  Object.fromEntries(
    Object.entries(projectors).flatMap(([key, project]) => {
      const value = project(source);
      return value === undefined ? [] : [[key, value]];
    }),
  );

const actorSnapshotProjectors = {
  outfit: (actor) => actor.outfit,
  type: (actor) => actor.type.id,
  body: (actor) => ({
    ...actor.body,
    pos: [...actor.body.pos],
    vel: [...actor.body.vel],
    ...(actor.body.buried ? { buried: actor.body.buried.map((cell) => [...cell]) } : {}),
  }),
  facing: (actor) => [...actor.facing],
  dismemberRng: (actor) => [...actor.dismemberRng.state()] as RngState,
  spitRng: (actor) => [...actor.spitRng.state()] as RngState,
  horizontalSpeed: (actor) => actor.horizontalSpeed,
  obstacleContact: (actor) => actor.obstacleContact,
  headYaw: (actor) => actor.headYaw,
  swayValue: (actor) => actor.swayValue,
  swayStart: (actor) => actor.swayStart,
  swayTarget: (actor) => actor.swayTarget,
  swayElapsed: (actor) => actor.swayElapsed,
  swayDuration: (actor) => actor.swayDuration,
  lurchValue: (actor) => actor.lurchValue,
  lurchStart: (actor) => actor.lurchStart,
  lurchTarget: (actor) => actor.lurchTarget,
  lurchElapsed: (actor) => actor.lurchElapsed,
  lurchDuration: (actor) => actor.lurchDuration,
  stumbleFactor: (actor) => actor.stumbleFactor,
  stumbleElapsed: (actor) => actor.stumbleElapsed,
  stumbleDuration: (actor) => actor.stumbleDuration,
  regions: (actor) => ({ ...actor.regions }),
  figureSeed: (actor) => actor.figureSeed,
  incapacitated: (actor) => actor.incapacitated,
  searched: (actor) => actor.searched,
  awaitsGround: (actor) => actor.awaitsGround,
  attackWait: (actor) => actor.attackWait,
  attackWindup: (actor) => actor.attackWindup,
  spitWindup: (actor) => actor.spitWindup,
  staggerSimSeconds: (actor) => actor.staggerSimSeconds,
  spitWait: (actor) => actor.spitWait,
  pounceSimSeconds: (actor) => actor.pounceSimSeconds,
  pounceWait: (actor) => actor.pounceWait,
  gaitPhase: (actor) => actor.gaitPhase,
  footstepClock: (actor) => ({ ...actor.footstepClock }),
  wanderClock: (actor) => actor.wanderClock,
  stanceWeight: (actor) => actor.stanceWeight,
  stepOffset: (actor) => actor.stepOffset,
  hitFlinchTime: (actor) => actor.hitFlinchTime,
  severed: (actor) => [...actor.severed],
  carved: (actor) => [...actor.carved],
  chaseStance: (actor) => actor.chaseStance,
  attributeMembers: (actor) => Object.keys(actor.attributes).sort(),
  attributes: (actor) => ({ ...actor.attributes }),
} satisfies Omit<ActorSnapshotProjectors, 'agent' | 'worn' | 'carry'>;

export const snapshotActor = (
  id: number,
  actor: Actor,
  agent?: SavedAgentState,
  foodAt?: number,
): { id: number; actor: ActorSnapshot } => ({
  id,
  actor: projectSnapshot(actor, {
    agent: () => agent,
    carry: () => actor.carry.map((item) => snapshotItem(item, foodAt)),
    worn: () =>
      Object.fromEntries(
        Object.entries(actor.worn)
          .filter((entry) => entry[1] !== undefined)
          .map(([slot, item]) => [slot, snapshotItem(item!, foodAt)]),
      ),
    ...actorSnapshotProjectors,
  }) as ActorSnapshot,
});
