/** Vite bundles the processor's module and gives its URL; a glob is how the closure check allows a query import. */
const [processorUrl] = Object.values(
  import.meta.glob<string>('./engineProcessor.ts', { eager: true, query: '?worker&url', import: 'default' }),
);

const loaded = new WeakMap<BaseAudioContext, Promise<void>>();

/** Adds the engine's processor to `context` once; a context cannot add the same module twice. */
export const loadEngineProcessor = (context: BaseAudioContext): Promise<void> => {
  let found = loaded.get(context);
  if (!(found || processorUrl === undefined)) {
    found = context.audioWorklet.addModule(processorUrl);
    loaded.set(context, found);
  }
  return found ?? Promise.resolve();
};
