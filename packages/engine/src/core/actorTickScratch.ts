import type {
  ContinuousSound,
  HeardNoise,
  HearingInput,
  HearingTier,
  PerceptionInput,
  PlayerSense,
} from './actorSense.ts';
import type { Actor } from './actorState.ts';
import type { Vec3 } from './coords.ts';
import type { DayPhaseState } from './dayPhase.ts';
import type { EntityId } from './entities.ts';
import type { GlassOrigin } from './glassHearing.ts';
import type { LightSpot } from './lightMemory.ts';
import type { Rng } from './random.ts';
import type { RayAt, SolidAt } from './raycast.ts';
import type { ActorDef } from './schema.ts';
import type { VehicleSolids } from './vehicleSolids.ts';

// Phases share this scratch to avoid per-actor allocation; it lives apart from body primitives so their
// imports do not carry decision contracts. Write each per-actor field before its first read.
// `packages/deadvox/test/actorSystem.test.ts`, `noiseDoesNotLeakBetweenActorPasses`, guards the cross-pass case.

export interface ActorTickScratch {
  dt: number;
  time: number;
  player: PlayerSense;
  dayState: DayPhaseState;
  blockSize: number;
  isSolid: SolidAt;
  /**
   * What a look along the actor's way asks, as its movement does: terrain cells and vehicles' pieces, or for a body
   * with an exact shape the cells vehicles fill and no pieces.
   */
  probeSolid: SolidAt;
  probeVehicles: VehicleSolids | undefined;
  isOpaque: SolidAt;
  sightCells: RayAt;
  groundedAtTickStart: Map<Actor, boolean>;
  id: EntityId;
  actor: Actor;
  type: ActorDef;
  rng: Rng;
  pos: Vec3;
  perception: PerceptionInput;
  hearingInput: HearingInput;
  sees: boolean;
  lightTarget?: LightSpot | undefined;
  heard?: (HeardNoise & { radiusMetres: number; glass: GlassOrigin | undefined }) | undefined;
  tier?: HearingTier | undefined;
  /** The running engine heard on a step that listened for one. */
  engine?: { readonly source: ContinuousSound; readonly tier: HearingTier } | undefined;
  target: Vec3;
  direction: Vec3;
  aimDirection?: Vec3 | undefined;
  desiredSpeed: number;
  returnArrived: boolean;
  obstacleDirection?: Vec3 | undefined;
  stroll: boolean;
  wanderingAtTickStart: boolean;
  metresToTarget: number;
  seeking: boolean;
  inReach: boolean;
  moving: boolean;
  jumpAttempted: boolean;
  beforeStep: Vec3;
  travelled: number;
  wallAhead: boolean;
  dx: number;
  dz: number;
  forward: number;
  obstacleContact: boolean;
  wasObstacleContact: boolean;
  stepHeightMetres: number;
}
export const createActorTickScratch = (): ActorTickScratch => ({
  dt: 0,
  time: 0,
  player: undefined as unknown as PlayerSense,
  dayState: undefined as unknown as DayPhaseState,
  blockSize: 0,
  isSolid: undefined as unknown as SolidAt,
  probeSolid: undefined as unknown as SolidAt,
  probeVehicles: undefined,
  isOpaque: undefined as unknown as SolidAt,
  sightCells: undefined as unknown as RayAt,
  groundedAtTickStart: undefined as unknown as Map<Actor, boolean>,
  id: 0,
  actor: undefined as unknown as Actor,
  type: undefined as unknown as ActorDef,
  rng: undefined as unknown as Rng,
  pos: [0, 0, 0],
  perception: {} as PerceptionInput,
  hearingInput: {} as HearingInput,
  sees: false,
  lightTarget: undefined,
  heard: undefined,
  tier: undefined,
  engine: undefined,
  target: [0, 0, 0],
  direction: [0, 0, 0],
  aimDirection: undefined,
  desiredSpeed: 0,
  returnArrived: false,
  obstacleDirection: undefined,
  stroll: false,
  wanderingAtTickStart: false,
  metresToTarget: 0,
  seeking: false,
  inReach: false,
  moving: false,
  jumpAttempted: false,
  beforeStep: [0, 0, 0],
  travelled: 0,
  wallAhead: false,
  dx: 0,
  dz: 0,
  forward: 0,
  obstacleContact: false,
  wasObstacleContact: false,
  stepHeightMetres: 0,
});
