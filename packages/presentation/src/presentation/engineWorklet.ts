// biome-ignore lint/correctness/noUnresolvedImports: Vite resolves the query and gives the bundled module's URL
import processorUrl from './engineProcessor.ts?worker&url';

const loaded = new WeakMap<BaseAudioContext, Promise<void>>();

/** Adds the engine's processor to `context` once; a context cannot add the same module twice. */
export const loadEngineProcessor = (context: BaseAudioContext): Promise<void> => {
  let found = loaded.get(context);
  if (!found) {
    found = context.audioWorklet.addModule(processorUrl);
    loaded.set(context, found);
  }
  return found;
};
