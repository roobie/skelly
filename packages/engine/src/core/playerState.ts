import type { DriverState } from './vehicleMotionPort.ts';
import type { LadderHoldState } from './ladders.ts';
import type { Body } from './physics.ts';
import type { PlayerStance } from './playerStance.ts';
import type { VehicleSeat } from './vehicleSeat.ts';

export interface StanceTransitionState {
  from: PlayerStance;
  to: PlayerStance;
  progress: number;
  durationSimSeconds: number;
  pending: 'crouch' | 'prone' | null;
  phase: 'outbound' | 'returning';
}

export interface PlayerState {
  body: Body;
  yaw: number;
  pitch: number;
  walk: boolean;
  stance: PlayerStance;
  stanceTransition: StanceTransitionState | null;
  sprinting: boolean;
  firearmReadyWalking: boolean;
  snipingAdsUid?: number | undefined;
  handlingPausedForKnockout: boolean;
  ladder: LadderHoldState | null;
  /** The vehicle seat the player sits in; null on foot. */
  seat: VehicleSeat | null;
  /** The driver's hands and feet; absent for a player who has never driven. */
  driver?: DriverState;
}
