import {
  angleOf,
  canStartBodyAttack,
  faceActorDirection,
  haltActor,
  headingAt,
  horizontalDistance,
  inRange,
  limitActorHorizontalSpeed,
  onTerrainFloor,
  reachableActorMoves,
  setActorAttackWait,
  setActorAttackWindup,
  setActorChaseStance,
  setActorObstacleContact,
  steer,
  stepChaseMotion,
  sub,
  terrainStance,
  turnActorBodyLook,
  turnActorHeadLook,
  unit,
  WalkingSpeedOwner,
} from './actorMotion.ts';
import type { ContinuousSound, PlayerSense, SoundHearing } from './actorSense.ts';
import { type Actor, type AgentMode, copy } from './actorState.ts';
import type { ActorSystemOptions, ObstacleBlow } from './actorSystem.ts';
import type { ActorTickScratch } from './actorTickScratch.ts';
import type { AgentHorde, StrikeTarget } from './agentHorde.ts';
import {
  farBearingTarget,
  heardTarget,
  hearingTier,
  hearPulses,
  sameInvestigationFloor,
  seesPlayer,
  seesSpotDark,
  soundTier,
  surerHearing,
  surerTier,
  visibleLightTarget,
} from './agentPerception.ts';
import type { Blow } from './blow.ts';
import type { Vec3 } from './coords.ts';
import type { EntityId, EntityStore } from './entities.ts';
import { acceptGlass, type GlassOrigin, suppressGlass } from './glassHearing.ts';
import { isSpentLight, renewSpentLights, sameLightPlace, spendActiveLight } from './lightMemory.ts';
import { resolveBodyStrike } from './meleeStrike.ts';
import { newNoises } from './noise.ts';
import { type Body, CONTACT_SKIN, type PhysicsParams, stepBody } from './physics.ts';
import { rayBox, type SolidAt } from './raycast.ts';
import { familiarise, listensNow, stillFamiliar } from './soundFamiliarity.ts';
import { isEngineSource } from './vehicleNoise.ts';

/** How near its body an investigator has found the engine it went for, as near as it comes to any place it walks to. */
const ENGINE_FOUND_METRES = 1;
/** How far past its own box a body strikes a piece it attacks: less than any wall, so never through one. */
const STRIKE_REACH_METRES = 0.25;

const withinReach = (body: Body, { min, max }: NonNullable<ContinuousSound['attack']>, reach: number): boolean => {
  const halfDepth = body.halfDepth ?? body.halfWidth;
  const [x, y, z] = body.pos;
  return (
    x - body.halfWidth - reach < max[0] &&
    x + body.halfWidth + reach > min[0] &&
    z - halfDepth - reach < max[2] &&
    z + halfDepth + reach > min[2] &&
    y < max[1] &&
    y + body.height > min[1]
  );
};

export class AgentController {
  private readonly walking: WalkingSpeedOwner;

  private readonly options: Pick<
    ActorSystemOptions,
    | 'isSoundBlocking'
    | 'isSunExposedAt'
    | 'tuning'
    | 'onSound'
    | 'blockSize'
    | 'terrainFloor'
    | 'physics'
    | 'bashObstacle'
    | 'strikePiece'
    | 'strikeLeg'
    | 'meleeClasses'
    | 'damageKinds'
    | 'bashableAhead'
    | 'isSolid'
    | 'meleeBlocker'
    | 'actorFigureFiles'
  >;
  private readonly tickScratch: ActorTickScratch;
  private readonly store: EntityStore<Actor>;
  private readonly agentHorde: AgentHorde;
  private readonly holdSpitGround: (scratch: ActorTickScratch, toward: Vec3, chasing: boolean) => void;
  private readonly queueHarm: (id: EntityId, harm: NonNullable<ObstacleBlow['harm']>) => void;
  constructor({
    options,
    tickScratch,
    store,
    agentHorde,
    holdSpitGround,
    queueHarm,
  }: {
    options: AgentController['options'];
    tickScratch: ActorTickScratch;
    store: EntityStore<Actor>;
    agentHorde: AgentHorde;
    holdSpitGround: AgentController['holdSpitGround'];
    queueHarm: AgentController['queueHarm'];
  }) {
    this.options = options;
    this.walking = new WalkingSpeedOwner(options);
    this.tickScratch = tickScratch;
    this.store = store;
    this.agentHorde = agentHorde;
    this.holdSpitGround = holdSpitGround;
    this.queueHarm = queueHarm;
  }

  private readonly chainStimuli: {
    caller: Actor;
    origin: Vec3;
    target: Vec3;
    glass: GlassOrigin | null;
    engine: { source: string; start: number } | undefined;
  }[] = [];

  prepareDecisionRng(): void {
    this.tickScratch.rng = this.tickScratch.actor.agent!.behaviorRng;
  }

  prepareActiveMovement(): void {
    this.prepareDecisionRng();
    this.tickScratch.sees = this.tickScratch.actor.agent!.mode === 'chase';
  }

  advancesWanderClock(): boolean {
    const { mode } = this.tickScratch.actor.agent!;
    return mode === 'idle' || mode === 'stroll';
  }

  updatePerception(): void {
    const scratch = this.tickScratch;
    const { actor, type, pos, player, dayState, blockSize, isOpaque, sightCells, time, rng, perception } = scratch;
    const soundBlocking = this.options.isSoundBlocking ?? scratch.isSolid;
    perception.def = type;
    perception.from = pos;
    perception.facing = actor.facing;
    perception.player = player;
    perception.dayPhase = dayState.phase;
    perception.sightBlend = dayState.sightBlend;
    perception.blockSize = blockSize;
    perception.isSolid = sightCells;
    perception.isSunExposedAt = this.options.isSunExposedAt;
    perception.tuning = this.options.tuning;
    scratch.sees = seesPlayer(perception);
    const lightView = {
      def: type,
      from: pos,
      facing: actor.facing,
      dayPhase: dayState.phase,
      blockSize,
      isOpaque,
      isSunExposedAt: this.options.isSunExposedAt,
      tuning: this.options.tuning,
    };
    renewSpentLights(
      actor.agent!,
      (finishedAt) => time - finishedAt >= type.agent!.spentLightMemorySimSeconds,
      (spot) => seesSpotDark(lightView, spot, player.lightPlace),
    );
    scratch.lightTarget = visibleLightTarget(lightView, player.lightSources, (place) =>
      isSpentLight(actor.agent!, place),
    );
    if (scratch.sees && actor.agent!.obstacleWanderRemaining > 0) {
      actor.agent!.obstacleWanderRemaining = 0;
      actor.agent!.obstacleWanderHeading = undefined;
    }
    const hearing = scratch.hearingInput;
    hearing.def = type;
    hearing.from = pos;
    hearing.player = player;
    hearing.blockSize = blockSize;
    hearing.isSolid = soundBlocking;
    hearing.rng = rng;
    hearing.tuning = this.options.tuning;
    const noises = newNoises(player.noises, actor.agent!.lastNoiseId);
    actor.agent!.lastNoiseId = noises.at(-1)?.id ?? actor.agent!.lastNoiseId;
    scratch.heard = hearPulses(
      { def: type, from: pos, time, blockSize, isSolid: soundBlocking, rng, tuning: this.options.tuning },
      { listener: scratch.id, memory: actor.agent!.glass },
      player.glassPulses,
      noises,
    );
    scratch.tier = scratch.sees ? undefined : (scratch.heard?.tier ?? hearingTier(hearing));
    scratch.engine = this.listenForEngine(soundBlocking);
  }

  /**
   * The engine this member hears, on the steps it listens: the surest of those it isn't used to, and the one it is
   * already after unless another is surer. A horde's members leave listening to their horde.
   */
  private listenForEngine(soundBlocking: SolidAt): ActorTickScratch['engine'] {
    const { actor, player, time, dt, id, blockSize, sees } = this.tickScratch;
    const { tuning } = this.options;
    const agent = actor.agent!;
    if (agent.hordeId !== undefined || !listensNow(id, time, dt, tuning)) {
      return;
    }
    const sources = player.soundSources ?? [];
    agent.familiar = stillFamiliar(agent.familiar, sources, tuning, blockSize);
    const { engine } = agent;
    if (engine && !sources.some(({ key, start }) => key === engine.source && start === engine.start)) {
      agent.engine = undefined;
    }
    return sees ? undefined : this.surestEngine(sources, soundBlocking);
  }

  private surestEngine(sources: readonly ContinuousSound[], isSolid: SolidAt): ActorTickScratch['engine'] {
    const { actor, type, pos, blockSize } = this.tickScratch;
    const { familiar, engine } = actor.agent!;
    const { tuning } = this.options;
    let surest: { source: ContinuousSound; hearing: SoundHearing } | undefined;
    let followed: typeof surest;
    for (const source of sources) {
      if (!isEngineSource(source.key) || familiar.some((used) => used.source === source.key)) {
        continue;
      }
      const hearing = soundTier({ def: type, from: pos, source, blockSize, isSolid, tuning });
      if (!hearing) {
        continue;
      }
      if (source.key === engine?.source) {
        followed = { source, hearing };
      }
      if (!surest || surerHearing(hearing, surest.hearing) < 0) {
        surest = { source, hearing };
      }
    }
    const best = followed && surest && !surerTier(surest.hearing.tier, followed.hearing.tier) ? followed : surest;
    return best && { source: best.source, tier: best.hearing.tier };
  }

  /** Whether the engine heard this step draws the member: `follow` for the one it is after, moved on. */
  private takesEngine(): 'accept' | 'follow' | undefined {
    const { actor, engine: heard } = this.tickScratch;
    if (!heard) {
      return;
    }
    const { mode, engine, investigationTier, activeLight } = actor.agent!;
    if (engine?.source === heard.source.key && (mode === 'investigate' || mode === 'hesitate')) {
      // A bearing is walked out before another is listened for.
      return heard.tier === 'near' ? 'follow' : undefined;
    }
    const free = mode === 'idle' || mode === 'stroll' || mode === 'hesitate' || mode === 'search' || mode === 'return';
    const surer = mode === 'investigate' && investigationTier === 'far' && heard.tier === 'near';
    return !activeLight && (free || surer) ? 'accept' : undefined;
  }

  /** Keeps the member used to the engine it was after, where it was last heard near. */
  private getUsedToEngine(actor: Actor): void {
    const agent = actor.agent!;
    const { engine } = agent;
    if (!engine) {
      return;
    }
    const run = (this.tickScratch.player.soundSources ?? []).filter(({ start }) => start === engine.start);
    const at = agent.investigationTier === 'near' ? agent.lastPerceived : undefined;
    agent.familiar = familiarise(agent.familiar, run, engine.source, at);
    agent.engine = undefined;
  }

  /** Whether the member stands by the engine it went for, whose own body keeps it from the middle of it. */
  private atEngine(actor: Actor): boolean {
    const { engine, investigationTier } = actor.agent!;
    const { player, blockSize } = this.tickScratch;
    if (!engine || investigationTier !== 'near') {
      return false;
    }
    const own = player.soundSources?.find(({ key }) => key === engine.source)?.ownCell;
    if (!own) {
      return false;
    }
    const { body } = actor;
    const reach = ENGINE_FOUND_METRES / blockSize;
    const [x, y, z] = body.pos;
    const halfWidth = body.halfWidth + reach;
    const halfDepth = (body.halfDepth ?? body.halfWidth) + reach;
    for (let cx = Math.floor(x - halfWidth); cx <= Math.floor(x + halfWidth); cx++) {
      for (let cz = Math.floor(z - halfDepth); cz <= Math.floor(z + halfDepth); cz++) {
        for (let cy = Math.floor(y); cy <= Math.floor(y + body.height); cy++) {
          if (own(cx, cy, cz)) {
            return true;
          }
        }
      }
    }
    return false;
  }

  private tickHesitation(): boolean {
    const { actor, time, sees, lightTarget, dt, heard } = this.tickScratch;
    const loud = heard && heard.radiusMetres >= actor.type.agent!.hearingModel.loudNoiseRadiusMetres;
    if (sees || loud || lightTarget || actor.agent!.hordeId !== undefined) {
      return false;
    }
    actor.agent!.modeTimer = Math.max(0, actor.agent!.modeTimer - dt);
    if (actor.agent!.modeTimer > 0) {
      return true;
    }
    if (actor.agent!.hesitationFrom === 'stroll') {
      this.setMode(actor, 'investigate');
      actor.agent!.stimulusAt = time;
    } else {
      // Refused, not found to hold nothing: an engine still running is heard again, while the refusal's suspicion lasts.
      actor.agent!.engine = undefined;
      actor.agent!.leanTarget = copy(actor.agent!.lastPerceived!);
      actor.agent!.refusedAt = time;
      actor.agent!.lastPerceived = undefined;
      actor.agent!.stimulusAt = undefined;
      this.beginIdle(actor);
    }
    actor.agent!.hesitationFrom = undefined;
    this.announcePursuit('hesitate');
    return true;
  }

  updateAttention(): void {
    const { actor, sees, tier, lightTarget } = this.tickScratch;
    const previous = actor.agent!.mode;
    if (previous === 'hesitate' && this.tickHesitation()) {
      return;
    }
    this.ignoreLightsWhileAttacking();
    const drawn = this.resolveAttention();
    const suspicious = this.suspicious(drawn !== undefined);
    if (
      (previous === 'idle' || previous === 'stroll') &&
      actor.agent!.mode === 'investigate' &&
      (drawn !== undefined || (tier && this.tickScratch.heard)) &&
      !sees &&
      !lightTarget &&
      actor.agent!.hordeId === undefined &&
      !suspicious &&
      (drawn ?? this.tickScratch.heard!.radiusMetres) < actor.type.agent!.hearingModel.loudNoiseRadiusMetres
    ) {
      actor.agent!.hesitationFrom = previous;
      this.setMode(actor, 'hesitate');
      actor.agent!.modeTimer = inRange(actor.agent!.behaviorRng, actor.type.agent!.hearingModel.hesitationSimSeconds);
    }
    if (actor.agent!.mode !== 'hesitate') {
      actor.agent!.hesitationFrom = undefined;
    }
    this.announcePursuit(previous);
  }

  /**
   * Whether a refusal is recent enough that what is heard now is taken up at once. An engine is heard only when the
   * member listens, so for one the suspicion lasts at least to the next listen: shorter, the member would hesitate and
   * refuse for as long as it ran.
   */
  private suspicious(engine: boolean): boolean {
    const { actor, time, dt } = this.tickScratch;
    const { refusedAt } = actor.agent!;
    const lasts = actor.type.agent!.hearingModel.refusalSuspicionSimSeconds;
    const toNextListen = this.options.tuning.engine.listenSimSeconds + dt;
    return refusedAt !== undefined && time - refusedAt < (engine ? Math.max(lasts, toNextListen) : lasts);
  }

  /**
   * A member's own light outranks its group's target, so a lamp beside what the group attacks would draw members off
   * it and leave the group to give up without a blow. Only the player in sight takes them away.
   */
  private ignoreLightsWhileAttacking(): void {
    const scratch = this.tickScratch;
    const { actor, player, sees } = scratch;
    if (!sees && this.agentHorde.attackedBy(actor, player.soundSources)) {
      scratch.lightTarget = undefined;
      actor.agent!.activeLight = undefined;
    }
  }

  private announcePursuit(previous: AgentMode): void {
    const { actor, time } = this.tickScratch;
    if (
      (actor.agent!.mode === 'chase' || actor.agent!.mode === 'investigate') &&
      previous !== 'chase' &&
      previous !== 'investigate'
    ) {
      actor.agent!.leanTarget = undefined;
      this.cryAlert(actor, time);
    }
  }

  private cryAlert(actor: Actor, time: number): void {
    if (
      actor.agent!.lastAlertAt !== undefined &&
      time - actor.agent!.lastAlertAt < actor.type.agent!.hearingModel.alertCooldownSimSeconds
    ) {
      return;
    }
    actor.agent!.lastAlertAt = time;
    this.options.onSound?.(actor.type.sounds.alert, copy(actor.body.pos), actor);
    this.chainStimuli.push({
      glass: actor.agent!.glass.interest,
      caller: actor,
      origin: copy(actor.body.pos),
      target: copy(actor.agent!.lastPerceived!),
      engine: actor.agent!.engine && { ...actor.agent!.engine },
    });
  }

  /** Whether an actor near enough takes up another's alert, which none does for an engine it is used to. */
  private answersCall(
    [id, actor]: readonly [EntityId, Actor],
    stimulus: AgentController['chainStimuli'][number],
    time: number,
  ): boolean {
    const agent = actor.agent!;
    const { chainRadiusMetres, chainChance } = stimulus.caller.type.agent!.hearingModel;
    const { glass, engine } = stimulus;
    return !(
      (agent.mode !== 'idle' && agent.mode !== 'stroll' && agent.mode !== 'hesitate') ||
      horizontalDistance(actor.body.pos, stimulus.origin) * this.options.blockSize > chainRadiusMetres ||
      (glass && (glass.emitter === id || suppressGlass(agent.glass, glass, time))) ||
      (engine && agent.familiar.some(({ source }) => source === engine.source)) ||
      agent.soundRng.next() >= chainChance
    );
  }

  processChainStimuli(time: number): void {
    // Drain to closure before movement so entity iteration cannot delay a later caller's listeners.
    for (const stimulus of this.chainStimuli) {
      for (const [id, actor] of this.store.entries()) {
        if (actor.incapacitated || !actor.agent || !this.answersCall([id, actor], stimulus, time)) {
          continue;
        }
        acceptGlass(actor.agent.glass, stimulus.glass ?? undefined);
        this.setMode(actor, 'investigate');
        actor.agent.engine = stimulus.engine && { ...stimulus.engine };
        actor.agent.hesitationFrom = undefined;
        actor.agent.investigationTier = 'far';
        actor.agent.searchAnchor = undefined;
        actor.agent.searchTimer = 0;
        actor.agent.searchStrolling = false;
        actor.agent.leanTarget = undefined;
        actor.agent.lastPerceived = copy(stimulus.target);
        actor.agent.stimulusAt = time;
        this.cryAlert(actor, time);
      }
    }
    this.chainStimuli.length = 0;
  }

  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: Preserve precedence between sight, near/far noise, prior chase, and horde attention.
  private resolveAttention(): number | undefined {
    const scratch = this.tickScratch;
    const engine = this.takesEngine();
    let drawn: number | undefined;
    const { actor, player, pos, tier, sees, heard, blockSize, lightTarget } = scratch;
    // A passing crunch must not keep an unrelated search alive when its bearing was refused, nor a sound that does not
    // turn a member from an engine keep it at one it can't get to.
    let refreshSound = tier !== undefined && !heard?.glass && actor.agent!.engine === undefined;
    const { activeLight } = actor.agent!;
    const sameLightTarget = lightTarget && activeLight && sameLightPlace(activeLight.pos, lightTarget.pos);
    if (sees) {
      actor.agent!.engine = undefined;
      actor.agent!.glass.interest = null;
      actor.agent!.activeLight = undefined;
      this.setMode(actor, 'chase');
      actor.agent!.investigationTier = undefined;
      actor.agent!.searchAnchor = undefined;
      actor.agent!.searchTimer = 0;
      actor.agent!.searchStrolling = false;
      actor.agent!.lastPerceived = copy(player.pos);
      this.agentHorde.attendSighting(actor, player.pos, scratch.dayState.phase);
    } else if (tier === 'near') {
      refreshSound = true;
      acceptGlass(actor.agent!.glass, heard?.glass);
      actor.agent!.engine = undefined;
      actor.agent!.activeLight = undefined;
      this.setMode(actor, 'investigate');
      actor.agent!.investigationTier = 'near';
      actor.agent!.searchAnchor = undefined;
      actor.agent!.searchTimer = 0;
      actor.agent!.searchStrolling = false;
      actor.agent!.lastPerceived = copy(heard?.tier === 'near' ? heard.target : player.pos);
    } else if (lightTarget) {
      actor.agent!.engine = undefined;
      actor.agent!.glass.interest = null;
      if (!sameLightTarget || actor.agent!.mode === 'chase') {
        this.setMode(actor, 'investigate');
        actor.agent!.investigationTier = 'near';
        actor.agent!.searchAnchor = undefined;
        actor.agent!.searchTimer = 0;
        actor.agent!.searchStrolling = false;
        actor.agent!.lastPerceived = copy(lightTarget.pos);
      }
      actor.agent!.activeLight = lightTarget;
    } else if (
      tier === 'far' &&
      (actor.agent!.mode === 'idle' ||
        actor.agent!.mode === 'stroll' ||
        actor.agent!.mode === 'search' ||
        actor.agent!.mode === 'hesitate' ||
        (actor.agent!.engine !== undefined && actor.agent!.investigationTier === 'far'))
    ) {
      refreshSound = true;
      acceptGlass(actor.agent!.glass, heard?.glass);
      actor.agent!.engine = undefined;
      actor.agent!.activeLight = undefined;
      this.setMode(actor, 'investigate');
      actor.agent!.investigationTier = 'far';
      actor.agent!.searchAnchor = undefined;
      actor.agent!.searchTimer = 0;
      actor.agent!.searchStrolling = false;
      actor.agent!.lastPerceived =
        heard?.tier === 'far'
          ? heard.target
          : farBearingTarget({ def: actor.type, from: pos, source: player.pos, rng: scratch.rng, blockSize });
      this.standBearingOnTerrain(actor);
    } else if (engine) {
      const heardEngine = scratch.engine!;
      if (engine === 'accept') {
        refreshSound = true;
        drawn = heardEngine.source.radiusMetres;
        actor.agent!.glass.interest = null;
        actor.agent!.engine = { source: heardEngine.source.key, start: heardEngine.source.start };
        this.setMode(actor, 'investigate');
        actor.agent!.searchAnchor = undefined;
        actor.agent!.searchTimer = 0;
        actor.agent!.searchStrolling = false;
      }
      actor.agent!.investigationTier = heardEngine.tier;
      actor.agent!.lastPerceived = heardTarget({
        def: actor.type,
        from: pos,
        source: heardEngine.source,
        tier: heardEngine.tier,
        blockSize,
        rng: scratch.rng,
      });
      if (heardEngine.tier === 'far') {
        this.standBearingOnTerrain(actor);
      }
    } else if (actor.agent!.mode === 'chase') {
      this.setMode(actor, 'investigate');
      actor.agent!.investigationTier = 'near';
    }
    if (sees || refreshSound || (lightTarget && !sameLightTarget)) {
      actor.agent!.stimulusAt = scratch.time;
    }
    const liveLightWork =
      actor.agent!.activeLight !== undefined && (actor.agent!.mode === 'investigate' || actor.agent!.mode === 'search');
    const groupTarget =
      sees || refreshSound || lightTarget || liveLightWork
        ? undefined
        : this.agentHorde.hordeTarget(actor, player.soundSources);
    const wanderHome = groupTarget && this.agentHorde.wanderHome(actor);
    if (wanderHome) {
      actor.agent!.home = wanderHome;
      actor.agent!.lastPerceived = undefined;
      actor.agent!.stimulusAt = undefined;
      if (actor.agent!.mode !== 'idle' && actor.agent!.mode !== 'stroll') {
        this.beginIdle(actor);
      }
    } else if (groupTarget) {
      actor.agent!.glass.interest = this.agentHorde.hordes.get(actor.agent!.hordeId!)?.state.glass.interest ?? null;
      this.setMode(actor, 'investigate');
      actor.agent!.investigationTier = 'far';
      actor.agent!.searchAnchor = undefined;
      actor.agent!.searchTimer = 0;
      actor.agent!.searchStrolling = false;
      actor.agent!.lastPerceived = groupTarget;
    }
    return drawn;
  }

  /** A far bearing from an actor on terrain keeps to the ground where it leads. */
  private standBearingOnTerrain(actor: Actor): void {
    const { terrainFloor } = this.options;
    const footprint = { halfWidth: actor.body.halfWidth, halfDepth: actor.body.halfDepth ?? actor.body.halfWidth };
    const target = actor.agent!.lastPerceived!;
    if (terrainFloor && onTerrainFloor(this.tickScratch.pos, terrainFloor, footprint)) {
      target[1] = terrainStance(target[0], target[2], terrainFloor, footprint);
    }
  }

  forgetIndividualStimulus(actor: Actor, time: number): void {
    if (
      (actor.agent!.hordeId !== undefined && actor.agent!.activeLight === undefined) ||
      actor.agent!.mode !== 'investigate' ||
      actor.agent!.stimulusAt === undefined ||
      time - actor.agent!.stimulusAt < actor.type.agent!.stimulusMemorySimSeconds
    ) {
      return;
    }
    spendActiveLight(actor.agent!, time);
    this.getUsedToEngine(actor);
    actor.agent!.stimulusAt = undefined;
    actor.agent!.lastPerceived = undefined;
    actor.agent!.investigationTier = undefined;
    actor.agent!.searchAnchor = undefined;
    actor.agent!.searchTimer = 0;
    actor.agent!.searchStrolling = false;
    this.setMode(actor, 'return');
  }

  checkInvestigationArrival(): void {
    const scratch = this.tickScratch;
    const { actor, pos } = scratch;
    // A member at what its group attacks keeps at it instead of searching around the spot.
    if (actor.agent!.mode !== 'investigate' || this.agentHorde.attackedBy(actor, scratch.player.soundSources)) {
      return;
    }
    const target = actor.agent!.lastPerceived ?? actor.agent!.home;
    if (
      this.atEngine(actor) ||
      (Math.hypot(...sub(target, pos)) * scratch.blockSize <= 1 &&
        sameInvestigationFloor(pos, target, this.options.terrainFloor, {
          halfWidth: actor.body.halfWidth,
          halfDepth: actor.body.halfDepth ?? actor.body.halfWidth,
        }))
    ) {
      // Only a located engine was found to hold nothing; a bearing waypoint listens for it again.
      if (actor.agent!.investigationTier === 'near') {
        this.getUsedToEngine(actor);
      }
      actor.agent!.engine = undefined;
      this.beginSearch(actor);
    }
  }

  private idleSoundGrid = new Map<string, Actor[]>();

  private idleSoundGridCellBlocks = 1;

  private tickLookAround(actor: Actor, dt: number): void {
    const { type } = actor;
    const { behaviorRng: rng } = actor.agent!;
    actor.agent!.lookTimer -= dt;
    if (actor.agent!.lookTimer <= 0) {
      actor.agent!.bodyLookTarget =
        angleOf(actor.facing) +
        rng.range(-type.agent!.wander.bodyLookArcDegrees, type.agent!.wander.bodyLookArcDegrees) *
          0.5 *
          (Math.PI / 180);
      actor.agent!.headYawTarget =
        rng.range(-type.agent!.wander.headLookArcDegrees, type.agent!.wander.headLookArcDegrees) *
        0.5 *
        (Math.PI / 180);
      actor.agent!.lookTimer = inRange(rng, type.agent!.wander.lookIntervalSimSeconds);
    }
    turnActorBodyLook(actor, type, dt, actor.agent!.bodyLookTarget);
    turnActorHeadLook(actor, type, dt, actor.agent!.headYawTarget);
  }

  /** Every mode change goes through here, so the chase stance and the horde's chasing members follow it. */
  private setMode(actor: Actor, mode: AgentMode): void {
    const chasing = mode === 'chase';
    if ((actor.agent!.mode === 'chase') !== chasing) {
      this.agentHorde.chaseChanged(actor, chasing);
    }
    actor.agent!.mode = mode;
    setActorChaseStance(actor, chasing);
  }

  beginIdle(actor: Actor): void {
    this.setMode(actor, 'idle');
    actor.agent!.investigationTier = undefined;
    actor.agent!.searchAnchor = undefined;
    actor.agent!.searchTimer = 0;
    actor.agent!.searchStrolling = false;
    actor.agent!.modeTimer = inRange(actor.agent!.behaviorRng, actor.type.agent!.wander.idleSimSeconds);
    actor.agent!.lookTimer = 0;
    actor.agent!.bodyLookTarget = angleOf(actor.facing);
    actor.agent!.headYawTarget = 0;
    haltActor(actor);
  }

  private beginStroll(actor: Actor): void {
    const { type, body } = actor;
    const { home, behaviorRng } = actor.agent!;
    const duration = inRange(behaviorRng, type.agent!.wander.strollSimSeconds);
    let heading = headingAt(behaviorRng.range(-Math.PI, Math.PI));
    if (actor.agent!.leanTarget) {
      const toward = unit(sub(actor.agent!.leanTarget, body.pos));
      const weight = type.agent!.hearingModel.refusalLean;
      heading = unit([
        heading[0] * (1 - weight) + toward[0] * weight,
        0,
        heading[2] * (1 - weight) + toward[2] * weight,
      ]);
      actor.agent!.leanTarget = undefined;
    }
    const travelSpeed = this.walking.walkingSpeed(actor, 'wander');
    const endpoint: Vec3 = [
      body.pos[0] + (heading[0] * travelSpeed * duration) / this.options.blockSize,
      body.pos[1],
      body.pos[2] + (heading[2] * travelSpeed * duration) / this.options.blockSize,
    ];
    const leash = this.agentHorde.wanderHome(actor)
      ? type.agent!.hordeWanderLeashMetres
      : type.agent!.wander.leashMetres;
    if (horizontalDistance(endpoint, home) * this.options.blockSize > leash) {
      heading = unit([home[0] - body.pos[0], 0, home[2] - body.pos[2]]);
    }
    if (Math.hypot(...heading) === 0) {
      heading = headingAt(behaviorRng.range(-Math.PI, Math.PI));
    }
    this.setMode(actor, 'stroll');
    actor.agent!.investigationTier = undefined;
    actor.agent!.searchAnchor = undefined;
    actor.agent!.searchTimer = 0;
    actor.agent!.searchStrolling = false;
    actor.agent!.modeTimer = duration;
    actor.agent!.strollHeading = heading;
    actor.agent!.bodyLookTarget = angleOf(heading);
    actor.agent!.headYawTarget = 0;
  }

  private beginSearch(actor: Actor): void {
    const { type } = actor;
    const { behaviorRng: rng } = actor.agent!;
    this.setMode(actor, 'search');
    actor.agent!.investigationTier = undefined;
    actor.agent!.searchAnchor = copy(actor.agent!.lastPerceived ?? actor.body.pos);
    actor.agent!.searchTimer = inRange(rng, type.agent!.hearingModel.searchSimSeconds);
    actor.agent!.searchStrolling = false;
    actor.agent!.searchHeading = copy(actor.facing);
    actor.agent!.modeTimer = inRange(rng, type.agent!.wander.idleSimSeconds);
    actor.agent!.lookTimer = 0;
    actor.agent!.bodyLookTarget = angleOf(actor.facing);
    actor.agent!.headYawTarget = 0;
    haltActor(actor);
  }

  private beginSearchStroll(actor: Actor): void {
    const { type, body } = actor;
    const { behaviorRng: rng, searchAnchor } = actor.agent!;
    if (!searchAnchor) {
      return;
    }
    const duration = Math.min(inRange(rng, type.agent!.hearingModel.searchStrollSimSeconds), actor.agent!.searchTimer);
    let heading = headingAt(rng.range(-Math.PI, Math.PI));
    const travelSpeed = this.walking.walkingSpeed(actor, 'wander');
    const endpoint: Vec3 = [
      body.pos[0] + (heading[0] * travelSpeed * duration) / this.options.blockSize,
      body.pos[1],
      body.pos[2] + (heading[2] * travelSpeed * duration) / this.options.blockSize,
    ];
    if (
      horizontalDistance(endpoint, searchAnchor) * this.options.blockSize >
      type.agent!.hearingModel.searchRadiusMetres
    ) {
      heading = unit([searchAnchor[0] - body.pos[0], 0, searchAnchor[2] - body.pos[2]]);
    }
    if (Math.hypot(...heading) === 0) {
      heading = headingAt(rng.range(-Math.PI, Math.PI));
    }
    actor.agent!.searchStrolling = true;
    actor.agent!.searchHeading = heading;
    actor.agent!.modeTimer = duration;
    actor.agent!.bodyLookTarget = angleOf(heading);
    actor.agent!.headYawTarget = 0;
  }

  indexIdleSoundDensity(): void {
    let widestRadiusBlocks = 0;
    for (const [, actor] of this.store.entries()) {
      if (!actor.incapacitated && actor.agent) {
        widestRadiusBlocks = Math.max(
          widestRadiusBlocks,
          actor.type.agent!.idleSound.density.radiusMetres / this.options.blockSize,
        );
      }
    }
    this.idleSoundGridCellBlocks = Math.max(1, widestRadiusBlocks);
    this.idleSoundGrid = new Map();
    for (const [, actor] of this.store.entries()) {
      if (actor.incapacitated || !actor.agent) {
        continue;
      }
      const key = this.idleSoundGridKey(actor.body.pos);
      const cell = this.idleSoundGrid.get(key);
      if (cell) {
        cell.push(actor);
      } else {
        this.idleSoundGrid.set(key, [actor]);
      }
    }
  }

  private idleSoundGridKey(position: Vec3): string {
    return `${Math.floor(position[0] / this.idleSoundGridCellBlocks)},${Math.floor(position[2] / this.idleSoundGridCellBlocks)}`;
  }

  private nextIdleSoundInterval(actor: Actor): number {
    const { intervalSimSeconds, density } = actor.type.agent!.idleSound;
    return (
      inRange(actor.agent!.soundRng, intervalSimSeconds) *
      (1 + (this.idleSoundDensity(actor) - 1) * density.penaltyPerNeighbour)
    );
  }

  private idleSoundDensity(actor: Actor): number {
    const radiusBlocks = actor.type.agent!.idleSound.density.radiusMetres / this.options.blockSize;
    const cellRadius = Math.ceil(radiusBlocks / this.idleSoundGridCellBlocks);
    const cellX = Math.floor(actor.body.pos[0] / this.idleSoundGridCellBlocks);
    const cellZ = Math.floor(actor.body.pos[2] / this.idleSoundGridCellBlocks);
    let density = 0;
    for (let x = cellX - cellRadius; x <= cellX + cellRadius; x++) {
      for (let z = cellZ - cellRadius; z <= cellZ + cellRadius; z++) {
        for (const nearby of this.idleSoundGrid.get(`${x},${z}`) ?? []) {
          if (horizontalDistance(actor.body.pos, nearby.body.pos) <= radiusBlocks) {
            density += 1;
          }
        }
      }
    }
    return density;
  }

  private updateIdleSound(): void {
    const scratch = this.tickScratch;
    const { actor, dt, pos } = scratch;
    if (actor.agent!.mode !== 'idle' && actor.agent!.mode !== 'stroll') {
      return;
    }
    actor.agent!.idleSoundTimer -= dt;
    if (actor.agent!.idleSoundTimer <= 0) {
      this.options.onSound?.(actor.type.sounds.idle, copy(pos), actor);
      actor.agent!.idleSoundTimer = this.nextIdleSoundInterval(actor);
    }
  }

  selectMovementIntent(): void {
    const scratch = this.tickScratch;
    const { actor } = scratch;
    scratch.target = actor.agent!.home;
    scratch.direction = [0, 0, 0];
    scratch.aimDirection = undefined;
    scratch.desiredSpeed = 0;
    scratch.returnArrived = false;
    scratch.obstacleDirection =
      actor.agent!.obstacleWanderRemaining > 0 ? actor.agent!.obstacleWanderHeading : undefined;
    scratch.stroll = actor.agent!.mode === 'stroll';
    scratch.wanderingAtTickStart = actor.agent!.obstacleWanderRemaining > 0;
    this.updateIdleSound();
    switch (actor.agent!.mode) {
      case 'hesitate': {
        const bearing = angleOf(sub(actor.agent!.lastPerceived!, actor.body.pos));
        actor.agent!.headYawTarget = bearing - angleOf(actor.facing);
        turnActorHeadLook(actor, actor.type, scratch.dt, actor.agent!.headYawTarget);
        return;
      }
      case 'idle':
        this.selectIdleIntent();
        return;
      case 'stroll':
        this.selectStrollIntent();
        return;
      case 'search':
        this.selectSearchIntent();
        return;
      default:
        this.selectTravelIntent();
    }
  }

  private selectIdleIntent(): void {
    const { actor, dt } = this.tickScratch;
    actor.agent!.modeTimer -= dt;
    this.tickLookAround(actor, dt);
    if (actor.agent!.modeTimer <= 0) {
      this.beginStroll(actor);
    }
  }

  private selectStrollIntent(): void {
    const scratch = this.tickScratch;
    const { actor, type, dt, obstacleDirection } = scratch;
    actor.agent!.modeTimer -= dt;
    scratch.direction = obstacleDirection ?? actor.agent!.strollHeading;
    scratch.aimDirection = scratch.direction;
    scratch.desiredSpeed =
      obstacleDirection || actor.agent!.modeTimer > 0 ? this.walking.walkingSpeed(actor, 'wander') : 0;
    scratch.direction = steer(actor, scratch.direction, (type.motion.bodyTurnDegreesPerSimSecond * Math.PI * dt) / 180);
    turnActorHeadLook(actor, type, dt, 0);
  }

  private selectSearchIntent(): void {
    const scratch = this.tickScratch;
    const { actor, type, dt, obstacleDirection, pos } = scratch;
    actor.agent!.searchTimer -= dt;
    if (actor.agent!.searchTimer <= 0) {
      spendActiveLight(actor.agent!, scratch.time);
      this.setMode(actor, 'return');
      actor.agent!.searchAnchor = undefined;
      actor.agent!.searchStrolling = false;
      scratch.target = actor.agent!.home;
      scratch.direction = obstacleDirection ?? unit([scratch.target[0] - pos[0], 0, scratch.target[2] - pos[2]]);
      scratch.aimDirection = scratch.direction;
      scratch.direction = steer(
        actor,
        scratch.direction,
        (type.motion.bodyTurnDegreesPerSimSecond * Math.PI * dt) / 180,
      );
      scratch.desiredSpeed = this.walking.walkingSpeed(actor, 'wander');
    } else if (actor.agent!.searchStrolling) {
      actor.agent!.modeTimer -= dt;
      if (actor.agent!.modeTimer <= 0) {
        actor.agent!.searchStrolling = false;
        actor.agent!.modeTimer = inRange(scratch.rng, type.agent!.wander.idleSimSeconds);
        this.tickLookAround(actor, dt);
      } else {
        scratch.direction = obstacleDirection ?? actor.agent!.searchHeading;
        scratch.aimDirection = scratch.direction;
        scratch.desiredSpeed = this.walking.walkingSpeed(actor, 'wander');
        scratch.direction = steer(
          actor,
          scratch.direction,
          (type.motion.bodyTurnDegreesPerSimSecond * Math.PI * dt) / 180,
        );
        turnActorHeadLook(actor, type, dt, 0);
      }
    } else {
      actor.agent!.modeTimer -= dt;
      this.tickLookAround(actor, dt);
      if (actor.agent!.modeTimer <= 0) {
        this.beginSearchStroll(actor);
      }
    }
  }

  /** Sets where a member travels to, and says whether that is its prey. */
  private aimTravel(): boolean {
    const scratch = this.tickScratch;
    const { actor, player } = scratch;
    const { mode } = actor.agent!;
    if (mode === 'chase') {
      scratch.target = player.pos;
    } else if (mode === 'investigate') {
      scratch.target = actor.agent!.lastPerceived ?? actor.agent!.home;
    }
    scratch.seeking = mode === 'chase' || mode === 'investigate';
    const goal = scratch.seeking ? this.goesFor(actor, player) : undefined;
    // A besieged leg comes before whatever else the member saw or heard.
    if (goal?.siege) {
      scratch.target = goal.pos;
    }
    return mode === 'chase' && !goal?.siege;
  }

  private selectTravelIntent(): void {
    const scratch = this.tickScratch;
    const { actor, type, blockSize, pos, obstacleDirection, dt } = scratch;
    const afterPrey = this.aimTravel();
    scratch.metresToTarget = horizontalDistance(scratch.target, pos) * blockSize;
    scratch.returnArrived = actor.agent!.mode === 'return' && scratch.metresToTarget < 0.4;
    scratch.inReach = afterPrey && reachableActorMoves(actor, pos, scratch.target, this.options).length > 0;
    const toward = unit([scratch.target[0] - pos[0], 0, scratch.target[2] - pos[2]]);
    scratch.direction = obstacleDirection ?? toward;
    const struck = this.strikingPlace();
    if (struck) {
      // A member that came within reach sideways must not hold with its back to what it strikes.
      turnActorBodyLook(actor, type, dt, angleOf(unit([struck.pos[0] - pos[0], 0, struck.pos[2] - pos[2]])));
    }
    scratch.moving = !struck && this.travels();
    this.holdSpitGround(scratch, toward, afterPrey);
    if (scratch.moving) {
      scratch.aimDirection = scratch.direction;
      if (scratch.seeking) {
        const motion = stepChaseMotion(actor, dt, actor.agent!.behaviorRng);
        scratch.direction = headingAt(angleOf(scratch.direction) + motion.sway);
        scratch.desiredSpeed = this.walking.walkingSpeed(actor, 'chase') * motion.speedFactor;
      } else if (!scratch.returnArrived) {
        scratch.desiredSpeed = this.walking.walkingSpeed(actor, 'wander');
      }
      const turnRadians = (type.motion.bodyTurnDegreesPerSimSecond * Math.PI * dt) / 180;
      scratch.direction = steer(actor, scratch.direction, turnRadians, toward);
    } else {
      scratch.direction = [0, 0, 0];
    }
    turnActorHeadLook(actor, type, dt, 0);
  }

  limitSearchStroll(scratch: ActorTickScratch, actor: Actor, type: Actor['type'], dt: number): void {
    if (actor.agent!.mode !== 'search' || !actor.agent!.searchStrolling || !actor.agent!.searchAnchor) {
      return;
    }
    const radius = horizontalDistance(scratch.pos, actor.agent!.searchAnchor) * scratch.blockSize;
    const away = unit([
      scratch.pos[0] - actor.agent!.searchAnchor[0],
      0,
      scratch.pos[2] - actor.agent!.searchAnchor[2],
    ]);
    const outward = scratch.direction[0] * away[0] + scratch.direction[2] * away[2];
    if (outward > 0) {
      const remaining = Math.max(0, type.agent!.hearingModel.searchRadiusMetres - radius);
      limitActorHorizontalSpeed(actor, remaining / (dt * outward));
    }
  }

  applyObstacleSlide(): void {
    const scratch = this.tickScratch;
    const { actor, aimDirection, wanderingAtTickStart } = scratch;
    if (!wanderingAtTickStart && actor.obstacleContact && actor.agent!.obstacleSlideSide !== 0 && aimDirection) {
      scratch.direction = headingAt(angleOf(aimDirection) + (actor.agent!.obstacleSlideSide * Math.PI) / 2);
    }
  }

  private startObstacleWander(): void {
    const scratch = this.tickScratch;
    const { actor, sees, wanderingAtTickStart, obstacleContact, wasObstacleContact, aimDirection, rng } = scratch;
    if (
      !(sees || wanderingAtTickStart || this.agentHorde.attackedBy(actor, scratch.player.soundSources)) &&
      obstacleContact &&
      !wasObstacleContact &&
      aimDirection &&
      rng.chance(actor.type.agent!.wander.obstacleWanderChance)
    ) {
      const headings = openWanderHeadings({
        body: actor.body,
        intent: aimDirection,
        isSolid: scratch.probeSolid,
        physics: probePhysics(this.options.physics, scratch),
        blockSize: scratch.blockSize,
      });
      if (headings.length > 0) {
        actor.agent!.obstacleWanderHeading = headings[rng.int(0, headings.length - 1)]!;
        actor.agent!.obstacleWanderRemaining = actor.type.agent!.wander.obstacleWanderDistanceMetres;
      }
    }
  }

  private updateObstacleSlideSide(openSide: (aim: Vec3) => -1 | 1 | undefined): void {
    const scratch = this.tickScratch;
    const { actor, obstacleContact, wasObstacleContact, aimDirection, jumpAttempted, travelled, rng } = scratch;
    if (!obstacleContact) {
      if (actor.agent!.obstacleSlideSide !== 0) {
        actor.agent!.obstacleSlideSide = 0;
      }
    } else if (!wasObstacleContact && aimDirection && !jumpAttempted) {
      const side = rng.int(0, 1) === 0 ? -1 : 1;
      actor.agent!.obstacleSlideSide = openSide(aimDirection) ?? side;
    } else if (actor.agent!.obstacleSlideSide !== 0 && !jumpAttempted && travelled < 0.0001) {
      actor.agent!.obstacleSlideSide = actor.agent!.obstacleSlideSide === -1 ? 1 : -1;
    }
  }

  updateObstacleContact(openSide: (aim: Vec3) => -1 | 1 | undefined, bodyAhead: (aim: Vec3) => Body): void {
    const scratch = this.tickScratch;
    const { actor, obstacleContact, travelled, wanderingAtTickStart } = scratch;
    scratch.wasObstacleContact = actor.obstacleContact;
    if (wanderingAtTickStart) {
      if (obstacleContact) {
        actor.agent!.obstacleWanderRemaining = 0;
        actor.agent!.obstacleWanderHeading = undefined;
      } else {
        actor.agent!.obstacleWanderRemaining = Math.max(0, actor.agent!.obstacleWanderRemaining - travelled);
        if (actor.agent!.obstacleWanderRemaining === 0) {
          actor.agent!.obstacleWanderHeading = undefined;
        }
      }
    }
    this.updateObstacleSlideSide(openSide);
    this.startObstacleWander();
    setActorObstacleContact(actor, obstacleContact);
    this.bashObstacle(bodyAhead);
  }

  private obstacleBashInterval(actor: Actor): number | null {
    if (this.agentHorde.wanderHome(actor)) {
      return null;
    }
    const hordeMode = this.agentHorde.hordeMode(actor);
    let rule: 'chase' | 'noise' | 'release' | 'investigate' = 'investigate';
    if (actor.agent!.mode === 'chase') {
      rule = 'chase';
    } else if (hordeMode === 'release') {
      rule = 'release';
    } else if (hordeMode !== undefined && hordeMode !== 'light') {
      rule = 'noise';
    }
    const interval = actor.type.agent!.obstacleBashIntervalSimSeconds[rule];
    return interval !== null && interval > 0 && actor.agent!.obstacleBashWait > 0 ? null : interval;
  }

  /**
   * Passable clutter does not warrant destruction; a landed blow commits the actor instead of sliding it away.
   * Probes walk a body ahead, so asking for a bashable piece first avoids that cost at bare terrain (#1957).
   * Probe throttling must not change blow urgency; obstruction changes invalidate only the probe's wait.
   * See `packages/deadvox/DESIGN.md`, "Senses and AI"; and
   * `packages/engine/src/core/actorSystem.ts`, `ActorSystem.syncObstructionChanges`.
   */
  private bashObstacle(bodyAhead: (aim: Vec3) => Body): void {
    const scratch = this.tickScratch;
    const { actor, type, obstacleContact, aimDirection, player } = scratch;
    const { bashObstacle, bashableAhead } = this.options;
    if (
      type.bashStrike === undefined ||
      (actor.agent!.mode !== 'chase' && actor.agent!.mode !== 'investigate') ||
      actor.attackWait > 0 ||
      actor.attackWindup > 0 ||
      this.strikeAttacked(this.goesFor(actor, player))
    ) {
      return;
    }
    if (!(bashObstacle && bashableAhead && obstacleContact && aimDirection)) {
      return;
    }
    const interval = this.obstacleBashInterval(actor);
    if (interval === null) {
      return;
    }
    const ahead = bodyAhead(aimDirection);
    if (!bashableAhead(ahead)) {
      return;
    }
    const around = {
      body: actor.body,
      intent: aimDirection,
      isSolid: scratch.probeSolid,
      physics: probePhysics(this.options.physics, scratch),
      blockSize: scratch.blockSize,
    };
    if (actor.agent!.wayAroundProbeWait <= 0) {
      this.wayAroundProbes += 1;
      actor.agent!.wayAroundProbeWait = type.agent!.wander.wayAroundProbeIntervalSimSeconds;
      if (hasWayAround(around, type.agent!.wander.wayAroundReachMetres, type.agent!.wander.wayAroundMinGainFraction)) {
        return;
      }
    } else if (actor.agent!.obstacleWanderRemaining > 0 || actor.agent!.obstacleSlideSide !== 0) {
      // Still working a way past that a probe found: the wait must not turn a piece the actor can walk around
      // into a target. A committed actor (slide and wander cleared by the blow that landed) is not held here.
      return;
    }
    const strike = resolveBodyStrike(this.options, type.bashStrike, actor);
    const landed = bashObstacle(ahead, { strength: strike.impulse, kind: strike.kind }, actor.body);
    if (landed) {
      this.commitBlow(landed, interval);
    }
  }

  /**
   * A member within reach of what its group attacks strikes it, once it faces it, as urgently as it would prey. No way
   * past is looked for, since the piece is the target and not something in the way. True when the blow landed.
   */
  private strikeAttacked(target: StrikeTarget | undefined): boolean {
    const { actor, type } = this.tickScratch;
    const interval = type.agent!.obstacleBashIntervalSimSeconds.chase;
    if (
      !(target && this.canStrike(target) && this.faces(target)) ||
      interval === null ||
      (interval > 0 && actor.agent!.obstacleBashWait > 0)
    ) {
      return false;
    }
    const strike = resolveBodyStrike(this.options, type.bashStrike!, actor);
    const blow: Blow = { strength: strike.impulse, kind: strike.kind };
    const { min } = target.attack!;
    const landed = target.siege
      ? this.options.strikeLeg?.(min, blow, this.crowdAt(target.attack!))
      : this.options.strikePiece?.(min, blow, actor.body);
    if (!landed) {
      return false;
    }
    this.commitBlow(landed, interval);
    return true;
  }

  /** The blows of every loaded member of a besieging horde that stands within strike reach of a leg's cell. */
  private crowdAt(cell: NonNullable<StrikeTarget['attack']>): Blow[] {
    const reach = STRIKE_REACH_METRES / this.tickScratch.blockSize;
    const blows: Blow[] = [];
    for (const actor of this.agentHorde.besiegers()) {
      const { bashStrike } = actor.type;
      const acts = actor.tier !== 'unloaded' && !actor.incapacitated && !actor.body.buried;
      if (acts && bashStrike !== undefined && withinReach(actor.body, cell, reach)) {
        const strike = resolveBodyStrike(this.options, bashStrike, actor);
        blows.push({ strength: strike.impulse, kind: strike.kind });
      }
    }
    return blows;
  }

  /**
   * What a member goes to strike with its horde: the source that provokes it, or the besieged leg unless it can strike
   * the prey itself from where it stands.
   */
  private goesFor(actor: Actor, player: PlayerSense): StrikeTarget | undefined {
    const target = this.agentHorde.attackedBy(actor, player.soundSources);
    return target?.siege && this.canReachPrey(actor, player) ? undefined : target;
  }

  private canReachPrey(actor: Actor, player: PlayerSense): boolean {
    if (actor.agent!.mode !== 'chase') {
      return false;
    }
    const band = actor.type.acidSpit?.rangeBand;
    const metres = horizontalDistance(actor.body.pos, player.pos) * this.options.blockSize;
    return (
      (band !== undefined && metres >= band.nearMetres && metres <= band.farMetres) ||
      reachableActorMoves(actor, actor.body.pos, player.pos, this.options).length > 0
    );
  }

  private travels(): boolean {
    const { seeking, inReach, returnArrived, metresToTarget } = this.tickScratch;
    return seeking ? !inReach : returnArrived || metresToTarget > 0.25;
  }

  /** What a member holds still to strike, instead of sliding off along it: its group's target, once within reach. */
  private strikingPlace(): StrikeTarget | undefined {
    const { actor, player } = this.tickScratch;
    const { mode } = actor.agent!;
    const target = mode === 'investigate' || mode === 'chase' ? this.goesFor(actor, player) : undefined;
    return target && this.canStrike(target) ? target : undefined;
  }

  /** Whether a member stands where its bash strike reaches an attacked source. */
  private canStrike(source: StrikeTarget): boolean {
    const { actor, type, blockSize } = this.tickScratch;
    return type.bashStrike !== undefined && withinReach(actor.body, source.attack!, STRIKE_REACH_METRES / blockSize);
  }

  /**
   * A blow is thrown along the facing, so it lands only where the line a member faces along meets what is struck.
   * Turning toward the source's middle always gets there.
   */
  private faces(source: StrikeTarget): boolean {
    const { body, facing } = this.tickScratch.actor;
    const { min, max } = source.attack!;
    const level: Vec3 = [body.pos[0], (min[1] + max[1]) / 2, body.pos[2]];
    return rayBox(source.attack!, level, [facing[0], 0, facing[2]], Number.POSITIVE_INFINITY) !== undefined;
  }

  private commitBlow(landed: ObstacleBlow, interval: number): void {
    const { id, actor, type } = this.tickScratch;
    if (landed.harm) {
      this.queueHarm(id, landed.harm);
    }
    actor.agent!.bashResisted = landed.outcome === 'resisted' && !landed.shoved;
    actor.agent!.obstacleBashWait = interval;
    setActorAttackWait(actor, type.attack!.cooldownSimSeconds);
    actor.agent!.obstacleSlideSide = 0;
    actor.agent!.obstacleWanderHeading = undefined;
    actor.agent!.obstacleWanderRemaining = 0;
  }

  /** How many way-past probes every held-up actor has run, so a debug readout or test can count their rate (#1957). */
  wayAroundProbeCount(): number {
    return this.wayAroundProbes;
  }

  private wayAroundProbes = 0;

  updateMovementDecisionAfterStep(scratch: ActorTickScratch) {
    const { stroll, actor, dt, travelled } = scratch;

    if (stroll && actor.agent!.mode === 'stroll' && actor.horizontalSpeed > 0.01) {
      const requested = actor.horizontalSpeed * dt;
      if (travelled + 1e-4 < requested * 0.1) {
        this.beginIdle(actor);
      }
    }
    if (stroll && actor.agent!.mode === 'stroll' && actor.agent!.modeTimer <= 0 && actor.horizontalSpeed <= 0.01) {
      this.beginIdle(actor);
    }
    if (actor.agent!.mode === 'search' && actor.agent!.searchStrolling && actor.horizontalSpeed > 0.01) {
      const requested = actor.horizontalSpeed * dt;
      if (travelled + 1e-4 < requested * 0.1) {
        actor.agent!.searchStrolling = false;
        actor.agent!.modeTimer = inRange(scratch.rng, actor.type.agent!.wander.idleSimSeconds);
      }
    }
  }

  startActorAttack(actor: Actor, type: Actor['type'], pos: Vec3, player: PlayerSense): void {
    if (
      actor.agent!.mode === 'chase' &&
      actor.staggerSimSeconds <= 0 &&
      actor.attackWait <= 0 &&
      actor.spitWindup <= 0 &&
      canStartBodyAttack(actor, this.options.actorFigureFiles) &&
      reachableActorMoves(actor, pos, player.pos, this.options).length > 0
    ) {
      this.options.onSound?.(type.sounds.attack, copy(pos), actor);
      setActorAttackWindup(actor, type.attack!.windupSimSeconds);
      setActorAttackWait(actor, type.attack!.cooldownSimSeconds);
    }
  }

  /** Where a distant member heads, if it heads anywhere. */
  private backgroundTarget(actor: Actor, player: PlayerSense): Vec3 | undefined {
    const { mode, lastPerceived } = actor.agent!;
    if (mode === 'idle' || mode === 'stroll') {
      return;
    }
    // A besieged leg, which the group's target already is, comes before prey out of the member's reach.
    if (mode === 'chase' && !this.goesFor(actor, player)?.siege) {
      return player.pos;
    }
    return mode === 'hesitate' ? undefined : (this.agentHorde.hordeTarget(actor, player.soundSources) ?? lastPerceived);
  }

  /** The distant tier's whole walking and striking decision; it strikes with the active tier's blow and waits. */
  backgroundIntent(scratch: ActorTickScratch): { direction: Vec3; speed: number } {
    const { actor, player, blockSize, dt } = scratch;
    const struck = this.strikingPlace();
    if (struck) {
      this.holdBackgroundStrike(actor, struck);
      return { direction: [0, 0, 0], speed: 0 };
    }
    scratch.sees = actor.agent!.mode === 'chase';
    // A walk to an engine ends out here as it does near the player: it goes on for as long as the engine runs.
    if (actor.agent!.engine) {
      this.checkInvestigationArrival();
    }
    const target = this.backgroundTarget(actor, player);
    let direction: Vec3;
    let speed: number;
    if (target) {
      const offset = sub(target, actor.body.pos);
      const distance = Math.hypot(offset[0], offset[2]) * blockSize;
      direction = distance > 0.5 ? unit([offset[0], 0, offset[2]]) : [0, 0, 0];
      speed =
        distance > 0.5
          ? Math.min(
              this.walking.walkingSpeed(actor, 'chase'),
              actor.type.agent!.speed.backgroundStepMetres / dt,
              distance / dt,
            )
          : 0;
      if (direction[0] !== 0 || direction[2] !== 0) {
        faceActorDirection(actor, direction);
      }
    } else {
      this.selectMovementIntent();
      const { direction: movementDirection, desiredSpeed } = scratch;
      direction = movementDirection;
      speed = desiredSpeed;
    }
    return { direction, speed };
  }

  private holdBackgroundStrike(actor: Actor, struck: StrikeTarget): void {
    const direction = unit([struck.pos[0] - actor.body.pos[0], 0, struck.pos[2] - actor.body.pos[2]]);
    faceActorDirection(actor, direction);
    if (actor.attackWait <= 0) {
      this.strikeAttacked(struck);
    }
  }

  finishBackgroundStroll(actor: Actor): void {
    if (actor.agent!.mode === 'stroll' && actor.agent!.modeTimer <= 0 && actor.horizontalSpeed <= 0.01) {
      this.beginIdle(actor);
    }
  }
  finishMovementDecision(): void {
    const { actor, returnArrived } = this.tickScratch;
    if (actor.agent!.mode === 'return' && returnArrived && actor.horizontalSpeed <= 0.01) {
      this.beginIdle(actor);
    }
  }
}

const OBSTACLE_PROBE_DISTANCE_METRES = 0.75;
const OBSTACLE_PROBE_SPEED = 4;
const OBSTACLE_WANDER_ANGLES = [
  Math.PI / 4,
  -Math.PI / 4,
  Math.PI / 2,
  -Math.PI / 2,
  (3 * Math.PI) / 4,
  (-3 * Math.PI) / 4,
  Math.PI,
] as const;
/** The slanted headings that still gain ground toward an intent, which an actor held up tries to get past a piece. */
const OBSTACLE_BYPASS_ANGLES = [Math.PI / 4, -Math.PI / 4] as const;
const WAY_AROUND_STEPS = 8;
/** The physics a look along an actor's way moves by: its own step, against what its movement meets. */
const probePhysics = (physics: PhysicsParams, { probeVehicles }: ActorTickScratch): PhysicsParams => ({
  ...physics,
  stepHeight: physics.stepHeight + CONTACT_SKIN * 2,
  vehicles: probeVehicles,
});

interface ObstacleProbe {
  body: Body;
  intent: Vec3;
  isSolid: SolidAt;
  physics: PhysicsParams;
  blockSize: number;
}
/**
 * Where a body stands after walking `distanceMetres` along a heading, sliding along whatever blocks it. A contact
 * zeroes the blocked axis' speed, so a probe that must get past an edge asks for the heading again each of `steps`.
 */
const probeHeading = (
  { body, isSolid, physics, blockSize }: ObstacleProbe,
  heading: Vec3,
  distanceMetres: number,
  steps = 1,
): Vec3 => {
  const probe: Body = { ...body, pos: copy(body.pos), vel: [0, 0, 0] };
  for (let step = 0; step < steps; step++) {
    probe.vel = [(heading[0] * OBSTACLE_PROBE_SPEED) / blockSize, 0, (heading[2] * OBSTACLE_PROBE_SPEED) / blockSize];
    stepBody(probe, distanceMetres / OBSTACLE_PROBE_SPEED / steps, isSolid, physics);
  }
  return probe.pos;
};
const openWanderHeadings = (probe: ObstacleProbe): Vec3[] =>
  OBSTACLE_WANDER_ANGLES.map((offset) => headingAt(angleOf(probe.intent) + offset)).filter((heading) => {
    const end = probeHeading(probe, heading, OBSTACLE_PROBE_DISTANCE_METRES);
    const { pos } = probe.body;
    const progress = ((end[0] - pos[0]) * heading[0] + (end[2] - pos[2]) * heading[2]) * probe.blockSize;
    return progress >= OBSTACLE_PROBE_DISTANCE_METRES * 0.5;
  });
/**
 * Whether a body held up along its intent can walk past what holds it: within `reachMetres`, a slanted heading still
 * gains at least `minGainFraction` of the ground toward the intent that a clear one would. A wall slides the probe
 * along itself and gains none, so a piece in a doorway or a narrow gap has no way around, and clutter in the open has.
 */
const hasWayAround = (probe: ObstacleProbe, reachMetres: number, minGainFraction: number): boolean =>
  OBSTACLE_BYPASS_ANGLES.some((offset) => {
    const end = probeHeading(probe, headingAt(angleOf(probe.intent) + offset), reachMetres, WAY_AROUND_STEPS);
    const { pos } = probe.body;
    const gained = ((end[0] - pos[0]) * probe.intent[0] + (end[2] - pos[2]) * probe.intent[2]) * probe.blockSize;
    return gained >= reachMetres * Math.cos(offset) * minGainFraction;
  });
