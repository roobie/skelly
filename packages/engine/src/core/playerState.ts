import type { LadderHoldState } from './ladders.ts';
import type { Body } from './physics.ts';
import type { PlayerStance } from './playerStance.ts';

export interface StanceTransitionState {
  from: PlayerStance;
  to: PlayerStance;
  progress: number;
  durationSimSeconds: number;
  pending: 'crouch' | 'prone' | null;
  phase: 'outbound' | 'returning' | 'stuck';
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
}
