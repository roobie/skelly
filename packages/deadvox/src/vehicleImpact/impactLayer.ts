import {
  anchorReaction,
  BUILD_BOUND,
  type Compression,
  compressionOf,
  contactVelocity,
  decayedContact,
  type EpisodeStep,
  type EpisodesState,
  fastestPoint,
  type GroupMember,
  IMPACT_BOUNDS,
  ImpactEpisodes,
  legalAdvance,
  MIN_GROUND_DECELERATION,
  MovementClock,
  overCeiling,
  PARTICIPANT_SOURCE,
  type PairObservation,
  ParticipantPressure,
  type PressureState,
  type PressureTuning,
  type ReachBody,
  type Reaction,
  reachComponents,
  reactionsOf,
  refusedMembers,
  SOFT_CCD_PREDICTION_METRES,
  SOLVER_PENETRATION_BLOCKS,
  STOPPED_SPEED,
  sinksInto,
  TRAVEL_CEILING,
} from '@skelly/engine/vehicles';
import { type Body, type PhysicsParams, type SolidAt, stepBody } from '@skelly/engine/world';
import type { ImpactApi, ImpactBody, ImpactCollider, ImpactWorld } from './groups.ts';
import { type BuildBinding, ImpactBuilds } from './impactBuilds.ts';
import { gapBetween, type Motion, type Reading, readProxy } from './impactObserver.ts';
import {
  type BodyProxy,
  bindingOf,
  centreMetres,
  createProxy,
  holdProxy,
  type ProxyBinding,
  placeProxy,
  proxyFrom,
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
  /** How fast a shoved body slows on the ground, in metres a second squared; content validation refuses less than the floor. */
  readonly groundDeceleration: number;
  /** Told when a restraint is released by the pressure rules; the restraint's owner lets go. */
  readonly onRelease?: (participantId: string, step: number) => void;
  /** Bench only: the order the solver's manifolds are enumerated in, to show the records do not depend on it. */
  readonly observationOrder?: <T>(items: T[]) => T[];
}

type RecordKind = 'strike' | 'shove' | 'press' | 'stop' | 'crush';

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
  pressure: ParticipantPressure;
  proxy: BodyProxy | undefined;
  /** The contact velocity: what the solve left the body beyond its own walking, decaying to rest, in metres a second. */
  carried: Vec3 | undefined;
  /** Where the engine alone would have the body this step, carried velocity included. */
  intent: Body;
  /** The body's own horizontal velocity for this step, in metres a second. */
  locomotion: Vec3;
  launch: { readonly velocity: Vec3; readonly before: Motion };
  /** A restored hold, applied when the participant next gets its proxy. */
  restoredHold: boolean;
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

/** A participant's saved state: gameplay identity, the pending decisions and the contact velocity, never a solver handle. */
interface ParticipantState {
  readonly id: string;
  readonly movedUntil: number;
  readonly pressure: PressureState;
  readonly carried: Vec3 | null;
  readonly held: boolean;
}

export interface ImpactState {
  readonly episodes: EpisodesState;
  /** The builds the last step's fallback froze, which block the engine's motion until the next step begins. */
  readonly frozenBuilds: readonly number[];
  readonly participants: readonly ParticipantState[];
}

/** Where the layer's bodies stand in a vehicle world, by solver handle: only meaningful beside a save of that world. */
export interface ImpactBindings {
  readonly builds: readonly BuildBinding[];
  readonly proxies: readonly (ProxyBinding & { readonly id: string })[];
}

/** The step's reach decision: who is in the solve, decided from the state the step began with. */
interface Decision {
  readonly step: number;
  readonly participants: ReadonlySet<string>;
  readonly builds: ReadonlySet<number>;
  /** Builds a participant beyond the bound stands against: they hold still for the step. */
  readonly held: ReadonlySet<number>;
}

/** What one participant's contacts read this step: its reactions and the compression with and without its anchor. */
interface Analysis {
  readonly reactions: readonly Reaction[];
  readonly compression: Compression;
  readonly pushedByBuild: boolean;
}

const NOTHING: Compression = { withAnchor: 0, withoutAnchor: 0 };

const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const vec = ({ x, y, z }: { x: number; y: number; z: number }): Vec3 => [x, y, z];
const length = ([x, y, z]: Vec3): number => Math.sqrt(x * x + y * y + z * z);
const byId = (a: Participant, b: Participant): number => Number(a.id > b.id) - Number(a.id < b.id);
const identity = <T>(items: T[]): T[] => items;
const buildKey = (id: number): string => `build:${id}`;
const participantKey = (id: string): string => `participant:${id}`;

/**
 * The vehicle world's contact between builds and the people near them. One reach decision per step says which bodies
 * are in the solve: each participant in it gets a dynamic proxy with its content mass, placed where the engine put it and
 * given the motion the engine intended, soft-CCD prediction on proxy and build; the host's solve moves them together; the
 * layer reads the result and hands each participant back at a place the engine accepts, with the contact velocity the
 * solve left it. The engine keeps locomotion, step-ups and where a body may stand; the solve gives each side of a
 * contact its impulse.
 */
export class ImpactLayer {
  readonly builds: ImpactBuilds;
  readonly records: ImpactRecord[] = [];
  readonly counts: StepCounts = { solves: 0, proxies: 0, obstructions: 0, contactPairs: 0, episodes: 0, fallbacks: 0 };
  private readonly options: ImpactOptions;
  private episodes: ImpactEpisodes;
  private readonly participants = new Map<string, Participant>();
  private captured = new Map<number, Captured>();
  private motion = new Map<number, Motion>();
  private readonly softBuilds = new Set<number>();
  private readonly obstructed = new Set<number>();
  /** The builds the last step's fallback held, which block the engine's own motion of a body until the next step. */
  private readonly frozenBuilds = new Set<number>();
  private decision: Decision | undefined;
  private step = 0;

  constructor(options: ImpactOptions) {
    if (options.groundDeceleration < MIN_GROUND_DECELERATION) {
      throw new Error('a shoved body decelerates at no less than the supported ground deceleration');
    }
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
      locomotion: [0, 0, 0],
      launch: { velocity: [0, 0, 0], before: { velocity: [0, 0, 0] } },
      restoredHold: false,
      retired: false,
    });
  }

  bodyOf(id: string): Body | undefined {
    return this.participants.get(id)?.body;
  }

  clockOf(id: string): MovementClock | undefined {
    return this.participants.get(id)?.clock;
  }

  /** The participant's contact velocity, in metres a second, while it slides; none once it is at rest. */
  carryOf(id: string): Vec3 | undefined {
    return this.participants.get(id)?.carried;
  }

  /** Whether the participant is in the vehicle world's solve now. */
  inSolve(id: string): boolean {
    return this.participants.get(id)?.proxy !== undefined;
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

  /**
   * Moves a body `steps` fixed steps by the engine alone. A build the joint fallback froze blocks it by its exact
   * geometry, whether or not the engine has admitted the build as standing yet.
   */
  engineMove = (body: Body, steps: number): void => {
    const { blockSize, stepSimSeconds, isSolid, params } = this.options;
    const frozen = [...this.frozenBuilds].flatMap((id) => this.builds.piecesOf(this.builds.get(id)!));
    for (let index = 0; index < steps; index += 1) {
      if (frozen.length === 0) {
        stepBody(body, stepSimSeconds, isSolid, params);
        continue;
      }
      const walked = this.stepped(body, body.vel);
      const asked = sub(walked.pos, body.pos);
      const advance = legalAdvance(body, asked, { isSolid, params, blockSize, frozen });
      Object.assign(body, walked, { pos: advance.place });
    }
  };

  /**
   * The step's reach decision, from the state the step began with and nothing else, so it is the same near, far and near
   * again, with or without a save between. A re-solve or the fallback within the step reuses it.
   */
  decide(step: number): void {
    if (this.decision?.step === step) {
      return;
    }
    const { blockSize } = this.options;
    const bodies: ReachBody[] = [
      ...this.builds.all().map((build): ReachBody => {
        const radius = this.builds.radiusOf(build);
        return {
          key: buildKey(build.id),
          kind: 'build',
          centre: vec(build.body.translation()),
          radius,
          seed:
            fastestPoint(vec(build.body.linvel()), vec(build.body.angvel()), radius) > STOPPED_SPEED ||
            this.builds.hasMovedFittings(build),
        };
      }),
      ...this.ordered().map(
        (participant): ReachBody => ({
          key: participantKey(participant.id),
          kind: 'participant',
          centre: centreMetres(participant.body, blockSize),
          radius: length([
            participant.body.halfWidth * blockSize,
            (participant.body.height / 2) * blockSize,
            (participant.body.halfDepth ?? participant.body.halfWidth) * blockSize,
          ]),
          seed: participant.carried !== undefined,
        }),
      ),
    ];
    const components = reachComponents(bodies, this.options.stepSimSeconds, this.options.releaseMetres);
    const idsOf = (keys: readonly string[]): string[] => keys.map((key) => key.slice(key.indexOf(':') + 1));
    const admitted = new Set(
      idsOf(components.flatMap(({ participants }) => participants))
        .sort((a, b) => Number(a > b) - Number(a < b))
        .slice(0, IMPACT_BOUNDS.participants),
    );
    const builds = new Set<number>();
    const held = new Set<number>();
    for (const component of components) {
      const overflow = idsOf(component.participants).some((id) => !admitted.has(id));
      for (const id of idsOf(component.builds).map(Number)) {
        builds.add(id);
        if (overflow) {
          held.add(id);
        }
      }
    }
    this.decision = { step, participants: admitted, builds, held };
  }

  /** Whether the step's reach decision has the build in the solve, so its running gear and soft CCD are on. */
  isActive(buildId: number): boolean {
    return this.decision?.builds.has(buildId) === true;
  }

  /** Runs before the host's solve on `step`. */
  beforeSolve(step: number): void {
    this.step = step;
    this.frozenBuilds.clear();
    this.decide(step);
    this.holdSpeed();
    this.captureBuilds();
    this.counts.fallbacks = 0;
    this.applyDecision();
    for (const participant of this.ordered()) {
      this.plan(participant);
      const { proxy } = participant;
      if (proxy) {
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
    let [readings, analysis, places, sunk] = this.provisional();
    for (let attempt = 1; attempt < IMPACT_BOUNDS.chainSolves; attempt += 1) {
      const blocked = this.ordered().filter(({ id }) => sunk.has(id) || places.illegal.some((one) => one.id === id));
      if (blocked.length === 0 || !this.obstruct(blocked, obstructions)) {
        break;
      }
      this.restore(blocked);
      this.options.world.step();
      this.counts.solves += 1;
      [readings, analysis, places, sunk] = this.provisional();
    }
    const refused = this.refused(analysis);
    const affected = new Set([
      ...places.illegal.map(({ id }) => id),
      ...this.beyondCeiling(readings),
      ...refused,
      ...sunk.keys(),
    ]);
    if (affected.size > 0) {
      this.fallback(
        this.ordered().filter(({ id }) => affected.has(id)),
        places.accepted,
        readings,
        sunk,
      );
    }
    for (const body of obstructions) {
      this.options.world.removeRigidBody(body);
      this.obstructed.delete(body.handle);
    }
    this.finish({ step, readings, accepted: places.accepted, analysis, affected, refused: new Set(refused) });
  }

  /** What the solve just run left: its readings, what they say of each participant, where each is accepted and what is sunk. */
  private provisional() {
    const readings = this.readAll();
    const analysis = this.analyse(readings);
    const places = this.accepted(readings);
    return [readings, analysis, places, this.sunkInto(places.accepted, analysis)] as const;
  }

  /** Where the layer's bodies stand in the world, by solver handle, for a harness that saves the whole world. */
  bindings(): ImpactBindings {
    return {
      builds: this.builds.bindings(),
      proxies: this.ordered().flatMap(({ id, proxy }) => (proxy ? [{ id, ...bindingOf(proxy) }] : [])),
    };
  }

  /**
   * Binds the layer to a restoration of the world it saved the bindings from, on participants already added and before
   * `restoreState`: the world holds the bodies, colliders and holds, so none is made and none is doubled.
   */
  rebind({ builds, proxies }: ImpactBindings): void {
    this.builds.rebind(builds);
    for (const { id, ...binding } of proxies) {
      this.participants.get(id)!.proxy = proxyFrom(this.options.world, binding);
    }
    for (const { id, body } of this.builds.all()) {
      if (body.softCcdPrediction() > 0) {
        this.softBuilds.add(id);
      }
    }
  }

  state(): ImpactState {
    return {
      episodes: this.episodes.state(),
      frozenBuilds: [...this.frozenBuilds].sort((a, b) => a - b),
      participants: this.ordered().map(({ id, clock, pressure, carried, proxy, restoredHold }) => ({
        id,
        movedUntil: clock.movedUntil,
        pressure: pressure.state(),
        carried: carried ?? null,
        held: proxy?.hold !== undefined || restoredHold,
      })),
    };
  }

  /** Puts a saved state back on the participants already added, as a fresh harness does: no solver handle survives. */
  restoreState(state: ImpactState): void {
    this.episodes = new ImpactEpisodes(this.options.releaseMetres, state.episodes);
    this.frozenBuilds.clear();
    for (const id of state.frozenBuilds) {
      this.frozenBuilds.add(id);
    }
    for (const saved of state.participants) {
      const participant = this.participants.get(saved.id);
      if (participant) {
        participant.clock.movedUntil = saved.movedUntil;
        participant.pressure = new ParticipantPressure(
          this.options.tuning,
          this.options.stepSimSeconds,
          saved.pressure,
        );
        participant.carried = saved.carried ?? undefined;
        participant.restoredHold = saved.held && participant.proxy === undefined;
      }
    }
  }

  private massOf(id: string): number {
    return this.participants.get(id)?.massKg ?? 1;
  }

  private ordered(): Participant[] {
    return [...this.participants.values()].filter(({ retired }) => !retired).sort(byId);
  }

  /**
   * Holds each build the decision selects to the build bound: its linear and angular velocity are scaled together until
   * its fastest point, rotation counted, is at the bound. The envelope the soft CCD covers ends there, so a build above
   * it near a person is slowed rather than let through; a step that still breaks the ceiling takes the joint fallback.
   */
  private holdSpeed(): void {
    for (const build of this.builds.all()) {
      if (!this.isActive(build.id)) {
        continue;
      }
      const linear = vec(build.body.linvel());
      const angular = vec(build.body.angvel());
      const speed = fastestPoint(linear, angular, this.builds.radiusOf(build));
      if (speed > BUILD_BOUND) {
        const scale = BUILD_BOUND / speed;
        build.body.setLinvel({ x: linear[0] * scale, y: linear[1] * scale, z: linear[2] * scale }, true);
        build.body.setAngvel({ x: angular[0] * scale, y: angular[1] * scale, z: angular[2] * scale }, true);
      }
    }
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

  /** Soft-CCD prediction on the builds the decision selects, proxies for its participants, and the held builds fixed. */
  private applyDecision(): void {
    const decision = this.decision!;
    for (const build of this.builds.all()) {
      const soft = decision.builds.has(build.id);
      if (soft !== this.softBuilds.has(build.id)) {
        build.body.setSoftCcdPrediction(soft ? SOFT_CCD_PREDICTION_METRES : 0);
        this.softBuilds[soft ? 'add' : 'delete'](build.id);
      }
      if (decision.held.has(build.id)) {
        build.body.setBodyType(this.options.api.RigidBodyType.Fixed, true);
      }
    }
    for (const participant of this.ordered()) {
      if (decision.participants.has(participant.id)) {
        participant.proxy ??= this.newProxy(participant);
      } else {
        this.dropProxy(participant);
      }
    }
    this.counts.fallbacks += decision.held.size;
  }

  private newProxy(participant: Participant): BodyProxy {
    const proxy = createProxy(this.options, participant.body, participant.massKg);
    if (participant.restoredHold) {
      holdProxy(this.options.api, this.options.world, proxy);
      participant.restoredHold = false;
    }
    return proxy;
  }

  /**
   * The participant's motion for this step: the engine's own walking, with the contact velocity added to its horizontal
   * velocity so walls, ledges and step-ups hold it as they hold walking. The body's own velocity is left as it was.
   */
  private plan(participant: Participant): void {
    const { blockSize, stepSimSeconds } = this.options;
    const walked = this.stepped(participant.body, participant.body.vel);
    const { carried } = participant;
    participant.locomotion = [
      ((walked.pos[0] - participant.body.pos[0]) * blockSize) / stepSimSeconds,
      0,
      ((walked.pos[2] - participant.body.pos[2]) * blockSize) / stepSimSeconds,
    ];
    if (!carried) {
      participant.intent = walked;
      return;
    }
    const { vel } = participant.body;
    const pushed = this.stepped(participant.body, [
      vel[0] + carried[0] / blockSize,
      vel[1],
      vel[2] + carried[2] / blockSize,
    ]);
    participant.intent = { ...pushed, vel: [...walked.vel] };
  }

  private stepped(body: Body, vel: readonly [number, number, number]): Body {
    const copy: Body = { ...body, pos: [...body.pos], vel: [...vel] };
    stepBody(copy, this.options.stepSimSeconds, this.options.isSolid, this.options.params);
    return copy;
  }

  private launch(participant: Participant, proxy: BodyProxy): void {
    const { blockSize, stepSimSeconds } = this.options;
    const away = sub(centreMetres(participant.intent, blockSize), centreMetres(participant.body, blockSize));
    const velocity: Vec3 = [away[0] / stepSimSeconds, away[1] / stepSimSeconds, away[2] / stepSimSeconds];
    placeProxy(proxy, participant.body, blockSize, velocity);
    participant.launch = { velocity, before: { velocity } };
  }

  private dropProxy(participant: Participant): void {
    if (participant.proxy) {
      removeProxy(this.options.world, participant.proxy);
      participant.proxy = undefined;
    }
  }

  /** Which kind of thing applied a contact to a proxy, as the outside source it counts as. */
  private readonly sourceOf = (collider: ImpactCollider): string => {
    const tag = this.builds.tagOf(collider);
    if (tag) {
      return `build:${tag.buildId}`;
    }
    const handle = collider.parent()?.handle;
    if (handle !== undefined && this.obstructed.has(handle)) {
      return `obstruction:${handle}`;
    }
    for (const { proxy } of this.participants.values()) {
      if (proxy && proxy.body.handle === handle) {
        return PARTICIPANT_SOURCE;
      }
    }
    return 'terrain';
  };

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
            sourceOf: this.sourceOf,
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

  /**
   * The participants whose solve left them past the travel ceiling, by speed or path, and those a build past it
   * touched. The step is rejected for them before anything is accepted.
   */
  private beyondCeiling(readings: ReadonlyMap<string, Reading>): string[] {
    const over = new Set(
      this.ordered()
        .filter((participant) => this.travelledPastCeiling(participant))
        .map(({ id }) => id),
    );
    for (const build of this.builds.all()) {
      const speed = fastestPoint(vec(build.body.linvel()), vec(build.body.angvel()), this.builds.radiusOf(build));
      if (this.isActive(build.id) && speed > TRAVEL_CEILING) {
        for (const [id, { pairs }] of readings) {
          if (pairs.some(({ buildId }) => buildId === build.id)) {
            over.add(id);
          }
        }
      }
    }
    return [...over];
  }

  /**
   * The builds each proxied participant's accepted place is sunk into by more than the solver's allowance, counting the
   * path each box took over the step: the solve may leave a body at a place the engine accepts that a build has since
   * driven into, and a fitting the host placed past a thin body leaves no overlap at all, only a crossing. A body the
   * solve compresses past its tolerance is not counted when nothing restrains it: its compression applies at once and
   * retires it this step, so its sinking is the crush itself. A restrained body's compression waits for its strike
   * windows' decision, so the step cannot rely on it retiring the body, and its sinking is held out like any other.
   */
  private sunkInto(
    accepted: ReadonlyMap<string, Body>,
    analysis: ReadonlyMap<string, Analysis>,
  ): Map<string, number[]> {
    const { blockSize, stepSimSeconds, tuning } = this.options;
    const crushedAtOnce = ({ id, proxy }: Participant): boolean =>
      proxy?.hold === undefined &&
      (analysis.get(id)?.compression.withoutAnchor ?? 0) / stepSimSeconds > tuning.toleranceNewtons;
    const allowance = SOLVER_PENETRATION_BLOCKS * blockSize;
    const sunk = new Map<string, number[]>();
    for (const build of this.builds.all().filter(({ id }) => this.isActive(id))) {
      const travels = this.builds.travelsOf(build, this.captured.get(build.id)!);
      for (const participant of this.ordered()) {
        const place = accepted.get(participant.id);
        if (
          participant.proxy &&
          place &&
          !crushedAtOnce(participant) &&
          travels.some((travel) => sinksInto(place, blockSize, travel, allowance))
        ) {
          sunk.set(participant.id, [...(sunk.get(participant.id) ?? []), build.id]);
        }
      }
    }
    return sunk;
  }

  private travelledPastCeiling({ proxy, body }: Participant): boolean {
    if (!proxy) {
      return false;
    }
    const { stepSimSeconds, blockSize } = this.options;
    const path = length(sub(vec(proxy.body.translation()), centreMetres(body, blockSize)));
    return overCeiling(length(vec(proxy.body.linvel())), path, stepSimSeconds);
  }

  /** Each proxied participant's reactions by source and its compression with and without its anchor. */
  private analyse(readings: ReadonlyMap<string, Reading>): Map<string, Analysis> {
    const analysis = new Map<string, Analysis>();
    for (const participant of this.ordered()) {
      const reading = readings.get(participant.id);
      if (!(participant.proxy && reading)) {
        continue;
      }
      const reactions: Reaction[] = reactionsOf(reading.pushes);
      const held = participant.proxy.hold !== undefined;
      const withAnchor = held
        ? [...reactions, anchorReaction(`anchor:${participant.id}`, this.momentumGained(participant), reading.pushes)]
        : reactions;
      analysis.set(participant.id, {
        reactions: withAnchor,
        compression: { withAnchor: compressionOf(withAnchor), withoutAnchor: compressionOf(reactions) },
        pushedByBuild: reading.pushes.some(({ source }) => source.startsWith('build:')),
      });
    }
    return analysis;
  }

  /** The participants whose step is refused: touching groups a build pushes that read compression on either reading. */
  private refused(analysis: ReadonlyMap<string, Analysis>): string[] {
    const members: GroupMember[] = [...analysis].map(([id, { reactions, pushedByBuild }]) => ({
      id,
      reactions,
      pushedByBuild,
    }));
    const touching: [string, string][] = [];
    for (const [index, a] of members.entries()) {
      for (const b of members.slice(index + 1)) {
        if (this.touch(a.id, b.id)) {
          touching.push([a.id, b.id]);
        }
      }
    }
    return refusedMembers(members, touching);
  }

  /** Whether two proxies are within the release distance of each other, whether or not any impulse passes between them. */
  private touch(a: string, b: string): boolean {
    const first = this.participants.get(a)?.proxy?.collider;
    const second = this.participants.get(b)?.proxy;
    const contact = first && second && first.contactCollider(second.collider, this.options.releaseMetres);
    return contact ? contact.distance <= this.options.releaseMetres : false;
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
        this.obstructed.add(cell.handle);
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

  /**
   * Puts builds and proxies back as they were before the solve. A participant the solve pushed somewhere illegal is
   * relaunched at the velocity the solve gave it: the solver predicts a contact only from a body's velocity at the
   * start of the step, so a body about to be driven into a wall it stands against has no contact with the wall until
   * the second solve sees it coming.
   */
  private restore(pushed: readonly Participant[]): void {
    const relaunched = new Map(pushed.map(({ id, proxy }) => [id, vec(proxy!.body.linvel())]));
    for (const build of this.builds.all()) {
      const was = this.captured.get(build.id);
      if (was) {
        this.setState(build.body, was);
      }
    }
    for (const participant of this.ordered()) {
      if (participant.proxy) {
        placeProxy(
          participant.proxy,
          participant.body,
          this.options.blockSize,
          relaunched.get(participant.id) ?? participant.launch.velocity,
        );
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
   * The joint fallback: the builds touching the affected participants stay where they were and lose their velocity
   * toward them, and the participants return to the engine, which moves them with those builds as frozen geometry. Nothing
   * of the rejected solve is kept: no pair, push or impulse reaches the episodes or the pressure.
   */
  private fallback(
    affected: readonly Participant[],
    accepted: Map<string, Body>,
    readings: ReadonlyMap<string, Reading>,
    sunk: ReadonlyMap<string, readonly number[]>,
  ): void {
    const { blockSize, isSolid, params } = this.options;
    const frozen = this.culprits(affected, readings, sunk);
    for (const [id, normals] of frozen) {
      const build = this.builds.get(id)!;
      this.setState(build.body, this.captured.get(id)!);
      this.builds.holdFittings(build);
      this.frozenBuilds.add(id);
      for (const normal of normals) {
        this.removeTowards(id, normal);
      }
    }
    const pieces = [...frozen.keys()].flatMap((id) => this.builds.piecesOf(this.builds.get(id)!));
    for (const participant of affected) {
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
    this.counts.fallbacks += affected.length;
  }

  /** The builds the fallback freezes, each with the directions toward the people it pressed or sank into. */
  private culprits(
    affected: readonly Participant[],
    readings: ReadonlyMap<string, Reading>,
    sunk: ReadonlyMap<string, readonly number[]>,
  ): Map<number, Vec3[]> {
    const frozen = new Map<number, Vec3[]>();
    for (const participant of affected) {
      for (const pair of readings.get(participant.id)?.pairs ?? []) {
        frozen.set(pair.buildId, [...(frozen.get(pair.buildId) ?? []), pair.normal as Vec3]);
      }
    }
    for (const participant of affected) {
      for (const id of sunk.get(participant.id) ?? []) {
        if (!frozen.has(id)) {
          frozen.set(id, [this.towards(id, participant)]);
        }
      }
    }
    return frozen;
  }

  /** The unit direction from a build's body to a participant, for a build that sank into one it has no contact pair with. */
  private towards(buildId: number, participant: Participant): Vec3 {
    const { x, y, z } = this.builds.get(buildId)!.body.translation();
    const away = sub(centreMetres(participant.body, this.options.blockSize), [x, y, z]);
    const size = length(away);
    return size > 0 ? [away[0] / size, away[1] / size, away[2] / size] : [0, 0, 0];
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
  private finish(step: StepResult): void {
    const { readings, affected } = step;
    for (const id of this.decision!.held) {
      const { body } = this.builds.get(id)!;
      body.setBodyType(this.options.api.RigidBodyType.Dynamic, true);
      const was = this.captured.get(id)!;
      body.setLinvel({ x: was.linear[0], y: was.linear[1], z: was.linear[2] }, true);
    }
    for (const participant of this.ordered()) {
      this.settle(participant, step);
    }
    const observed = this.observations(readings);
    this.counts.contactPairs = observed.length;
    const steps = this.episodes.observe(step.step, observed, (id) => this.massOf(id));
    this.counts.episodes = this.episodes.count;
    this.pressure(step, steps);
    for (const participant of this.ordered()) {
      const solved = participant.proxy && !affected.has(participant.id);
      participant.carried = this.carryAfter(participant, solved ? participant.proxy!.body.linvel() : undefined);
    }
    this.builds.settle();
  }

  private settle(participant: Participant, { step, accepted }: StepResult): void {
    participant.body = accepted.get(participant.id) ?? participant.intent;
    participant.clock.movedUntil = step + 1;
  }

  /** The contact velocity the participant carries into the next step: what the solve left it, or last step's, decayed. */
  private carryAfter(
    participant: Participant,
    solved: { x: number; y: number; z: number } | undefined,
  ): Vec3 | undefined {
    const { groundDeceleration, stepSimSeconds } = this.options;
    const velocity = solved ? contactVelocity(vec(solved), participant.locomotion) : participant.carried;
    return velocity && decayedContact(velocity, groundDeceleration, stepSimSeconds, participant.body.onGround);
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
    for (const { buildId, participantId } of this.episodes.state().episodes) {
      const proxy = this.participants.get(participantId)?.proxy;
      if (!touching.has(`${buildId}/${participantId}`) && proxy) {
        const gapMetres = gapBetween(this.builds, buildId, proxy.collider, this.options.releaseMetres * 2);
        observed.push(idlePair(buildId, participantId, gapMetres));
      }
    }
    return observed.slice(0, IMPACT_BOUNDS.contactPairs);
  }

  private pressure(step: StepResult, steps: readonly EpisodeStep[]): void {
    for (const participant of this.ordered()) {
      const mine = steps.filter(({ observation }) => observation.participantId === participant.id);
      const commits = mine.flatMap(({ commit }) => (commit ? [commit] : []));
      if (step.refused.has(participant.id)) {
        commits.push(...this.episodes.closeWindows(step.step, participant.id, (id) => this.massOf(id)));
      }
      const read = step.affected.has(participant.id) ? undefined : step.analysis.get(participant.id);
      const outcome = participant.pressure.step({
        step: step.step,
        compression: read?.compression ?? NOTHING,
        anchored: participant.proxy?.hold !== undefined,
        openWindows: this.episodes.openWindows(participant.id),
        commits,
      });
      if (outcome.release && participant.proxy) {
        release(this.options.world, participant.proxy);
        this.options.onRelease?.(participant.id, step.step);
      }
      const crushed = outcome.applied.some((applied) => applied.crushed);
      this.record(step.step, mine, outcome.newtons, crushed);
      if (crushed) {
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
      // A person shoved away faster than the build follows is apart on the step its window commits: the strike is
      // still the record.
      if (!(observation.touching || commit)) {
        continue;
      }
      const kind = kindOf(crushed, commit !== undefined, newtons, observation.buildSpeedAlong);
      this.records.push({
        step,
        kind,
        buildId: observation.buildId,
        participantId: observation.participantId,
        episode,
        fittingId: commit?.fittingId ?? observation.fittingId,
        partId: commit?.partId ?? observation.partId,
        contactImpulse: commit?.contactImpulse ?? observation.contactImpulse,
        exchangeSpeed: commit?.exchangeSpeed ?? 0,
        closingSpeed: observation.closingSpeed,
        buildSpeedChange: observation.buildSpeedChange,
        newtons,
      });
    }
  }
}

/** What the step's solve decided before anything was kept. */
interface StepResult {
  readonly step: number;
  readonly readings: ReadonlyMap<string, Reading>;
  readonly accepted: ReadonlyMap<string, Body>;
  readonly analysis: ReadonlyMap<string, Analysis>;
  /** The participants the joint fallback took: nothing of their solve is kept. */
  readonly affected: ReadonlySet<string>;
  /** The affected participants whose touching group was refused for compression: their strike windows close. */
  readonly refused: ReadonlySet<string>;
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
