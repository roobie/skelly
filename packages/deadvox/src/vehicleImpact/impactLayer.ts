import {
  anchorReaction,
  compressionAxis,
  type EpisodeStep,
  type EpisodesState,
  IMPACT_BOUNDS,
  ImpactEpisodes,
  legalAdvance,
  MovementClock,
  NO_REACTIONS,
  type PairObservation,
  ParticipantPressure,
  type PendingCompression,
  type PressureTuning,
  reactionsOf,
  SOLVER_PENETRATION_BLOCKS,
  STOPPED_SPEED,
} from '@skelly/engine/vehicles';
import { type Body, type PhysicsParams, type SolidAt, stepBody } from '@skelly/engine/world';
import type { ImpactApi, ImpactBody, ImpactWorld } from './groups.ts';
import { type Build, ImpactBuilds } from './impactBuilds.ts';
import { gapBetween, type Motion, type Reading, readProxy } from './impactObserver.ts';
import {
  type BodyProxy,
  centreMetres,
  createProxy,
  holdProxy,
  placeProxy,
  release,
  removeProxy,
} from './impactProxies.ts';

type Vec3 = readonly [number, number, number];

/** What the layer needs of the world around it: the engine's rules for where a body may stand, and the content's tuning. */
export interface ImpactOptions {
  readonly api: ImpactApi;
  readonly world: ImpactWorld;
  readonly isSolid: SolidAt;
  readonly params: PhysicsParams;
  /** Metres to a block. */
  readonly blockSize: number;
  readonly stepSimSeconds: number;
  readonly tuning: PressureTuning;
  /** How far apart a pair must be, in metres, before its episode ends. */
  readonly releaseMetres: number;
  /** Told when a restraint is released by the pressure rules; the restraint's owner lets go. */
  readonly onRelease?: (participantId: string, step: number) => void;
  /** Bench only: the order the solver's manifolds are enumerated in, to show the records do not depend on it. */
  readonly observationOrder?: <T>(items: T[]) => T[];
}

export type RecordKind = 'strike' | 'shove' | 'press' | 'stop' | 'crush';

/** What the engine records of one pair on one classified step; the identities are gameplay's, never the solver's. */
export interface ImpactRecord {
  readonly step: number;
  readonly kind: RecordKind;
  readonly buildId: number;
  readonly participantId: string;
  readonly episode: number;
  readonly fittingId: string;
  readonly partId: string;
  /** The window's summed contact impulse on a strike; this step's otherwise. */
  readonly contactImpulse: number;
  /** A strike's contact impulse over the participant's mass; 0 for other kinds. */
  readonly exchangeSpeed: number;
  readonly closingSpeed: number;
  readonly buildSpeedChange: number;
  /** The compression this step read, in newtons. */
  readonly newtons: number;
}

interface Participant {
  readonly id: string;
  body: Body;
  readonly massKg: number;
  readonly clock: MovementClock;
  readonly pressure: ParticipantPressure;
  proxy: BodyProxy | undefined;
  /** The solver's velocity, kept while a strike window is open on the pair, in metres a second. */
  carried: Vec3 | undefined;
  /** Where the engine alone would have the body this step. */
  intent: Body;
  launch: { readonly velocity: Vec3; readonly before: Motion };
  retired: boolean;
}

interface Captured {
  readonly translation: Vec3;
  readonly rotation: readonly [number, number, number, number];
  readonly linear: Vec3;
  readonly angular: Vec3;
}

/** What a step did, for the bench's counts and for a gate on the bounds. */
export interface StepCounts {
  solves: number;
  proxies: number;
  obstructions: number;
  contactPairs: number;
  episodes: number;
  fallbacks: number;
}

/** A participant's saved state: gameplay identity and the pending records, never a solver handle. */
export interface ParticipantState {
  readonly id: string;
  readonly movedUntil: number;
  readonly pending: PendingCompression | null;
  readonly carried: Vec3 | null;
  readonly held: boolean;
}

export interface ImpactState {
  readonly episodes: EpisodesState;
  readonly participants: readonly ParticipantState[];
}

const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const vec = ({ x, y, z }: { x: number; y: number; z: number }): Vec3 => [x, y, z];
const length = ([x, y, z]: Vec3): number => Math.sqrt(x * x + y * y + z * z);
const byId = (a: Participant, b: Participant): number => Number(a.id > b.id) - Number(a.id < b.id);
const identity = <T>(items: T[]): T[] => items;

/**
 * The vehicle world's contact between builds and the people near them. Each participant near a build gets a dynamic
 * proxy with its content mass, placed where the engine put it and given the motion the engine intended; the host's
 * solve moves proxy and build together; the layer reads the result and hands the participant back to the engine at a
 * place the engine accepts. The engine keeps locomotion, step-ups and where a body may stand; the solve gives each side
 * of a contact its impulse.
 */
export class ImpactLayer {
  readonly builds: ImpactBuilds;
  readonly records: ImpactRecord[] = [];
  readonly counts: StepCounts = { solves: 0, proxies: 0, obstructions: 0, contactPairs: 0, episodes: 0, fallbacks: 0 };
  private readonly options: ImpactOptions;
  private readonly episodes: ImpactEpisodes;
  private readonly participants = new Map<string, Participant>();
  private captured = new Map<number, Captured>();
  private motion = new Map<number, Motion>();
  private readonly held = new Set<number>();
  private step = 0;

  constructor(options: ImpactOptions) {
    this.options = options;
    this.builds = new ImpactBuilds(options.api, options.world);
    this.episodes = new ImpactEpisodes(options.releaseMetres);
  }

  addParticipant(id: string, body: Body, massKg: number, movedUntil: number): void {
    this.participants.set(id, {
      id,
      body,
      massKg,
      clock: new MovementClock(movedUntil),
      pressure: new ParticipantPressure(this.options.tuning, this.options.stepSimSeconds),
      proxy: undefined,
      carried: undefined,
      intent: body,
      launch: { velocity: [0, 0, 0], before: { velocity: [0, 0, 0] } },
      retired: false,
    });
  }

  bodyOf(id: string): Body | undefined {
    return this.participants.get(id)?.body;
  }

  clockOf(id: string): MovementClock | undefined {
    return this.participants.get(id)?.clock;
  }

  /** A trap holds the participant: the proxy is fixed in the solve until it is released. */
  hold(id: string): void {
    const proxy = this.participants.get(id)?.proxy;
    if (proxy) {
      holdProxy(this.options.api, this.options.world, proxy);
    }
  }

  isHeld(id: string): boolean {
    return this.participants.get(id)?.proxy?.hold !== undefined;
  }

  /** Whether the participant is still in play; a crushed one is retired once and never again. */
  alive(id: string): boolean {
    const participant = this.participants.get(id);
    return participant !== undefined && !participant.retired;
  }

  /** Removes the participant from the vehicle world, committing what its open windows measured. */
  retire(id: string): void {
    const participant = this.participants.get(id);
    if (!participant || participant.retired) {
      return;
    }
    participant.retired = true;
    this.episodes.release(this.step, id, (who) => this.massOf(who));
    this.dropProxy(participant);
  }

  /** The participant leaves the vehicle world for the engine's own tick, which moves it from where the clock left it. */
  handBack(id: string, toStep: number): void {
    const participant = this.participants.get(id);
    if (!participant) {
      return;
    }
    this.dropProxy(participant);
    participant.clock.advanceTo(toStep, (from, to) => this.engineMove(participant.body, to - from));
  }

  /** Moves a body `steps` fixed steps by the engine alone. */
  engineMove = (body: Body, steps: number): void => {
    for (let index = 0; index < steps; index += 1) {
      stepBody(body, this.options.stepSimSeconds, this.options.isSolid, this.options.params);
    }
  };

  /** Runs before the host's solve on `step`. */
  beforeSolve(step: number): void {
    this.step = step;
    this.captureBuilds();
    this.held.clear();
    this.counts.fallbacks = 0;
    const admitted = this.admit();
    for (const participant of this.ordered()) {
      participant.intent = this.intended(participant.body);
      const { proxy } = participant;
      if (proxy && admitted.has(participant.id)) {
        this.launch(participant, proxy);
      }
    }
    this.counts.proxies = this.ordered().filter(({ proxy }) => proxy).length;
  }

  /** Runs after the host's solve on `step`: reads it, hands each participant back and records what happened. */
  afterSolve(step: number): void {
    this.counts.solves = 1;
    this.counts.obstructions = 0;
    const obstructions: ImpactBody[] = [];
    let readings = this.readAll();
    let places = this.accepted(readings);
    for (let attempt = 1; places.illegal.length > 0; attempt += 1) {
      if (attempt >= IMPACT_BOUNDS.chainSolves || !this.obstruct(places.illegal, obstructions)) {
        this.fallback(places, readings);
        break;
      }
      this.restore();
      this.options.world.step();
      this.counts.solves += 1;
      readings = this.readAll();
      places = this.accepted(readings);
    }
    for (const body of obstructions) {
      this.options.world.removeRigidBody(body);
    }
    this.finish(step, readings, places.accepted);
  }

  state(): ImpactState {
    return {
      episodes: this.episodes.state(),
      participants: this.ordered().map(({ id, clock, pressure, carried, proxy }) => ({
        id,
        movedUntil: clock.movedUntil,
        pending: pressure.pending ?? null,
        carried: carried ?? null,
        held: proxy?.hold !== undefined,
      })),
    };
  }

  private massOf(id: string): number {
    return this.participants.get(id)?.massKg ?? 1;
  }

  private ordered(): Participant[] {
    return [...this.participants.values()].filter(({ retired }) => !retired).sort(byId);
  }

  private intended(body: Body): Body {
    const copy: Body = { ...body, pos: [...body.pos], vel: [...body.vel] };
    stepBody(copy, this.options.stepSimSeconds, this.options.isSolid, this.options.params);
    return copy;
  }

  private captureBuilds(): void {
    this.captured = new Map();
    this.motion = new Map();
    for (const build of this.builds.all()) {
      const { body } = build;
      const rotation = body.rotation();
      this.captured.set(build.id, {
        translation: vec(body.translation()),
        rotation: [rotation.x, rotation.y, rotation.z, rotation.w],
        linear: vec(body.linvel()),
        angular: vec(body.angvel()),
      });
      this.motion.set(build.id, { velocity: vec(body.linvel()) });
    }
  }

  /** The participants near enough a build to meet it this step, in order, within the bound; the rest are held back. */
  private admit(): Set<string> {
    const near = this.ordered().filter((participant) => this.nearBuild(participant) !== undefined);
    const admitted = new Set<string>();
    for (const [index, participant] of near.entries()) {
      if (index < IMPACT_BOUNDS.participants) {
        admitted.add(participant.id);
        participant.proxy ??= createProxy(this.options, participant.body, participant.massKg);
      } else {
        this.holdBuildsNear(participant);
      }
    }
    for (const participant of this.ordered()) {
      if (!admitted.has(participant.id)) {
        this.dropProxy(participant);
      }
    }
    return admitted;
  }

  private nearBuild(participant: Participant): Build | undefined {
    return this.builds.all().find((build) => this.isNear(participant, build));
  }

  private isNear(participant: Participant, build: Build): boolean {
    const centre = centreMetres(participant.body, this.options.blockSize);
    const extent = length([
      participant.body.halfWidth * this.options.blockSize,
      (participant.body.height / 2) * this.options.blockSize,
      (participant.body.halfDepth ?? participant.body.halfWidth) * this.options.blockSize,
    ]);
    const speed = length(vec(build.body.linvel()));
    const reach =
      this.builds.radiusOf(build) + extent + 2 * speed * this.options.stepSimSeconds + 2 * this.options.releaseMetres;
    return length(sub(centre, vec(build.body.translation()))) <= reach;
  }

  /** Whether a participant is near the build, so its running gear has to be in the solve for this step. */
  hasNeighbour(buildId: number): boolean {
    const build = this.builds.get(buildId);
    return build !== undefined && this.ordered().some((participant) => this.isNear(participant, build));
  }

  /** Participants beyond the bound meet their builds as frozen geometry: those builds do not move this step. */
  private holdBuildsNear(participant: Participant): void {
    const build = this.nearBuild(participant);
    if (build && !this.held.has(build.id)) {
      this.held.add(build.id);
      build.body.setBodyType(this.options.api.RigidBodyType.Fixed, true);
    }
    this.counts.fallbacks += 1;
  }

  private launch(participant: Participant, proxy: BodyProxy): void {
    const { blockSize, stepSimSeconds } = this.options;
    const away = sub(centreMetres(participant.intent, blockSize), centreMetres(participant.body, blockSize));
    const velocity: Vec3 = participant.carried ?? [
      away[0] / stepSimSeconds,
      away[1] / stepSimSeconds,
      away[2] / stepSimSeconds,
    ];
    placeProxy(proxy, participant.body, blockSize, velocity);
    participant.launch = { velocity, before: { velocity } };
  }

  private dropProxy(participant: Participant): void {
    if (participant.proxy) {
      removeProxy(this.options.world, participant.proxy);
      participant.proxy = undefined;
      participant.carried = undefined;
    }
  }

  private readAll(): Map<string, Reading> {
    const readings = new Map<string, Reading>();
    const order = this.options.observationOrder ?? identity;
    for (const participant of this.ordered()) {
      if (participant.proxy) {
        readings.set(
          participant.id,
          readProxy({
            world: this.options.world,
            builds: this.builds,
            participantId: participant.id,
            proxy: participant.proxy.collider,
            before: { builds: this.motion, proxy: participant.launch.before },
            order,
          }),
        );
      }
    }
    return readings;
  }

  /**
   * Where each proxied participant stands after the solve, as the engine accepts it: the engine's own motion first,
   * then what the contacts added, held to the engine's rules. A participant whose contacts moved it nowhere the engine
   * allows is `illegal`.
   */
  private accepted(readings: ReadonlyMap<string, Reading>): { accepted: Map<string, Body>; illegal: Participant[] } {
    const { blockSize, isSolid, params } = this.options;
    const accepted = new Map<string, Body>();
    const illegal: Participant[] = [];
    for (const participant of this.ordered()) {
      const reading = readings.get(participant.id);
      const { proxy } = participant;
      if (!(proxy && reading) || (reading.pairs.length === 0 && reading.pushes.length === 0)) {
        accepted.set(participant.id, participant.intent);
        continue;
      }
      const pushed = sub(vec(proxy.body.translation()), centreMetres(participant.intent, blockSize));
      const advance = legalAdvance(
        participant.intent,
        [pushed[0] / blockSize, pushed[1] / blockSize, pushed[2] / blockSize],
        { isSolid, params, blockSize, frozen: [] },
      );
      accepted.set(participant.id, { ...participant.intent, pos: advance.place });
      if (advance.miss > SOLVER_PENETRATION_BLOCKS) {
        illegal.push(participant);
      }
    }
    return { accepted, illegal };
  }

  /** Puts the engine's solid cells around the illegal participants into the solve as fixed bodies. */
  private obstruct(illegal: readonly Participant[], bodies: ImpactBody[]): boolean {
    const { api, world, blockSize } = this.options;
    for (const participant of illegal) {
      for (const centre of this.solidCellsAround(participant)) {
        if (this.fixedAt(centre)) {
          continue;
        }
        if (bodies.length >= IMPACT_BOUNDS.obstructionCells) {
          return false;
        }
        const cell = world.createRigidBody(api.RigidBodyDesc.fixed().setTranslation(centre.x, centre.y, centre.z));
        world.createCollider(api.ColliderDesc.cuboid(blockSize / 2, blockSize / 2, blockSize / 2), cell);
        bodies.push(cell);
      }
    }
    this.counts.obstructions = bodies.length;
    return true;
  }

  /** The centres, in metres, of the engine's solid cells within reach of where the solve put a participant. */
  private solidCellsAround(participant: Participant): { x: number; y: number; z: number }[] {
    const { isSolid, blockSize } = this.options;
    const [x, y, z] = vec(participant.proxy!.body.translation());
    const reach = Math.ceil(length(sub([x, y, z], centreMetres(participant.body, blockSize))) / blockSize) + 2;
    const [cx, cy, cz] = [Math.floor(x / blockSize), Math.floor(y / blockSize), Math.floor(z / blockSize)];
    const cells: { x: number; y: number; z: number }[] = [];
    for (let i = cx - reach; i <= cx + reach; i += 1) {
      for (let j = cy - reach; j <= cy + reach; j += 1) {
        for (let k = cz - reach; k <= cz + reach; k += 1) {
          if (isSolid(i, j, k)) {
            cells.push({ x: (i + 0.5) * blockSize, y: (j + 0.5) * blockSize, z: (k + 0.5) * blockSize });
          }
        }
      }
    }
    return cells;
  }

  /** Whether the solver already holds something fixed at `point`: terrain it has needs no obstruction. */
  private fixedAt(point: { x: number; y: number; z: number }): boolean {
    let held = false;
    this.options.world.intersectionsWithPoint(point, (collider) => {
      held = collider.parent()?.isFixed() ?? true;
      return !held;
    });
    return held;
  }

  /** Puts builds and proxies back as they were before the solve. */
  private restore(): void {
    for (const build of this.builds.all()) {
      const was = this.captured.get(build.id);
      if (was) {
        this.setState(build.body, was);
      }
    }
    for (const participant of this.ordered()) {
      if (participant.proxy) {
        this.launch(participant, participant.proxy);
      }
    }
  }

  private setState(body: ImpactBody, was: Captured): void {
    const [x, y, z] = was.translation;
    const [rx, ry, rz, rw] = was.rotation;
    body.setTranslation({ x, y, z }, true);
    body.setRotation({ x: rx, y: ry, z: rz, w: rw }, true);
    body.setLinvel({ x: was.linear[0], y: was.linear[1], z: was.linear[2] }, true);
    body.setAngvel({ x: was.angular[0], y: was.angular[1], z: was.angular[2] }, true);
  }

  /**
   * The joint fallback: the builds touching the illegal participants stay where they were and lose their velocity
   * toward them, and the participants return to the engine, which moves them with those builds as frozen geometry.
   */
  private fallback(
    { illegal, accepted }: { illegal: readonly Participant[]; accepted: Map<string, Body> },
    readings: ReadonlyMap<string, Reading>,
  ): void {
    const { blockSize, isSolid, params } = this.options;
    const frozen = new Map<number, Vec3[]>();
    for (const participant of illegal) {
      for (const pair of readings.get(participant.id)?.pairs ?? []) {
        frozen.set(pair.buildId, [...(frozen.get(pair.buildId) ?? []), pair.normal as Vec3]);
      }
    }
    for (const [id, normals] of frozen) {
      this.setState(this.builds.get(id)!.body, this.captured.get(id)!);
      for (const normal of normals) {
        this.removeTowards(id, normal);
      }
    }
    const pieces = [...frozen.keys()].flatMap((id) => this.builds.piecesOf(this.builds.get(id)!));
    for (const participant of illegal) {
      const asked = sub(centreMetres(participant.intent, blockSize), centreMetres(participant.body, blockSize));
      const advance = legalAdvance(
        participant.body,
        [asked[0] / blockSize, asked[1] / blockSize, asked[2] / blockSize],
        { isSolid, params, blockSize, frozen: pieces },
      );
      accepted.set(participant.id, { ...participant.intent, pos: advance.place });
      readings.get(participant.id)?.pairs.splice(0);
      readings.get(participant.id)?.pushes.splice(0);
    }
    this.counts.fallbacks += illegal.length;
  }

  private removeTowards(buildId: number, normal: Vec3): void {
    const { body } = this.builds.get(buildId)!;
    const velocity = vec(body.linvel());
    const along = Math.max(0, velocity[0] * normal[0] + velocity[1] * normal[1] + velocity[2] * normal[2]);
    body.setLinvel(
      { x: velocity[0] - along * normal[0], y: velocity[1] - along * normal[1], z: velocity[2] - along * normal[2] },
      true,
    );
  }

  /** Hands every proxied participant back, then turns the step's pairs into episodes, pressure and records. */
  private finish(step: number, readings: ReadonlyMap<string, Reading>, accepted: ReadonlyMap<string, Body>): void {
    for (const build of this.held) {
      const { body } = this.builds.get(build)!;
      body.setBodyType(this.options.api.RigidBodyType.Dynamic, true);
      const was = this.captured.get(build)!;
      body.setLinvel({ x: was.linear[0], y: was.linear[1], z: was.linear[2] }, true);
    }
    for (const participant of this.ordered()) {
      participant.body = accepted.get(participant.id) ?? participant.intent;
      participant.clock.movedUntil = step + 1;
    }
    const observed = this.observations(readings);
    this.counts.contactPairs = observed.length;
    const steps = this.episodes.observe(step, observed, (id) => this.massOf(id));
    this.counts.episodes = this.episodes.count;
    this.pressure(step, readings, steps);
    for (const participant of this.ordered()) {
      participant.carried =
        this.episodes.openWindows(participant.id) > 0 && participant.proxy
          ? vec(participant.proxy.body.linvel())
          : undefined;
    }
  }

  /** Touching pairs from the readings, and the gap of every open episode whose pair did not touch. */
  private observations(readings: ReadonlyMap<string, Reading>): PairObservation[] {
    const observed: PairObservation[] = [];
    const touching = new Set<string>();
    for (const [id, { pairs }] of readings) {
      for (const pair of pairs) {
        observed.push(pair);
        touching.add(`${pair.buildId}/${id}`);
      }
    }
    for (const { episodes } of [this.episodes.state()]) {
      for (const { buildId, participantId } of episodes) {
        const proxy = this.participants.get(participantId)?.proxy;
        if (!touching.has(`${buildId}/${participantId}`) && proxy) {
          const gapMetres = gapBetween(this.builds, buildId, proxy.collider, this.options.releaseMetres * 2);
          observed.push(idlePair(buildId, participantId, gapMetres));
        }
      }
    }
    return observed.slice(0, IMPACT_BOUNDS.contactPairs);
  }

  private pressure(step: number, readings: ReadonlyMap<string, Reading>, steps: readonly EpisodeStep[]): void {
    for (const participant of this.ordered()) {
      const reading = readings.get(participant.id);
      const mine = steps.filter(({ observation }) => observation.participantId === participant.id);
      const commits = mine.flatMap(({ commit }) => (commit ? [commit] : []));
      const pushes = reading?.pushes ?? [];
      const axis = compressionAxis(pushes);
      const held = participant.proxy?.hold !== undefined;
      const anchor = held && axis ? anchorReaction(this.momentumGained(participant), pushes, axis) : 0;
      const outcome = participant.pressure.step({
        step,
        reactions: axis ? reactionsOf(pushes, axis, anchor) : NO_REACTIONS,
        anchored: held,
        openWindows: this.episodes.openWindows(participant.id),
        commits,
      });
      if (outcome.release && participant.proxy) {
        release(this.options.world, participant.proxy);
        this.options.onRelease?.(participant.id, step);
      }
      this.record(step, mine, outcome.newtons, outcome.applied?.crushed ?? false);
      if (outcome.applied?.crushed) {
        this.retire(participant.id);
      }
    }
  }

  private momentumGained(participant: Participant): Vec3 {
    const now = vec(participant.proxy!.body.linvel());
    const before = participant.launch.velocity;
    return [
      participant.massKg * (now[0] - before[0]),
      participant.massKg * (now[1] - before[1]),
      participant.massKg * (now[2] - before[2]),
    ];
  }

  private record(step: number, steps: readonly EpisodeStep[], newtons: number, crushed: boolean): void {
    for (const { observation, episode, commit } of steps) {
      if (!observation.touching) {
        continue;
      }
      const kind = kindOf(crushed, commit !== undefined, newtons, observation.buildSpeedAlong);
      this.records.push({
        step,
        kind,
        buildId: observation.buildId,
        participantId: observation.participantId,
        episode,
        fittingId: observation.fittingId,
        partId: observation.partId,
        contactImpulse: commit?.contactImpulse ?? observation.contactImpulse,
        exchangeSpeed: commit?.exchangeSpeed ?? 0,
        closingSpeed: observation.closingSpeed,
        buildSpeedChange: observation.buildSpeedChange,
        newtons,
      });
    }
  }
}

/** What a touching pair did this step: a crush outranks a strike, which outranks a sustained press, stop or shove. */
const kindOf = (crushed: boolean, struck: boolean, newtons: number, buildSpeedAlong: number): RecordKind => {
  if (crushed) {
    return 'crush';
  }
  if (struck) {
    return 'strike';
  }
  if (newtons > 0) {
    return 'press';
  }
  return buildSpeedAlong < STOPPED_SPEED ? 'stop' : 'shove';
};

const idlePair = (buildId: number, participantId: string, gapMetres: number): PairObservation => ({
  buildId,
  participantId,
  touching: false,
  gapMetres,
  contactImpulse: 0,
  normal: [0, 0, 0],
  point: [0, 0, 0],
  fittingId: '',
  partId: '',
  closingSpeed: 0,
  approachSpeed: 0,
  buildSpeedChange: 0,
  buildSpeedAlong: 0,
});
