import type { SaveSnapshot } from '@skelly/engine/save';
import { writeHash } from '../../src/hashState.ts';
import type { saveTestHandle } from '../../src/saveTestHandle.ts';

interface FixtureWindow extends Window {
  skellySaveTest?: ReturnType<typeof saveTestHandle>;
  skellyPlayTest?: {
    captureSnapshot: () => Readonly<SaveSnapshot>;
    worldLoading: { readonly ready: boolean };
    session: { sim: { hurt: (amount: number, cause: string) => void } };
  };
}
const wait = async (ready: () => boolean): Promise<void> => {
  const deadline = performance.now() + 60_000;
  while (!ready()) {
    if (performance.now() > deadline) {
      throw new Error('World save fixture did not become ready');
    }
    // biome-ignore lint/performance/noAwaitInLoops: each frame observes a browser startup boundary, not simulated work.
    await new Promise(requestAnimationFrame);
  }
};
const setup = async (): Promise<void> => {
  const target = new URL('/', location.href);
  target.searchParams.set('save-test', '1');
  target.searchParams.set('play-test', '1');
  if (new URL(location.href).searchParams.get('render') === '0') {
    target.searchParams.set('render', '0');
  }
  target.searchParams.set(
    'save-backend',
    new URL(location.href).searchParams.get('backend') === 'opfs' ? 'opfs' : 'indexeddb',
  );
  target.hash = writeHash({ debug: true, save: true, seed: 1, radius: 32 });
  const frame = document.getElementById('game') as HTMLIFrameElement;
  const singleWorld = frame.dataset.singleWorld === 'true';
  target.searchParams.set('start-mod', frame.dataset.startMod ?? 'skelly.deadvox.scenario.look-world-saves');
  frame.src = target.href;
  await wait(
    () =>
      (frame.contentWindow as FixtureWindow | null)?.skellySaveTest?.saveState().ready === true &&
      frame.contentDocument?.getElementById('go')?.getAttribute('aria-disabled') === 'false',
  );
  const game = frame.contentWindow as FixtureWindow;
  const handle = game.skellySaveTest!;
  // The fixture never commits the launch's replacement intent, even beside somebody else's saved worlds.
  handle.controller.halt();
  const download = frame.contentDocument!.getElementById('save-fresh-download') as HTMLInputElement | null;
  if (download) {
    download.checked = false;
  }
  frame.contentDocument!.getElementById('go')!.click();
  const confirm = frame.contentDocument!.getElementById('save-confirmation')!;
  if (!confirm.hidden) {
    frame.contentDocument!.getElementById('save-replace-confirm')!.click();
  }
  await wait(() => game.skellyPlayTest?.worldLoading.ready === true);
  if (frame.dataset.deadWorld === 'true') {
    game.skellyPlayTest!.session.sim.hurt(9999, 'Saved world entry fixture');
    await wait(() => frame.contentDocument!.getElementById('death')!.hidden === false);
  }
  const snapshot = game.skellyPlayTest!.captureSnapshot();
  const identity = await handle.identity();
  const { worldOptions } = handle.saveState();
  if (!(identity && worldOptions)) {
    throw new Error('World save fixture has no bound save identity or options');
  }
  for (let index = 0; index < (singleWorld ? 1 : 2); index += 1) {
    const copy = structuredClone(snapshot);
    copy.world.name = index === 0 ? frame.dataset.worldName! : '';
    copy.world.id = crypto.randomUUID();
    copy.character.id = crypto.randomUUID();
    // biome-ignore lint/performance/noAwaitInLoops: successful commit order is the fixture's selection order.
    await handle.storage.save(
      copy.world.id,
      (generation) =>
        handle.storage.encodeSnapshot(copy, generation, {
          worldOptions,
          version: identity.components,
          buildRevision: identity.buildRevision,
        }),
      { expectedGeneration: null },
    );
  }
  const loaded = new Promise<void>((resolve) => frame.addEventListener('load', () => resolve(), { once: true }));
  frame.src = target.href;
  await loaded;
  await wait(
    () =>
      (frame.contentWindow as FixtureWindow | null)?.skellySaveTest?.saveState().ready === true &&
      frame.contentDocument?.getElementById('go')?.getAttribute('aria-disabled') === 'false',
  );
  if (!singleWorld) {
    frame.contentDocument!.getElementById('go')!.click();
  }
};
setup().catch((error: unknown) => {
  const output = document.getElementById('error')!;
  output.hidden = false;
  output.textContent = error instanceof Error ? (error.stack ?? error.message) : String(error);
});
