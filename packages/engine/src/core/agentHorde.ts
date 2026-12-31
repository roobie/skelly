import { horizontalDistance } from './actorMotion.ts';
import type { ContinuousSound, HearingTier, PlayerSense, SoundHearing, SoundSource } from './actorSense.ts';
import { type Actor, copy, projectSnapshot, validRngState, validVec3State } from './actorState.ts';
import type { ActorSystemOptions } from './actorSystem.ts';
import { heardTarget, soundTier, surerHearing, surerTier, visibleLightTarget } from './agentPerception.ts';
import type { Vec3 } from './coords.ts';
import type { DayPhase } from './dayPhase.ts';
import type { EntityId, EntityStore } from './entities.ts';
import {
  acceptGlass,
  copyGlassMemory,
  type GlassMemory,
  type GlassPulse,
  heardGlass,
  validGlassMemory,
} from './glassHearing.ts';
import { liveNoises, newNoises, surestNoise } from './noise.ts';
import type { Rng, RngState } from './random.ts';
import type { ActorDef } from './schema.ts';
import { LegSearches, legStands, legTop, metresBeside, pickLeg } from './siegeLegs.ts';
import { copyFamiliar, type Familiar, familiarise, stillFamiliar, validFamiliar } from './soundFamiliarity.ts';
import { isEngineSource } from './vehicleNoise.ts';

/** A committed source and its certainty; a seen light is exact, so it takes the near tier and sound's pursuit. */
export interface HordeFollowed {
  tier: HearingTier;
  source: string;
  /** The run of an engine, which alone carries one: started again, it is a new source. */
  start?: number | undefined;
}
/**
 * How near a horde has come to the source it follows, how long it has gained no ground on it, and how long only blows
 * that did no harm have held it there.
 */
export interface HordeApproach {
  closestMetres: number;
  stalledSimSeconds: number;
  resistedSimSeconds: number;
}
/** A horde going for a tower's legs, one at a time; `leg` is the lowest cell of the one it strikes. */
export interface HordeSiege {
  leg: Vec3;
  approach: HordeApproach;
}
/** A tower, known by a leg of it, that a horde leaves alone for a while because it could not hurt it. */
export interface HordeRefusal {
  leg: Vec3;
  remainingSimSeconds: number;
}
/** What a member walks to and strikes: a sounding piece, or with `siege` the cell of a tower's leg. */
export interface StrikeTarget {
  readonly pos: Vec3;
  readonly attack?: ContinuousSound['attack'];
  readonly siege?: boolean;
}
const legTarget = ([x, y, z]: Vec3): StrikeTarget => ({
  pos: [x + 0.5, y, z + 0.5],
  attack: { min: [x, y, z], max: [x + 1, y + 1, z + 1] },
  siege: true,
});
export const HORDE_MODES = ['stray', 'roam', 'noise', 'light', 'release'] as const;
export interface HordeState {
  id: string;
  type: string;
  /** Where the horde's last attention was; with nothing drawing it, the horde strays around it. */
  attention: Vec3;
  target: Vec3;
  /** `release` heads for `target` without forgetting it, so an event's horde reaches where it was sent. */
  mode: (typeof HORDE_MODES)[number];
  roamTimer: number;
  riledUntilSimSeconds?: number | undefined;
  /** Present while pursuing a sound or light. */
  followed?: HordeFollowed | undefined;
  /** Present while pursuing a sound or light. */
  approach?: HordeApproach | undefined;
  /** Present while it goes for a tower's legs, beside its mode. */
  siege?: HordeSiege | undefined;
  refused?: HordeRefusal | undefined;
  /** World sources the horde got used to; they no longer draw it. */
  habituated: Familiar[];
  glass: GlassMemory;
  lastNoiseId: number;
  rng: RngState;
}
const hearingTiers: readonly HearingTier[] = ['near', 'far'];
const validApproach = (approach: HordeApproach): boolean =>
  [approach.closestMetres, approach.stalledSimSeconds, approach.resistedSimSeconds].every(
    (value) => Number.isFinite(value) && value >= 0,
  );
const validCell = (cell: Vec3): boolean => validVec3State(cell) && cell.every(Number.isSafeInteger);
const validSiege = ({ siege, refused }: HordeState): boolean =>
  (siege === undefined || (validCell(siege.leg) && validApproach(siege.approach))) &&
  (refused === undefined || (validCell(refused.leg) && refused.remainingSimSeconds > 0));
const validFollowed = (horde: HordeState): boolean =>
  horde.followed === undefined || horde.approach === undefined
    ? horde.mode !== 'noise' && horde.mode !== 'light' && horde.followed === undefined && horde.approach === undefined
    : (horde.mode === 'noise' || horde.mode === 'light') &&
      hearingTiers.includes(horde.followed.tier) &&
      horde.followed.source.length > 0 &&
      validRun(horde.followed) &&
      validApproach(horde.approach);
const validRun = ({ source, start }: HordeFollowed): boolean =>
  isEngineSource(source) ? Number.isSafeInteger(start) && start! >= 0 : start === undefined;
export const validHordeSnapshotState = (
  horde: HordeState,
  hasHorde: boolean,
  resolveType: (id: string) => ActorDef | undefined,
): boolean =>
  horde.id.length > 0 &&
  !hasHorde &&
  resolveType(horde.type) !== undefined &&
  validVec3State(horde.attention) &&
  validVec3State(horde.target) &&
  HORDE_MODES.includes(horde.mode) &&
  Number.isFinite(horde.roamTimer) &&
  horde.roamTimer >= 0 &&
  (horde.riledUntilSimSeconds === undefined ||
    (horde.mode === 'release' && Number.isFinite(horde.riledUntilSimSeconds) && horde.riledUntilSimSeconds >= 0)) &&
  validGlassMemory(horde.glass) &&
  Number.isSafeInteger(horde.lastNoiseId) &&
  horde.lastNoiseId >= 0 &&
  validFollowed(horde) &&
  validSiege(horde) &&
  validFamiliar(horde.habituated) &&
  validRngState(horde.rng);
const hordeSnapshotFields = [
  'id',
  'type',
  'attention',
  'target',
  'mode',
  'roamTimer',
  'riledUntilSimSeconds',
  'followed',
  'approach',
  'siege',
  'refused',
  'habituated',
  'glass',
  'lastNoiseId',
  'rng',
] as const satisfies readonly (keyof HordeState)[];
type HordeSnapshotField = (typeof hordeSnapshotFields)[number];
export type HordeSnapshot = Pick<HordeState, HordeSnapshotField> &
  Record<Exclude<keyof HordeState, HordeSnapshotField>, never>;
interface HordeSnapshotInput {
  readonly horde: Omit<HordeState, 'rng'>;
  readonly rng: Rng;
}
export type HordeSnapshotProjectors = {
  [K in HordeSnapshotField]-?: (input: HordeSnapshotInput) => HordeSnapshot[K];
} & Record<Exclude<keyof HordeState, HordeSnapshotField>, never>;
export const copySiege = ({ leg, approach }: HordeSiege): HordeSiege => ({
  leg: copy(leg),
  approach: { ...approach },
});
export const copyRefusal = ({ leg, remainingSimSeconds }: HordeRefusal): HordeRefusal => ({
  leg: copy(leg),
  remainingSimSeconds,
});
const hordeSnapshotProjectors = {
  id: ({ horde }) => horde.id,
  type: ({ horde }) => horde.type,
  attention: ({ horde }) => [...horde.attention],
  target: ({ horde }) => [...horde.target],
  mode: ({ horde }) => horde.mode,
  roamTimer: ({ horde }) => horde.roamTimer,
  riledUntilSimSeconds: ({ horde }) => horde.riledUntilSimSeconds,
  followed: ({ horde }) => horde.followed && { ...horde.followed },
  approach: ({ horde }) => horde.approach && { ...horde.approach },
  siege: ({ horde }) => horde.siege && copySiege(horde.siege),
  refused: ({ horde }) => horde.refused && copyRefusal(horde.refused),
  habituated: ({ horde }) => copyFamiliar(horde.habituated),
  glass: ({ horde }) => copyGlassMemory(horde.glass),
  lastNoiseId: ({ horde }) => horde.lastNoiseId,
  rng: ({ rng }) => [...rng.state()] as RngState,
} satisfies HordeSnapshotProjectors;
export const snapshotHorde = (horde: Omit<HordeState, 'rng'>, rng: Rng): HordeSnapshot =>
  projectSnapshot({ horde, rng }, hordeSnapshotProjectors) as HordeSnapshot;

/** The player's noises share one source, so a newer one heard near again refines the target like a hum does. */
const PLAYER_NOISE_SOURCE = 'player-noise';
const GLASS_SOURCE = 'glass:';
const lightKey = (pos: Readonly<Vec3>): string => `world-light:${pos.join(',')}`;
/** What a commitment keeps of an engine's run; every engine sounds as a `ContinuousSound`. */
const runOf = (key: string, source: SoundSource): { start?: number } =>
  isEngineSource(key) ? { start: (source as ContinuousSound).start } : {};
/** A wander or release point is a place to walk to, so it is reached close by; a followed source uses its arrival radius. */
export const HORDE_ARRIVAL_METRES = 3;
const reached = (from: Vec3, target: Vec3, blockSize: number, withinMetres = HORDE_ARRIVAL_METRES): boolean =>
  horizontalDistance(from, target) * blockSize <= withinMetres;

const samePlace = (a: Vec3, b: Vec3): boolean => a[0] === b[0] && a[1] === b[1] && a[2] === b[2];

/** Ends the source commitment so wandering can resume from the group's last attention. */
const settle = (horde: Omit<HordeState, 'rng'>, night: boolean): void => {
  horde.riledUntilSimSeconds = undefined;
  horde.followed = undefined;
  horde.approach = undefined;
  horde.mode = night ? 'roam' : 'stray';
  horde.roamTimer = 0;
};

/** A shot or a smash, which happens once, unlike what goes on sounding. */
const isDiscrete = (source: string): boolean => source === PLAYER_NOISE_SOURCE || source.startsWith(GLASS_SOURCE);

/** The surer hearing wins; as sure, a shot or a smash wins over an engine, which will still be there to hear. */
const surerCandidate = (a: { key: string; hearing: SoundHearing }, b: { key: string; hearing: SoundHearing }) => {
  if (a.hearing.tier === b.hearing.tier) {
    if (isDiscrete(a.key) && isEngineSource(b.key)) {
      return true;
    }
    if (isEngineSource(a.key) && isDiscrete(b.key)) {
      return false;
    }
  }
  return surerHearing(a.hearing, b.hearing) < 0;
};

/**
 * Equal-certainty sources cannot keep diverting a commitment; an exact re-observation can refine its own target, an
 * engine started again is heard afresh, and a shot or a smash interrupts an engine no surer than it.
 */
const movesHorde = ({
  horde,
  tier,
  source,
  start,
}: {
  horde: Omit<HordeState, 'rng'>;
  tier: HearingTier;
  source: string;
  start?: number | undefined;
}): boolean =>
  horde.followed === undefined ||
  surerTier(tier, horde.followed.tier) ||
  (tier === 'near' && source === horde.followed.source) ||
  (source === horde.followed.source && start !== horde.followed.start) ||
  (isDiscrete(source) && isEngineSource(horde.followed.source) && !surerTier(horde.followed.tier, tier));

const freshApproach = (from: Vec3, target: Vec3, blockSize: number): HordeApproach => ({
  closestMetres: horizontalDistance(from, target) * blockSize,
  stalledSimSeconds: 0,
  resistedSimSeconds: 0,
});

/** A place someone noticed their prey at, and whether it is up, as seen from a leg's lowest cell. */
interface NoticedPlace {
  readonly place: Vec3;
  readonly isUp: (leg: Vec3) => boolean;
}

/** Sends a horde to a seeded point within a band around `around`, and draws how long it walks there before re-picking. */
const wanderAround = ({
  horde,
  rng,
  around,
  minMetres,
  maxMetres,
  blockSize,
}: {
  horde: Omit<HordeState, 'rng'>;
  rng: Rng;
  around: Vec3;
  minMetres: number;
  maxMetres: number;
  blockSize: number;
}): void => {
  const angle = rng.range(-Math.PI, Math.PI);
  const distance = rng.range(minMetres, maxMetres) / blockSize;
  horde.target = [around[0] + Math.cos(angle) * distance, around[1], around[2] + Math.sin(angle) * distance];
  horde.roamTimer = rng.range(16, 28);
};

/**
 * A horde's members in entity-store order, and those chasing. Kept by the actor lifecycle owner and the mode setter, so
 * a horde query walks its own members and a member's chase is seen by the next member's query in the same update.
 */
interface HordeGroup {
  readonly members: Map<EntityId, Actor>;
  readonly chasing: Set<Actor>;
}

/**
 * Whether an actor takes part in its horde's decisions: chasing, sensing light, and the group's centre. A downed body
 * keeps its horde id and kit but can no longer act, so it must hold nothing for the group that the living cannot end.
 */
const takesPart = (actor: Actor): boolean => actor.agent?.hordeId !== undefined && !actor.incapacitated;

export class AgentHorde {
  private readonly options: Pick<
    ActorSystemOptions,
    | 'blockSize'
    | 'isSoundBlocking'
    | 'isSolid'
    | 'isOpaque'
    | 'isSunExposedAt'
    | 'tuning'
    | 'legTerrain'
    | 'watchChunks'
  >;
  private readonly store: EntityStore<Actor>;
  private readonly legSearches: LegSearches | undefined;
  constructor(options: AgentHorde['options'], store: EntityStore<Actor>) {
    this.options = options;
    this.store = store;
    const { legTerrain, blockSize, watchChunks } = options;
    this.legSearches = legTerrain && new LegSearches(legTerrain, { blockSize, keeps: watchChunks !== undefined });
  }

  /** The owner of the world's chunk watcher passes on what it reports. */
  terrainChanged(cx: number, cy: number, cz: number, cell?: Readonly<Vec3>): void {
    this.legSearches?.changed(cx, cy, cz, cell);
  }

  readonly hordes = new Map<string, { state: Omit<HordeState, 'rng'>; rng: Rng }>();
  private readonly groups = new Map<string, HordeGroup>();

  /** Adds the newest stored actor to its horde; only the newest keeps members in store order. */
  join(id: EntityId, actor: Actor): void {
    if (id !== this.store.nextId - 1 || this.store.get(id) !== actor) {
      throw new Error(`Horde member ${id} is not the newest stored actor`);
    }
    this.addMember(id, actor);
  }

  private addMember(id: EntityId, actor: Actor): void {
    if (!takesPart(actor)) {
      return;
    }
    const hordeId = actor.agent!.hordeId!;
    let group = this.groups.get(hordeId);
    if (!group) {
      group = { members: new Map(), chasing: new Set() };
      this.groups.set(hordeId, group);
    }
    group.members.set(id, actor);
    if (actor.agent!.mode === 'chase') {
      group.chasing.add(actor);
    }
  }

  /** Drops an actor that stops taking part in its horde: it left the store or lies downed. */
  leave(id: EntityId, actor: Actor): void {
    const group = actor.agent?.hordeId === undefined ? undefined : this.groups.get(actor.agent.hordeId);
    group?.members.delete(id);
    group?.chasing.delete(actor);
  }

  /** Rebuilds every horde's members from a restored store, in its order. */
  indexMembers(): void {
    this.groups.clear();
    for (const [id, actor] of this.store.entries()) {
      this.addMember(id, actor);
    }
  }

  /** Records a member starting or ending a chase; the agent's mode setter calls it on every change. */
  chaseChanged(actor: Actor, chasing: boolean): void {
    const group = actor.agent?.hordeId === undefined ? undefined : this.groups.get(actor.agent.hordeId);
    if (chasing && takesPart(actor)) {
      group?.chasing.add(actor);
    } else {
      group?.chasing.delete(actor);
    }
  }

  /** A horde's members in store order. */
  members(hordeId: string): IterableIterator<[EntityId, Actor]> {
    return (this.groups.get(hordeId)?.members ?? new Map<EntityId, Actor>()).entries();
  }

  /** Whether any member of the horde is chasing. */
  chasing(hordeId: string): boolean {
    return (this.groups.get(hordeId)?.chasing.size ?? 0) > 0;
  }

  /** The mean position of the horde's members, or undefined once none is left. */
  hordeCenter(hordeId: string): Vec3 | undefined {
    const members = [...(this.groups.get(hordeId)?.members.values() ?? [])];
    if (members.length === 0) {
      return undefined;
    }
    return members.reduce<Vec3>(
      (sum, actor) => [
        sum[0] + actor.body.pos[0] / members.length,
        sum[1] + actor.body.pos[1] / members.length,
        sum[2] + actor.body.pos[2] / members.length,
      ],
      [0, 0, 0],
    );
  }

  /**
   * The sounding source a horde is attacking: the one it follows, heard near, that content says provokes an attack.
   * Derived from what is saved and what sounds now, so falling silent ends it and loading resumes it.
   */
  private attacked(horde: Omit<HordeState, 'rng'>, sounds: PlayerSense['soundSources']): ContinuousSound | undefined {
    const { followed, mode } = horde;
    if (mode !== 'noise' || followed?.tier !== 'near' || this.chasing(horde.id)) {
      return undefined;
    }
    return sounds?.find(({ key, attack }) => attack && key === followed.source);
  }

  /** What a member's horde is attacking: the leg it besieges, or else the source that provokes it. */
  attackedBy(actor: Actor, sounds: PlayerSense['soundSources']): StrikeTarget | undefined {
    const horde = this.hordeOf(actor);
    if (horde?.siege) {
      return legTarget(horde.siege.leg);
    }
    return horde && this.attacked(horde, sounds);
  }

  private hordeOf(actor: Actor): Omit<HordeState, 'rng'> | undefined {
    return actor.agent?.hordeId === undefined ? undefined : this.hordes.get(actor.agent.hordeId)?.state;
  }

  /** Every member of every horde that besieges a leg. */
  *besiegers(): Generator<Actor> {
    for (const { state } of this.hordes.values()) {
      if (state.siege) {
        for (const [, actor] of this.members(state.id)) {
          yield actor;
        }
      }
    }
  }

  private towerOf(leg: Vec3, def: ActorDef): readonly Vec3[] {
    return this.legSearches?.tower(leg, def.agent!.hordeSiegeLegMetres) ?? [];
  }

  /** Whether a place is within a leg's reach, sideways, of the tower a leg belongs to. */
  private besideTower(leg: Vec3, def: ActorDef, place: Vec3, isUp: NoticedPlace['isUp'] = () => true): boolean {
    const { blockSize } = this.options;
    const metres = def.agent!.hordeSiegeLegMetres;
    return this.towerOf(leg, def).some((each) => metresBeside(each, place, blockSize) <= metres && isUp(each));
  }

  /** Sets a horde on the leg to strike next and starts its approach over. */
  private besiege(horde: Omit<HordeState, 'rng'>, leg: Vec3, from: Vec3): void {
    horde.target = legTarget(leg).pos;
    horde.siege = { leg: copy(leg), approach: freshApproach(from, horde.target, this.options.blockSize) };
  }

  /**
   * Starts a siege if the noticed place is up beside a standing leg of a tower the horde has not refused. Sideways
   * reach finds the tower; from then on all its legs count, wherever on it the prey is.
   */
  private startSiege(
    horde: Omit<HordeState, 'rng'>,
    { def, night }: { def: ActorDef; night: boolean },
    { place, isUp }: NoticedPlace,
  ): boolean {
    const { legTerrain, blockSize } = this.options;
    if (!legTerrain) {
      return false;
    }
    const metres = def.agent!.hordeSiegeLegMetres;
    const [beside] = this.legSearches!.near(place, metres)
      .filter(isUp)
      .sort((a, b) => metresBeside(a, place, blockSize) - metresBeside(b, place, blockSize));
    // The centre walks every member, and each member asks this of each sighting, so it is asked only beside a leg.
    const from = beside && this.hordeCenter(horde.id);
    if (!(beside && from)) {
      return false;
    }
    const tower = this.towerOf(beside, def);
    const span = metres / blockSize;
    const { refused } = horde;
    if (
      refused &&
      tower.some(([x, , z]) => Math.abs(x - refused.leg[0]) <= span && Math.abs(z - refused.leg[2]) <= span)
    ) {
      return false;
    }
    settle(horde, night);
    horde.attention = copy(place);
    this.besiege(horde, pickLeg(legTerrain, tower)!, from);
    return true;
  }

  /** A sound heard near from up beside a leg starts a siege; the noise is left for the horde's other hearing. */
  private hearSiege(
    horde: Omit<HordeState, 'rng'>,
    { def, from, night, nowSimSeconds }: { def: ActorDef; from: Vec3; night: boolean; nowSimSeconds: number },
    player: PlayerSense,
  ): boolean {
    const { legTerrain } = this.options;
    if (!legTerrain) {
      return false;
    }
    const sources: SoundSource[] = [
      ...liveNoises(player.noises ?? [], nowSimSeconds),
      ...(player.soundSources ?? []).filter(({ key }) => !horde.habituated.some(({ source }) => source === key)),
    ];
    return sources.some(
      (source) =>
        this.hears(def, from, source)?.tier === 'near' &&
        this.startSiege(
          horde,
          { def, night },
          { place: source.pos, isUp: (leg) => source.pos[1] > legTop(legTerrain, leg) },
        ),
    );
  }

  /**
   * Keeps a siege going: the next leg of the tower once one has fallen, until none stands, and no longer once blows
   * that do no harm have held the horde there, or it cannot get there, as for any source it follows.
   */
  private siegeOn(
    horde: Omit<HordeState, 'rng'>,
    { def, from, night, dt }: { def: ActorDef; from: Vec3; night: boolean; dt: number },
  ): void {
    const { legTerrain } = this.options;
    const siege = horde.siege!;
    if (!legTerrain || this.bash(horde) === 'unloaded') {
      return;
    }
    if (!legStands(legTerrain, siege.leg)) {
      const next = pickLeg(legTerrain, this.towerOf(siege.leg, def));
      if (next) {
        this.besiege(horde, next, from);
      } else {
        horde.siege = undefined;
      }
      return;
    }
    const { approach } = siege;
    if (this.arrivedAtSource({ horde, approach, center: from, dt, agent: def.agent!, attacking: true })) {
      horde.refused = { leg: siege.leg, remainingSimSeconds: def.agent!.hordeSiegeRefusalSimSeconds };
      horde.siege = undefined;
      settle(horde, night);
    }
  }

  /** A refusal wears off in the horde's own time, so none passes while it is unloaded. */
  private wearRefusal(horde: Omit<HordeState, 'rng'>, dt: number): void {
    if (!horde.refused || this.bash(horde) === 'unloaded') {
      return;
    }
    const remainingSimSeconds = horde.refused.remainingSimSeconds - dt;
    horde.refused = remainingSimSeconds > 0 ? { leg: horde.refused.leg, remainingSimSeconds } : undefined;
  }

  /** Where a member heads with its horde: its place in the formation, or the source itself while the horde attacks it. */
  hordeTarget(actor: Actor, sounds?: PlayerSense['soundSources']): Vec3 | undefined {
    if (!actor.agent || actor.agent.hordeId === undefined || actor.agent.hordeOffset === undefined) {
      return undefined;
    }
    const attacked = this.attackedBy(actor, sounds);
    if (attacked) {
      return copy(attacked.pos);
    }
    const horde = this.hordes.get(actor.agent.hordeId)?.state;
    return horde
      ? [
          horde.target[0] + actor.agent.hordeOffset[0],
          horde.target[1] + actor.agent.hordeOffset[1],
          horde.target[2] + actor.agent.hordeOffset[2],
        ]
      : undefined;
  }

  hordeMode(actor: Actor): HordeState['mode'] | undefined {
    return actor.agent?.hordeId === undefined ? undefined : this.hordes.get(actor.agent.hordeId)?.state.mode;
  }

  wanderHome(actor: Actor): Vec3 | undefined {
    const horde = this.hordeOf(actor);
    return horde && !horde.siege && (horde.mode === 'stray' || horde.mode === 'roam') && !this.chasing(horde.id)
      ? this.hordeTarget(actor)
      : undefined;
  }

  private hears(def: ActorDef, from: Vec3, source: SoundSource): SoundHearing | undefined {
    const { blockSize, tuning } = this.options;
    const isSolid = this.options.isSoundBlocking ?? this.options.isSolid;
    return soundTier({ def, from, source, blockSize, isSolid, tuning });
  }

  /**
   * Whether hearing its own source again leaves the horde's progress standing: at the same place, or for an engine
   * that moved, measured by the horde's own advance, so a car driving about can't hold a blocked group for good.
   */
  private keepsApproach(
    horde: Omit<HordeState, 'rng'>,
    center: Vec3,
    { target, followed }: { target: Vec3; followed: HordeFollowed },
  ): boolean {
    if (samePlace(horde.target, target)) {
      return true;
    }
    if (!isEngineSource(followed.source)) {
      return false;
    }
    const approach = horde.approach!;
    const shift = horizontalDistance(center, target) - horizontalDistance(center, horde.target);
    approach.closestMetres = Math.max(0, approach.closestMetres + shift * this.options.blockSize);
    return true;
  }

  /**
   * A member's sighting becomes its horde's last attention the moment it is seen, replacing any source or release the
   * horde followed, so losing sight before the next horde update still leaves the group where it last saw its prey.
   * Prey seen up on a tower is gone for by its legs instead, and prey seen off the besieged one ends the siege.
   */
  attendSighting(actor: Actor, seen: Vec3, dayPhase: DayPhase): void {
    const horde = this.hordeOf(actor);
    if (!horde) {
      return;
    }
    horde.attention = copy(seen);
    horde.glass.interest = null;
    const def = actor.type;
    // Up is out of a grab's reach from the leg's foot.
    const grabBandMetres = def.attack?.grabBandMetres ?? Number.POSITIVE_INFINITY;
    const isUp = (leg: Vec3): boolean => (seen[1] - leg[1]) * this.options.blockSize > grabBandMetres;
    if (horde.siege && this.besideTower(horde.siege.leg, def, seen, isUp)) {
      return;
    }
    horde.siege = undefined;
    if (this.startSiege(horde, { def, night: dayPhase !== 'day' }, { place: seen, isUp })) {
      return;
    }
    horde.target = copy(seen);
    if (horde.riledUntilSimSeconds === undefined) {
      settle(horde, dayPhase !== 'day');
    }
  }

  /**
   * A blocked group can stall at any distance, but an unloaded group has no chance to move.
   * A member bashing its way through counts as progress, since the pause
   * between its blows is no sign the way is shut. Blows that do no harm count only for a capped time, so a horde at
   * something it cannot break gives up instead of bashing forever; a harmful blow or real ground gained renews it.
   */
  private arrivedAtSource({
    horde,
    approach,
    center,
    dt,
    agent,
    attacking,
  }: {
    horde: Omit<HordeState, 'rng'>;
    /** The approach to the horde's target: to the source it follows, or to the leg it besieges. */
    approach: HordeApproach;
    center: Vec3;
    dt: number;
    agent: NonNullable<ActorDef['agent']>;
    /** Being there does not end it: only giving up does, by stall or by blows that do no harm. */
    attacking: boolean;
  }): boolean {
    const metres = horizontalDistance(center, horde.target) * this.options.blockSize;
    const bash = this.bash(horde);
    if (bash === 'unloaded') {
      return false;
    }
    const progressed = metres < approach.closestMetres - agent.hordeArrivalProgressMetres;
    if (progressed) {
      approach.closestMetres = metres;
    }
    if (progressed || bash === 'harmful') {
      approach.resistedSimSeconds = 0;
    }
    const held =
      bash === 'harmful' ||
      (bash === 'resisted' && approach.resistedSimSeconds < agent.hordeResistedBashHoldSimSeconds);
    if (bash === 'resisted') {
      approach.resistedSimSeconds += dt;
    }
    approach.stalledSimSeconds = progressed || held ? 0 : approach.stalledSimSeconds + dt;
    return (
      !held &&
      ((!attacking && metres <= agent.hordeArrivalRadiusMetres && metres <= HORDE_ARRIVAL_METRES) ||
        approach.stalledSimSeconds >= agent.hordeArrivalStallSimSeconds)
    );
  }

  /** The pause between intermittent noise blows must not look like abandonment of the piece in the way. */
  private bash(horde: Omit<HordeState, 'rng'>): 'harmful' | 'resisted' | 'unloaded' | undefined {
    let loaded = false;
    let bash: 'resisted' | undefined;
    for (const [, actor] of this.members(horde.id)) {
      if (actor.tier === 'unloaded') {
        continue;
      }
      loaded = true;
      // A member that cannot act keeps the wait it had, which must not speak for the horde.
      if (actor.incapacitated || actor.body.buried) {
        continue;
      }
      if (actor.attackWait > 0 || actor.agent!.obstacleBashWait > 0) {
        if (!actor.agent!.bashResisted) {
          return 'harmful';
        }
        bash = 'resisted';
      }
    }
    return loaded ? bash : 'unloaded';
  }

  /**
   * The target of the surest sound that moves a horde: each of the player's noises once, or any listed world sound
   * the horde has not got used to.
   */
  private surestSound({
    horde,
    rng,
    def,
    from,
    nowSimSeconds,
    player,
    deafTo,
  }: {
    /** Places whose sounds are passed over. */
    deafTo?: ((place: Vec3) => boolean) | undefined;
    horde: Omit<HordeState, 'rng'>;
    rng: Rng;
    def: ActorDef;
    from: Vec3;
    nowSimSeconds: number;
    player: PlayerSense;
  }): { target: Vec3; followed: HordeFollowed; glass: GlassPulse | undefined } | undefined {
    const { blockSize } = this.options;
    const candidates: { source: SoundSource; key: string; hearing: SoundHearing | undefined; glass?: GlassPulse }[] =
      [];
    const noises = newNoises(player.noises, horde.lastNoiseId);
    horde.lastNoiseId = noises.at(-1)?.id ?? horde.lastNoiseId;
    const noise = surestNoise(noises, { from, nowSimSeconds }, (source) => {
      const hearing = deafTo?.(source.pos) ? undefined : this.hears(def, from, source);
      return hearing && movesHorde({ horde, tier: hearing.tier, source: PLAYER_NOISE_SOURCE }) ? hearing : undefined;
    });
    if (noise) {
      candidates.push({ ...noise, key: PLAYER_NOISE_SOURCE });
    }
    for (const source of player.soundSources ?? []) {
      if (!horde.habituated.some(({ source: used }) => used === source.key)) {
        candidates.push({ source, key: source.key, hearing: this.hears(def, from, source) });
      }
    }
    for (const candidate of heardGlass(
      horde.glass,
      player.glassPulses,
      { nowSimSeconds, listener: horde.id },
      (source) => this.hears(def, from, source),
    )) {
      candidates.push({ ...candidate, key: GLASS_SOURCE + candidate.source.id, glass: candidate.source });
    }
    let surest: { source: SoundSource; key: string; hearing: SoundHearing; glass: GlassPulse | undefined } | undefined;
    for (const { source, key, hearing, glass } of candidates) {
      if (
        hearing &&
        !deafTo?.(source.pos) &&
        movesHorde({ horde, tier: hearing.tier, source: key, ...runOf(key, source) }) &&
        (!surest || surerCandidate({ key, hearing }, surest))
      ) {
        surest = { source, key, hearing, glass };
      }
    }
    if (!surest) {
      return undefined;
    }
    const { tier } = surest.hearing;
    return {
      target: heardTarget({ def, from, source: surest.source, tier, blockSize, rng }),
      followed: { tier, source: surest.key, ...runOf(surest.key, surest.source) },
      glass: surest.glass,
    };
  }

  /**
   * The nearest light any member sees, not one seen from the group's centre, which may stand inside a wall; it is
   * exact, so it commits like a sound heard near. Sunlight and walls stop it through the members' own light sense.
   */
  private seenLight(
    horde: Omit<HordeState, 'rng'>,
    sources: NonNullable<PlayerSense['lightSources']>,
    dayPhase: DayPhase,
  ): { target: Vec3; followed: HordeFollowed } | undefined {
    const candidates = sources.filter(({ pos }) => {
      const source = lightKey(pos);
      return !horde.habituated.some((entry) => entry.source === source) && movesHorde({ horde, tier: 'near', source });
    });
    if (candidates.length === 0) {
      return undefined;
    }
    const { blockSize, isOpaque, isSunExposedAt, tuning } = this.options;
    let nearest: { target: Vec3; distance: number } | undefined;
    for (const [, member] of this.members(horde.id)) {
      const seen = visibleLightTarget(
        {
          def: member.type,
          from: member.body.pos,
          facing: member.facing,
          dayPhase,
          blockSize,
          isOpaque,
          isSunExposedAt,
          tuning,
        },
        candidates,
        () => false,
      );
      if (!seen) {
        continue;
      }
      const distance = horizontalDistance(member.body.pos, seen.pos);
      if (!nearest || distance < nearest.distance) {
        nearest = { target: copy(seen.pos), distance };
      }
    }
    return nearest && { target: nearest.target, followed: { tier: 'near', source: lightKey(nearest.target) } };
  }

  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: Keep ordered sound, light, sight, arrival, bashing, habituation, night-roam and day-stray transitions together as one horde state machine.
  updateHordes(dt: number, time: number, player: PlayerSense, dayPhase: DayPhase): void {
    const { blockSize } = this.options;
    // Carried light already exposes the player through sight; a group draws only to lights left in the world.
    const worldLights = (player.lightSources ?? []).filter(({ carried }) => !carried);
    const sources = [
      ...(player.soundSources ?? []),
      ...worldLights.map(({ pos, start = 0 }) => ({ key: lightKey(pos), start })),
    ];
    const { tuning } = this.options;
    for (const { state: horde, rng } of this.hordes.values()) {
      const center = this.hordeCenter(horde.id);
      const member = this.members(horde.id).next().value?.[1];
      if (!(center && member?.type.agent)) {
        continue;
      }
      const def = member.type;
      const agent = def.agent!;
      // A source is familiar only for the run the horde got used to: once it stops, even between two looks, it is new.
      horde.habituated = stillFamiliar(horde.habituated, sources, tuning, blockSize);
      const night = dayPhase !== 'day';
      this.wearRefusal(horde, dt);
      const chasing = this.chasing(horde.id);
      let heard: ReturnType<AgentHorde['surestSound']>;
      if (horde.siege) {
        // Blows on the legs and whatever else sounds at their foot must not call the horde off its own work.
        const { leg } = horde.siege;
        heard = chasing
          ? undefined
          : this.surestSound({
              horde,
              rng,
              def,
              from: center,
              nowSimSeconds: time,
              player,
              deafTo: (place) => this.besideTower(leg, def, place),
            });
        if (heard?.followed.tier !== 'near') {
          this.siegeOn(horde, { def, from: center, night, dt });
          continue;
        }
        horde.siege = undefined;
      } else if (!chasing && this.hearSiege(horde, { def, from: center, night, nowSimSeconds: time }, player)) {
        continue;
      }
      if (horde.riledUntilSimSeconds !== undefined) {
        if (time < horde.riledUntilSimSeconds) {
          if (reached(center, player.pos, blockSize, agent.hordeRiledNearMetres)) {
            horde.target = copy(player.pos);
            horde.attention = copy(player.pos);
          }
          continue;
        }
        settle(horde, night);
      }
      // A chase holds the sighting `attendSighting` recorded; no source or wander may move it until sight is lost.
      if (chasing) {
        continue;
      }
      const sound = heard ?? this.surestSound({ horde, rng, def, from: center, nowSimSeconds: time, player });
      // A released wave is sent to where the player is; a lamp beside them must not turn that hunt into a search.
      const light =
        horde.mode === 'release' || sound?.followed.tier === 'near'
          ? undefined
          : this.seenLight(horde, worldLights, dayPhase);
      const noticed = light ?? sound;
      if (noticed) {
        acceptGlass(horde.glass, light ? undefined : sound?.glass);
        // Re-observing the same source must not reset progress, or a steady source could never stall.
        const sameSource =
          horde.followed?.source === noticed.followed.source && horde.followed.start === noticed.followed.start;
        if (!(sameSource && horde.approach && this.keepsApproach(horde, center, noticed))) {
          horde.approach = freshApproach(center, noticed.target, blockSize);
        }
        horde.target = noticed.target;
        horde.mode = light ? 'light' : 'noise';
        horde.followed = noticed.followed;
        horde.attention = copy(noticed.target);
      }
      const arrived = reached(center, horde.target, blockSize);
      const attacking = this.attacked(horde, player.soundSources) !== undefined;
      if (
        (horde.mode === 'noise' || horde.mode === 'light') &&
        this.arrivedAtSource({ horde, approach: horde.approach!, center, dt, agent, attacking })
      ) {
        const { tier, source, start } = horde.followed!;
        // Only a located source was found to hold nothing; a bearing waypoint must hear the source again. An engine
        // the horde can't get to, though, would hold it for as long as it runs.
        const gaveUp = horde.approach!.stalledSimSeconds >= agent.hordeArrivalStallSimSeconds;
        if ((tier === 'near' || (gaveUp && isEngineSource(source))) && !isDiscrete(source)) {
          // An engine heard near was last where the horde was going; a bearing says nothing of where it is.
          const at = tier === 'near' ? horde.target : undefined;
          // What was found to hold nothing is the run followed, not one started since.
          const followedRun = start === undefined ? sources : sources.filter((other) => other.start === start);
          horde.habituated = familiarise(horde.habituated, followedRun, source, at);
        }
        settle(horde, night);
      } else if (horde.mode === 'release' && arrived) {
        if (reached(center, player.pos, blockSize, agent.hordeRiledNearMetres)) {
          horde.riledUntilSimSeconds = time + agent.hordeRiledSimSeconds;
          horde.target = copy(player.pos);
          horde.attention = copy(player.pos);
          continue;
        }
        settle(horde, night);
      }
      if (horde.mode === 'noise' || horde.mode === 'light' || horde.mode === 'release') {
        continue;
      }
      horde.roamTimer -= dt;
      if (night) {
        if (horde.mode !== 'roam' || horde.roamTimer <= 0 || arrived) {
          wanderAround({ horde, rng, around: center, minMetres: 12, maxMetres: 20, blockSize });
          horde.mode = 'roam';
        }
      } else if (horde.mode !== 'stray' || horde.roamTimer <= 0 || arrived) {
        const maxMetres = def.agent!.hordeStrayRadiusMetres;
        wanderAround({ horde, rng, around: horde.attention, minMetres: 0, maxMetres, blockSize });
        horde.mode = 'stray';
      }
    }
  }
}
