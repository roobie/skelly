// biome-ignore-all lint/correctness/noNodejsModules: Vite dev-server plugin, never browser code.
import { basename, dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import type { Plugin, ViteDevServer } from 'vite';
import { compileJsonnetSources, LIBRARY_ROOT, SOURCE_ROOTS } from '../../../tools/jsonnet/compile.mjs';
import { REPOSITORY_ROOT } from '../../../tools/jsonnet/index.mjs';
import { CONTENT_COMPILE_EVENT, type ContentCompileEvent } from '../src/contentCompileEvent.ts';

export type CompileOutcome<T> =
  | { phase: 'started' }
  | { phase: 'compiled'; value: T }
  | { phase: 'failed'; error: unknown };

/**
 * Runs `compile` once per request burst: a request while a compile runs marks it dirty, and the running loop compiles
 * again when it ends, so an edit saved mid-compile is never lost and edits never compile in parallel. `request`
 * resolves when the loop that will see the edit ends.
 */
export const createCompileQueue = <T>(
  compile: () => Promise<T>,
  report: (outcome: CompileOutcome<T>) => void | Promise<void>,
) => {
  let running: Promise<void> | undefined;
  let dirty = false;
  /** One compile, then another if an edit came in while it ran. */
  const loop = async (): Promise<void> => {
    dirty = false;
    await report({ phase: 'started' });
    let outcome: CompileOutcome<T>;
    try {
      outcome = { phase: 'compiled', value: await compile() };
    } catch (error) {
      outcome = { phase: 'failed', error };
    }
    await report(outcome);
    if (dirty) {
      await loop();
    }
  };
  return {
    request(): Promise<void> {
      if (running !== undefined) {
        dirty = true;
        return running;
      }
      running = loop().finally(() => {
        running = undefined;
      });
      return running;
    },
  };
};

const JSONNET_FILE = /\.(?:jsonnet|libsonnet)$/;
const watchedRoots = [...SOURCE_ROOTS, LIBRARY_ROOT].map((root) => resolve(REPOSITORY_ROOT, root));

const isInside = (root: string, path: string): boolean => {
  const fromRoot = relative(root, path);
  return fromRoot !== '' && !fromRoot.startsWith('..') && !isAbsolute(fromRoot);
};

const isContentSource = (path: string): boolean => {
  const absolute = resolve(path);
  return (
    JSONNET_FILE.test(absolute) &&
    !absolute.split(sep).includes('node_modules') &&
    watchedRoots.some((root) => isInside(root, absolute))
  );
};

/** Pack manifests are read once, when the server loads its config, so a rewritten one needs a restarted server. */
const isPackManifest = (target: string): boolean =>
  basename(target) === 'manifest.json' && basename(dirname(target)) === 'pack';

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

export type CompiledOutputs = Awaited<ReturnType<typeof compileJsonnetSources>>;

/** Tells open pages and the log how a compile went, and restarts the server when a pack manifest changed. */
export const settleCompile = (
  server: Pick<ViteDevServer, 'hot' | 'config' | 'restart'>,
  outcome: CompileOutcome<CompiledOutputs>,
): void | Promise<void> => {
  const send = (data: ContentCompileEvent) => server.hot.send({ type: 'custom', event: CONTENT_COMPILE_EVENT, data });
  const { logger } = server.config;
  if (outcome.phase === 'started') {
    send({ phase: 'started' });
    return;
  }
  if (outcome.phase === 'failed') {
    logger.error(`Content recompile failed: ${messageOf(outcome.error)}`, { timestamp: true });
    send({ phase: 'failed', message: messageOf(outcome.error) });
    return;
  }
  const changed = outcome.value.filter(({ reused }) => !reused);
  logger.info(`Content recompiled: ${changed.length} output(s) changed`, { timestamp: true });
  send({ phase: 'compiled', changed: changed.length });
  if (changed.some(({ target }) => isPackManifest(target))) {
    return server.restart().catch((error: unknown) => {
      logger.error(`Restart after a pack manifest change failed: ${messageOf(error)}`, { timestamp: true });
    });
  }
};

/**
 * Recompiles the Jsonnet content when a source or shared library changes under the dev server, so an edit reaches open
 * pages through Vite's own update of the compiled JSON; a failure is reported to them and logged, never fatal.
 */
export const contentRecompilePlugin = (): Plugin => ({
  name: 'skelly-content-recompile',
  apply: 'serve',
  configureServer(server) {
    const queue = createCompileQueue(
      () => compileJsonnetSources(),
      (outcome) => settleCompile(server, outcome),
    );
    server.watcher.add(watchedRoots);
    const changed = (path: string) => {
      if (isContentSource(path)) {
        void queue.request();
      }
    };
    server.watcher.on('add', changed);
    server.watcher.on('change', changed);
    server.watcher.on('unlink', changed);
  },
});
