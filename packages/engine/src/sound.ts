export { type DropReceiverContext, pileDropSound } from './core/dropSounds.ts';
export { foliageRustle, initialRustleClock } from './core/foliageRustle.ts';
export {
  advanceFootsteps,
  BLOCK_FOOTSTEP_FAMILY,
  footstepEventAt,
  initialFootstepClock,
  isHardLanding,
} from './core/footsteps.ts';
export { MAX_ENGINE_BODY_RESONANCES } from './core/schema/vehicleVoices.ts';
export type { SoundEventId, SoundId } from './core/soundEvents.ts';
export { soundOcclusion } from './core/soundOcclusion.ts';
export type { SoundEmission } from './core/soundPicker.ts';
export { type SoundEmissionMeta, SoundPicker } from './core/soundPicker.ts';
export { renderSoundRecipe, soundRecipeFor, soundVariantKey } from './core/soundSynth.ts';
export {
  type EngineParams,
  type EngineSoundState,
  type TyreParams,
  type VehicleSoundState,
  type VehicleVoiceParams,
  type VehicleVoices,
  vehicleVoiceParams,
  voicesOfParts,
  type WheelSoundState,
} from './core/vehicleSound.ts';
export {
  caseLandingCue,
  createRefusalPresenter,
  type HeartbeatTarget,
  type HeartbeatTuning,
  handlingMoveCompleteCue,
  handlingMoveStartCue,
  heartbeatForStamina,
  playerHeartbeat,
} from './game/audioPresentation.ts';
export { type Audibility, type HeardSound, Hearing } from './game/hearing.ts';
export { VoiceCaps } from './game/voiceCaps.ts';
