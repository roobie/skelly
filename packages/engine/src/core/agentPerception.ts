import { type HorizontalFootprint, headingAt, onTerrainFloor, sub, type TerrainFloorAt, unit } from './actorMotion.ts';
import type {
  HeardNoise,
  HearingInput,
  HearingTier,
  LightPlaceQuery,
  PerceptionInput,
  PlayerMovement,
  SensedLightSource,
  SoundHearing,
  SoundSource,
  WorldNoise,
} from './actorSense.ts';
import { copy } from './actorState.ts';
import type { ActorDef } from './content.ts';
import type { Vec3 } from './coords.ts';
import type { DayPhase } from './dayPhase.ts';
import { type GlassMemory, type GlassPulse, heardGlass } from './glassHearing.ts';
import { reaches } from './illumination.ts';
import { type LightSpot, lightSpotOf } from './lightMemory.ts';
import { lightSenseRangeScale, lightSkyPoint } from './lights.ts';
import { liveNoises, surestNoise } from './noise.ts';
import type { PlayerStance } from './playerStance.ts';
import type { Rng } from './random.ts';
import { raycast, type SolidAt } from './raycast.ts';
import type { SenseDef } from './schema.ts';
import { soundOcclusion } from './soundOcclusion.ts';

/** A lowered stance's tuning, or undefined standing. */
export const loweredStanceTuning = <T>(tuning: { crouch: T; prone: T }, stance: PlayerStance | undefined) => {
  switch (stance) {
    case 'crouching':
      return tuning.crouch;
    case 'prone':
      return tuning.prone;
    default:
      return;
  }
};

const hearingRange = (actor: ActorDef, movement: PlayerMovement): number => {
  if (movement === 'sprinting') {
    return actor.agent!.hearingRange.sprint * actor.agent!.hearing;
  }
  if (movement === 'jogging') {
    return actor.agent!.hearingRange.jog * actor.agent!.hearing;
  }
  if (movement === 'walking') {
    return actor.agent!.hearingRange.walk * actor.agent!.hearing;
  }
  return 0;
};

export const hearingTier = ({
  def: actor,
  from,
  player,
  blockSize,
  isSolid,
  tuning,
}: Omit<HearingInput, 'rng'>): HearingTier | undefined => {
  const factors = player.hearingRangeFactors;
  const range = factors
    ? actor.agent!.hearing *
      (actor.agent!.hearingRange.walk * factors.walk +
        actor.agent!.hearingRange.jog * factors.jog +
        actor.agent!.hearingRange.sprint * factors.sprint)
    : hearingRange(actor, player.movement) *
      (loweredStanceTuning(tuning, player.stance) ?? tuning.standing).hearingRangeScale;
  if (range <= 0) {
    return undefined;
  }
  const distance = Math.hypot(...sub(player.pos, from)) * blockSize;
  if (distance > range * actor.agent!.hearingModel.farMultiplier) {
    return undefined;
  }
  const earOffset = actor.earHeightMetres / blockSize;
  const origin: Vec3 = [from[0], from[1] + earOffset, from[2]];
  const source: Vec3 = [player.pos[0], player.pos[1] + earOffset, player.pos[2]];
  const wallScale = soundOcclusion({ listener: origin, source, isSolid, globalWall: tuning.wall }).occluded
    ? tuning.wall.hearingRangeScale
    : 1;
  const effectiveRange = range * wallScale;
  if (distance <= effectiveRange) {
    return 'near';
  }
  if (distance <= effectiveRange * actor.agent!.hearingModel.farMultiplier) {
    return 'far';
  }
  return undefined;
};

export const farBearingTarget = ({
  def: actor,
  from,
  source,
  blockSize,
  rng,
}: {
  def: ActorDef;
  from: Vec3;
  source: Vec3;
  blockSize: number;
  rng: Rng;
}): Vec3 => {
  const angle = Math.atan2(source[0] - from[0], source[2] - from[2]);
  const error = rng.range(
    -actor.agent!.hearingModel.bearingErrorRadians,
    actor.agent!.hearingModel.bearingErrorRadians,
  );
  const bearing = headingAt(angle + error);
  const distance = actor.agent!.hearingModel.investigationDistanceMetres / blockSize;
  return [from[0] + bearing[0] * distance, from[1], from[2] + bearing[2] * distance];
};

/** Returns an exact near-noise position or a seeded, uncertain far bearing. */
export const hearPlayer = (input: HearingInput): HeardNoise | undefined => {
  const tier = hearingTier(input);
  if (!tier) {
    return undefined;
  }
  return {
    tier,
    target: tier === 'near' ? copy(input.player.pos) : farBearingTarget({ ...input, source: input.player.pos }),
  };
};

export interface SoundInput {
  def: ActorDef;
  from: Vec3;
  source: SoundSource;
  blockSize: number;
  isSolid: SolidAt;
  tuning: SenseDef;
}

/** Applies the shared coarse wall step and two-tier range model to a world sound. */
export const soundTier = ({
  def: actor,
  from,
  source,
  blockSize,
  isSolid,
  tuning,
}: SoundInput): SoundHearing | undefined => {
  const dx = source.pos[0] - from[0];
  const dy = source.pos[1] - from[1];
  const dz = source.pos[2] - from[2];
  const reachMetres = source.radiusMetres * actor.agent!.hearing * actor.agent!.hearingModel.farMultiplier;
  // Most sources are out of earshot of most listeners, which this finds without making anything.
  if ((dx * dx + dy * dy + dz * dz) * blockSize * blockSize > reachMetres * reachMetres) {
    return undefined;
  }
  const distanceMetres = Math.hypot(dx, dy, dz) * blockSize;
  const earOffset = actor.earHeightMetres / blockSize;
  const listener: Vec3 = [from[0], from[1] + earOffset, from[2]];
  const emitter: Vec3 = [source.pos[0], source.pos[1] + earOffset, source.pos[2]];
  const { ownCell } = source;
  const between: SolidAt = ownCell ? (x, y, z) => !ownCell(x, y, z) && isSolid(x, y, z) : isSolid;
  const wallScale = soundOcclusion({ listener, source: emitter, isSolid: between, globalWall: tuning.wall }).occluded
    ? tuning.wall.hearingRangeScale
    : 1;
  const hearingRadius = source.radiusMetres * actor.agent!.hearing * wallScale;
  if (distanceMetres <= hearingRadius) {
    return { tier: 'near', distanceMetres };
  }
  if (distanceMetres <= hearingRadius * actor.agent!.hearingModel.farMultiplier) {
    return { tier: 'far', distanceMetres };
  }
  return undefined;
};

/** The exact position of a near sound, or a seeded, uncertain bearing toward a far one. */
export const heardTarget = ({
  def,
  from,
  source,
  tier,
  blockSize,
  rng,
}: {
  def: ActorDef;
  from: Vec3;
  source: SoundSource;
  tier: HearingTier;
  blockSize: number;
  rng: Rng;
}): Vec3 => (tier === 'near' ? copy(source.pos) : farBearingTarget({ def, from, source: source.pos, blockSize, rng }));

export const hearSound = (input: SoundInput & { rng: Rng }): HeardNoise | undefined => {
  const hearing = soundTier(input);
  return hearing ? { tier: hearing.tier, target: heardTarget({ ...input, tier: hearing.tier }) } : undefined;
};

const tierRank: Readonly<Record<HearingTier, number>> = { near: 0, far: 1 };

export const surerTier = (a: HearingTier, b: HearingTier): boolean => tierRank[a] < tierRank[b];

/** Ranks heard sounds so the surer one wins: near before far, then the nearer source. */
export const surerHearing = (a: SoundHearing, b: SoundHearing): number =>
  tierRank[a.tier] - tierRank[b.tier] || a.distanceMetres - b.distanceMetres;

export interface NoiseListening {
  def: ActorDef;
  from: Vec3;
  time: number;
  blockSize: number;
  isSolid: SolidAt;
  rng: Rng;
  tuning: SenseDef;
}

/**
 * Follows the surest of the new noises and glass pulses. A loud noise among the new ones keeps the listener from
 * hesitating even when a quieter one is followed, so the quieter one cannot hide it.
 */
export const hearPulses = (
  input: NoiseListening,
  { listener, memory }: { listener: number; memory: GlassMemory },
  pulses: readonly GlassPulse[] | undefined,
  noises: readonly WorldNoise[],
) => {
  if (noises.length === 0 && (pulses?.length ?? 0) === 0 && memory.places.length === 0) {
    return;
  }
  const hears = (source: SoundSource) => soundTier({ ...input, source });
  const noise = surestNoise(noises, { from: input.from, nowSimSeconds: input.time }, hears);
  let best: { source: WorldNoise; hearing: SoundHearing; glass: GlassPulse | undefined } | undefined = noise && {
    ...noise,
    glass: undefined,
  };
  for (const candidate of heardGlass(memory, pulses, { nowSimSeconds: input.time, listener }, hears)) {
    if (!best || surerHearing(candidate.hearing, best.hearing) < 0) {
      best = { ...candidate, glass: candidate.source };
    }
  }
  if (!best) {
    return;
  }
  const { tier } = best.hearing;
  const loudMetres = input.def.agent!.hearingModel.loudNoiseRadiusMetres;
  const loud =
    best.glass || best.source.radiusMetres >= loudMetres
      ? undefined
      : liveNoises(noises, input.time).find((other) => other.radiusMetres >= loudMetres && hears(other));
  return {
    tier,
    target: heardTarget({ ...input, source: best.source, tier }),
    radiusMetres: (loud ?? best.source).radiusMetres,
    glass: best.glass,
  };
};

export const seesPlayer = ({
  def: actor,
  from,
  facing,
  player,
  dayPhase,
  sightBlend,
  blockSize,
  isSolid,
  isSunExposedAt,
  tuning,
}: PerceptionInput): boolean => {
  const delta = sub(player.pos, from);
  const metres = Math.hypot(delta[0], delta[2]) * blockSize;
  const dir = unit(delta);
  const look = unit(facing);
  const dot = Math.max(-1, Math.min(1, look[0] * dir[0] + look[2] * dir[2]));
  const inCone = dot >= Math.cos((actor.agent!.sightCone * Math.PI) / 180);
  if (!inCone || metres <= 0) {
    return false;
  }
  let sightRange = actor.agent!.nightSight + (actor.agent!.sight - actor.agent!.nightSight) * sightBlend;
  const playerSunlit = player.sunlit ?? isSunExposedAt?.(player.pos) ?? dayPhase === 'day';
  const playerLightScale = lightSenseRangeScale('carried', playerSunlit, tuning.light);
  const lightSpotScale = actor.agent!.lightSightScale ?? 1;
  const maximumRange = Math.max(sightRange, player.lit ? player.lightSeenFrom * playerLightScale * lightSpotScale : 0);
  if (metres > maximumRange) {
    return false;
  }
  const rayOrigin: Vec3 = [from[0], from[1] + actor.eyeHeightMetres / blockSize, from[2]];
  const rayTarget: Vec3 = [player.pos[0], player.pos[1] + player.eyeHeightMetres / blockSize, player.pos[2]];
  const toTarget = sub(rayTarget, rayOrigin);
  const clear = raycast(rayOrigin, unit(toTarget), Math.hypot(...toTarget), isSolid) === undefined;
  if (player.lit && clear && playerLightScale > 0) {
    sightRange = Math.max(sightRange, player.lightSeenFrom * playerLightScale * lightSpotScale);
  } else {
    sightRange *= (player.stanceScales ?? loweredStanceTuning(tuning, player.stance) ?? tuning.standing)
      .sightRangeScale;
  }
  return clear && metres <= sightRange;
};

interface LightView {
  def: ActorDef;
  from: Vec3;
  facing: Vec3;
  dayPhase: DayPhase;
  blockSize: number;
  isOpaque: SolidAt;
  isSunExposedAt?: ((position: Vec3) => boolean) | undefined;
  tuning: SenseDef;
}

const canSeeLight = (
  { def: actor, from, facing, dayPhase, blockSize, isOpaque, isSunExposedAt, tuning }: LightView,
  source: SensedLightSource,
  nearerThan = Number.POSITIVE_INFINITY,
): number | undefined => {
  const delta = sub(source.pos, from);
  const distance = Math.hypot(delta[0], delta[2]) * blockSize;
  // Equal distances keep the earlier source; only a visible source tightens this bound.
  if (distance >= nearerThan) {
    return undefined;
  }
  const target: Vec3 = [source.pos[0], source.pos[1] + source.heightMetres / blockSize, source.pos[2]];
  const sunlit = source.sunlit ?? isSunExposedAt?.(lightSkyPoint(source, blockSize)) ?? dayPhase === 'day';
  const exposure = source.carried ? 'carried' : 'world';
  if (
    distance <= 0 ||
    distance >
      source.seenFrom * lightSenseRangeScale(exposure, sunlit, tuning.light) * (actor.agent!.lightSightScale ?? 1)
  ) {
    return undefined;
  }
  const look = unit(facing);
  const direction = unit(delta);
  const dot = Math.max(-1, Math.min(1, look[0] * direction[0] + look[2] * direction[2]));
  if (dot < Math.cos((actor.agent!.sightCone * Math.PI) / 180)) {
    return undefined;
  }
  const origin: Vec3 = [from[0], from[1] + actor.eyeHeightMetres / blockSize, from[2]];
  // The one wall check for light, so the sense and the picture agree on what a cover stops.
  return reaches(origin, target, isOpaque, source.body) ? distance : undefined;
};

/** A remembered spot is dark when the light test would see it lit from here and the light owners say nothing there is. */
export const seesSpotDark = (view: LightView, spot: LightSpot, lightPlace: LightPlaceQuery | undefined): boolean => {
  const place = lightPlace?.(spot);
  return place?.kind === 'dark' && canSeeLight(view, { ...spot, body: place.body }) !== undefined;
};

/** The nearest light in view that `skips` leaves eligible. */
export const visibleLightTarget = (
  view: LightView,
  sources: readonly SensedLightSource[] | undefined,
  skips: (pos: Vec3) => boolean,
): LightSpot | undefined => {
  let nearest: SensedLightSource | undefined;
  let nearestDistance = Number.POSITIVE_INFINITY;
  for (const source of sources ?? []) {
    if (skips(source.pos)) {
      continue;
    }
    const distance = canSeeLight(view, source, nearestDistance);
    if (distance !== undefined && distance < nearestDistance) {
      nearest = source;
      nearestDistance = distance;
    }
  }
  return nearest && lightSpotOf(nearest);
};

/** Returns true for sight or either audible tier, using metres for distances and angles; one block test stops both. */
export const perceivePlayer = (input: PerceptionInput & { isSolid: SolidAt }): boolean =>
  seesPlayer(input) || hearingTier(input) !== undefined;
export const sameInvestigationFloor = (
  a: Vec3,
  b: Vec3,
  terrainFloor: TerrainFloorAt | undefined,
  footprint: HorizontalFootprint,
): boolean =>
  Math.round(a[1]) === Math.round(b[1]) ||
  (terrainFloor !== undefined &&
    onTerrainFloor(a, terrainFloor, footprint) &&
    onTerrainFloor(b, terrainFloor, footprint));
