import type { Vec3 } from './coords.ts';
import type { DayPhase } from './dayPhase.ts';
import type { GlassPulse } from './glassHearing.ts';
import type { Body } from './physics.ts';
import type { PlayerStance } from './playerStance.ts';
import type { Rng } from './random.ts';
import type { RayAt, SolidAt } from './raycast.ts';
import type { ActorDef, SenseDef } from './schema.ts';

export type PlayerMovement = 'walking' | 'jogging' | 'sprinting' | 'still';
/** Where a sound is and how far it carries for an actor of hearing 1. */
export interface SoundSource {
  pos: Vec3;
  radiusMetres: number;
  /** The cells of the thing sounding, which do not stand between it and a listener. */
  ownCell?: ((x: number, y: number, z: number) => boolean) | undefined;
}
export interface WorldNoise extends SoundSource {
  id: number;
  expiresAt: number;
}
/**
 * What the light owners report of one place. `unknown` is a place they do not cover in full, so it is never taken for
 * dark; a dark place names the body still standing there, which does not hide its own emitter.
 */
export type LightPlace =
  | { readonly kind: 'lit' }
  | { readonly kind: 'unknown' }
  | { readonly kind: 'dark'; readonly body?: LightBody | undefined };
/** The light owners' answer for a place, from one settled read of them; `heightMetres` is the emitter's height over it. */
export type LightPlaceQuery = (place: { readonly pos: Readonly<Vec3>; readonly heightMetres: number }) => LightPlace;
/** A sound heard on every tick while it is listed; `key` names it stably across ticks. */
export interface ContinuousSound extends SoundSource {
  key: string;
  /** Which run of the source this is: one that stopped and started again carries a new number. */
  start: number;
  /** The box, in blocks, of the piece making a sound that provokes an attack on it. */
  attack?: { readonly min: Vec3; readonly max: Vec3 } | undefined;
}
export interface PlayerSense {
  pos: Vec3;
  /** When present, the player's box: what actor attacks meet, and, unless `seated`, a solid box bodies move against. */
  body?: Body | undefined;
  /** The body rides a vehicle seat: it stands among no bodies and on no ground, so it obstructs nothing. */
  seated?: boolean | undefined;
  /** Direction the player faces, in the x/z plane. */
  facing: Vec3;
  movement: PlayerMovement;
  stance?: PlayerStance | undefined;
  stanceScales?: { sightRangeScale: number };
  hearingRangeFactors?: { walk: number; jog: number; sprint: number };
  lit: boolean;
  lightSeenFrom: number;
  /** Also the height of the light the player carries. */
  eyeHeightMetres: number;
  /** The chest the player's stance holds above the feet (`stanceChests`); look never moves it, so aim at it stays put. */
  chestHeightMetres: number;
  /** Direct sunlight at the player's position; omitted by isolated perception fixtures. */
  sunlit?: boolean | undefined;
  lightSources?: readonly SensedLightSource[] | undefined;
  /** Omitted by isolated perception fixtures, where no place is known to be dark. */
  lightPlace?: LightPlaceQuery | undefined;
  /** World sounds the session lets actors hear, beside the player's noises. */
  soundSources?: readonly ContinuousSound[] | undefined;
  noises?: readonly WorldNoise[] | undefined;
  glassPulses?: readonly GlassPulse[] | undefined;
}
interface LightBody {
  readonly min: Vec3;
  readonly max: Vec3;
}
export interface SensedLightSource {
  pos: Vec3;
  seenFrom: number;
  heightMetres: number;
  /** Direct sunlight at the source; omitted by isolated perception fixtures. */
  sunlit?: boolean | undefined;
  /** Player-carried light uses the darkness gate; independent sources use lure tuning. */
  carried: boolean;
  /** A powered fixture's run, as `ContinuousSound.start`; a light without one is new only where it was not before. */
  start?: number | undefined;
  /** The fixture's own body, whose cells never stop the sense ray to its emitter. */
  body?: LightBody | undefined;
}
export interface PerceptionInput {
  def: ActorDef;
  from: Vec3;
  facing: Vec3;
  player: PlayerSense;
  dayPhase: DayPhase;
  sightBlend: number;
  blockSize: number;
  /** What stops sight, slopes included. */
  isSolid: RayAt;
  isSunExposedAt?: ((position: Vec3) => boolean) | undefined;
  tuning: SenseDef;
}
export interface HearingInput {
  def: ActorDef;
  from: Vec3;
  player: PlayerSense;
  blockSize: number;
  isSolid: SolidAt;
  rng: Rng;
  tuning: SenseDef;
}
export type HearingTier = 'near' | 'far';
export interface SoundHearing {
  tier: HearingTier;
  distanceMetres: number;
}
export interface HeardNoise {
  tier: HearingTier;
  target: Vec3;
}
