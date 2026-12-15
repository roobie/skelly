import type { EngineParams } from '@skelly/engine/sound';
import type { EngineTargets } from './engineModel.ts';

/** What the engine synth sends its processor: the voice once, then the targets, and a last call to stop. */
export type EngineMessage =
  | { readonly type: 'configure'; readonly voice: EngineParams['voice'] }
  | { readonly type: 'aim'; readonly targets: EngineTargets; readonly first: boolean }
  | { readonly type: 'stop' };

export const ENGINE_PROCESSOR = 'engine';
