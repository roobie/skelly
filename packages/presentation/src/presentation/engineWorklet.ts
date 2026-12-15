/** Vite bundles the processor's module and gives its URL; a glob is how the closure check allows a query import. */
const [processorUrl] = Object.values(
  import.meta.glob<string>('./engineProcessor.ts', { eager: true, query: '?worker&url', import: 'default' }),
);

const loaded = new WeakMap<BaseAudioContext, Promise<boolean>>();

export const warnSilent = (reason: string, error?: unknown): void => {
  // biome-ignore lint/suspicious/noConsole: a silent engine must say why to a developer or a player on an odd origin.
  console.warn(`The engine voice is silent: ${reason}`, ...(error === undefined ? [] : [error]));
};

const addProcessor = async (context: BaseAudioContext): Promise<boolean> => {
  // A page served over plain http from a LAN address is not a secure context, and has no audio worklet.
  if (!(context.audioWorklet && processorUrl)) {
    warnSilent('this page has no audio worklet.');
    return false;
  }
  try {
    await context.audioWorklet.addModule(processorUrl);
    return true;
  } catch (error) {
    warnSilent('its audio worklet module did not load.', error);
    return false;
  }
};

/**
 * Adds the engine's processor to `context` once, since a context cannot add the same module twice. Settles with
 * whether the engine can sound; it never rejects, so a vehicle without an engine voice does not stop the game.
 */
export const loadEngineProcessor = (context: BaseAudioContext): Promise<boolean> => {
  let found = loaded.get(context);
  if (!found) {
    found = addProcessor(context);
    loaded.set(context, found);
  }
  return found;
};
