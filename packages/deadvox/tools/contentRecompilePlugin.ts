// biome-ignore-all lint/correctness/noNodejsModules: Vite dev-server plugin, never browser code.
import { existsSync } from 'node:fs';
import { basename, dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import type { InferCustomEventPayload, Plugin, ViteDevServer } from 'vite';
import {
  compileContent,
  LIBRARY_ROOT,
  REPOSITORY_ROOT,
  recordedContentInputs,
  SOURCE_ROOTS,
} from '../../../tools/jsonnet/index.mjs';
import { CONTENT_COMPILE_EVENT } from '../src/contentCompileEvent.ts';

export type ContentCompileReport = Awaited<ReturnType<typeof compileContent>>;

export type CompileOutcome<T> =
  | { phase: 'started'; triggers: readonly string[] }
  | { phase: 'compiled'; value: T }
  | { phase: 'failed'; error: unknown };

/**
 * Runs `compile` once per request burst: a request while a compile runs marks it dirty, and the running loop compiles
 * again when it ends, so an edit saved mid-compile is never lost and edits never compile in parallel. `request`
 * resolves when the loop that will see the edit ends and never rejects: a `report` that throws goes to `reportFailed`.
 */
export const createCompileQueue = <T>(
  compile: () => Promise<T>,
  report: (outcome: CompileOutcome<T>) => void | Promise<void>,
  reportFailed: (error: unknown) => void,
) => {
  let running: Promise<void> | undefined;
  let triggers: string[] = [];
  const settle = async (outcome: CompileOutcome<T>) => {
    try {
      await report(outcome);
    } catch (error) {
      reportFailed(error);
    }
  };
  /** One compile, then another if an edit came in while it ran. */
  const loop = async (): Promise<void> => {
    const taken = triggers;
    triggers = [];
    await settle({ phase: 'started', triggers: taken });
    let outcome: CompileOutcome<T>;
    try {
      outcome = { phase: 'compiled', value: await compile() };
    } catch (error) {
      outcome = { phase: 'failed', error };
    }
    await settle(outcome);
    if (triggers.length > 0) {
      await loop();
    }
  };
  return {
    /** Asks for a compile because of `trigger`, a changed path or another reason the log names. */
    request(trigger: string): Promise<void> {
      triggers.push(trigger);
      if (running !== undefined) {
        return running;
      }
      running = loop().finally(() => {
        running = undefined;
      });
      return running;
    },
  };
};

type CompileQueue = ReturnType<typeof createCompileQueue>;

/** The server a compile reports to, and which outputs it read when its config loaded. */
export interface CompileTarget {
  server: Pick<ViteDevServer, 'hot' | 'config' | 'restart'>;
  readAtLoad: (target: string) => boolean;
  /** Watches inputs a compile newly recorded. */
  watch?: (recompiler: Recompiler) => void;
}

/**
 * The one compile queue of a dev-server process. A restart loads the config, and this plugin, afresh; the queue and
 * what it knows outlive that, so a compile running across a restart and the next server's compiles never overlap.
 */
export interface Recompiler {
  target: CompileTarget | undefined;
  /** Absolute paths of every file the last compile of each output read, or would read if it appeared. */
  inputs: ReadonlySet<string>;
  queue: CompileQueue;
}

const RECOMPILER = Symbol.for('skelly.content-recompile');
export interface RecompilerStore {
  [RECOMPILER]?: Recompiler;
}

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

const absoluteInputs = (paths: Iterable<string>): Set<string> =>
  new Set([...paths].map((path) => resolve(REPOSITORY_ROOT, path)));

/** Tells open pages and the log how a compile went, and restarts the server when it rewrote a file the config read. */
export const settleCompile = (
  { server, readAtLoad }: CompileTarget,
  outcome: CompileOutcome<ContentCompileReport>,
): void | Promise<void> => {
  const send = (data: InferCustomEventPayload<typeof CONTENT_COMPILE_EVENT>) =>
    server.hot.send({ type: 'custom', event: CONTENT_COMPILE_EVENT, data });
  const { logger } = server.config;
  if (outcome.phase === 'started') {
    const [first, ...rest] = outcome.triggers;
    const cause = first === undefined ? '' : ` after ${relative(REPOSITORY_ROOT, first) || first}`;
    logger.info(`Content recompile started${cause}${rest.length > 0 ? ` and ${rest.length} more` : ''}`, {
      timestamp: true,
    });
    send({ phase: 'started' });
    return;
  }
  if (outcome.phase === 'failed') {
    logger.error(`Content recompile failed: ${messageOf(outcome.error)}`, { timestamp: true });
    send({ phase: 'failed', message: messageOf(outcome.error) });
    return;
  }
  const { outputs, removed } = outcome.value;
  const changed = [...outputs.filter(({ written }) => written).map(({ target }) => target), ...removed];
  logger.info(`Content recompiled: ${changed.length - removed.length} output(s) rewritten, ${removed.length} removed`, {
    timestamp: true,
  });
  send({ phase: 'compiled', changed: changed.length });
  if (changed.some(readAtLoad)) {
    return server.restart().catch((error: unknown) => {
      logger.error(`Restart after a content change failed: ${messageOf(error)}`, { timestamp: true });
    });
  }
};

/**
 * The process's recompiler, made on first use: it learns the inputs from each report, compiles again when sources
 * came or went during a compile, and reports to whichever server is current.
 */
export const processRecompiler = (
  store: RecompilerStore,
  compile: () => Promise<ContentCompileReport>,
): { recompiler: Recompiler; created: boolean } => {
  const existing = store[RECOMPILER];
  if (existing) {
    return { recompiler: existing, created: false };
  }
  const recompiler: Recompiler = {
    target: undefined,
    inputs: new Set(),
    queue: createCompileQueue(
      compile,
      (outcome) => {
        if (outcome.phase === 'compiled') {
          recompiler.inputs = absoluteInputs(outcome.value.outputs.flatMap(({ inputs }) => inputs ?? []));
          recompiler.target?.watch?.(recompiler);
          if (!outcome.value.settled) {
            void recompiler.queue.request('sources that changed during the compile');
          }
        }
        return recompiler.target && settleCompile(recompiler.target, outcome);
      },
      (error) => recompiler.target?.server.config.logger.error(`Content recompile report failed: ${messageOf(error)}`),
    ),
  };
  store[RECOMPILER] = recompiler;
  return { recompiler, created: true };
};

const CONTENT_FILE = /\.(?:jsonnet|libsonnet|content\.ts)$/;
const watchedRoots = [...SOURCE_ROOTS, LIBRARY_ROOT].map((root) => resolve(REPOSITORY_ROOT, root));
/** A checkout or merge writes many files at once; waiting for a quiet moment compiles the tree it leaves. */
const QUIET_MILLISECONDS = 250;

const isInside = (root: string, path: string): boolean => {
  const fromRoot = relative(root, path);
  return fromRoot !== '' && !fromRoot.startsWith('..') && !isAbsolute(fromRoot);
};

/** A source or library anywhere under the watched roots, or a file a compile recorded reading. */
const isContentInput = (recompiler: Recompiler, path: string): boolean => {
  const absolute = resolve(path);
  return (
    recompiler.inputs.has(absolute) ||
    (CONTENT_FILE.test(absolute) &&
      !absolute.split(sep).includes('node_modules') &&
      watchedRoots.some((root) => isInside(root, absolute)))
  );
};

/** Inputs outside the watched roots, such as hand-authored JSON elsewhere in the repository, still need watching. */
const watchInputs = (server: ViteDevServer, recompiler: Recompiler) => {
  server.watcher.add(
    [...recompiler.inputs].filter(
      (path) =>
        isInside(REPOSITORY_ROOT, path) && !watchedRoots.some((root) => isInside(root, path)) && existsSync(path),
    ),
  );
};

/** Whether a path is a pack manifest, which a new pack brings before the config has heard of the pack. */
export const isPackManifest = (target: string): boolean =>
  basename(target) === 'manifest.json' && basename(dirname(target)) === 'pack';

/**
 * Recompiles the content when a source or anything it imports changes under the dev server. `readAtLoad` names
 * the outputs the config read when it loaded; rewriting one restarts the server, since the config's values go stale.
 * A failure is reported to open pages and logged, never fatal.
 */
export const contentRecompilePlugin = (readAtLoad: (target: string) => boolean): Plugin => ({
  name: 'skelly-content-recompile',
  apply: 'serve',
  configureServer(server) {
    const { recompiler, created } = processRecompiler(globalThis as RecompilerStore, compileContent);
    recompiler.target = { server, readAtLoad, watch: (current) => watchInputs(server, current) };
    const { logger } = server.config;
    if (created) {
      recordedContentInputs().then(
        ({ inputs, unknown }) => {
          recompiler.inputs = new Set([...recompiler.inputs, ...absoluteInputs(inputs)]);
          watchInputs(server, recompiler);
          if (unknown > 0) {
            logger.warn(
              `${unknown} content output(s) have no recorded inputs; edits to files they import recompile only after their next compile`,
            );
          }
        },
        (error: unknown) => logger.error(`Reading the recorded content inputs failed: ${messageOf(error)}`),
      );
    } else {
      watchInputs(server, recompiler);
    }
    server.watcher.add(watchedRoots);
    let quiet: ReturnType<typeof setTimeout> | undefined;
    let changedPaths: string[] = [];
    const changed = (path: string) => {
      if (!isContentInput(recompiler, path)) {
        return;
      }
      changedPaths.push(path);
      clearTimeout(quiet);
      quiet = setTimeout(() => {
        const paths = changedPaths;
        changedPaths = [];
        for (const changedPath of paths) {
          void recompiler.queue.request(changedPath);
        }
      }, QUIET_MILLISECONDS);
    };
    server.watcher.on('add', changed);
    server.watcher.on('change', changed);
    server.watcher.on('unlink', changed);
  },
});
