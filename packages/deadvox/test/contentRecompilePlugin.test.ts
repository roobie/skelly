import { describe, expect, it, vi } from 'vitest';
import { CONTENT_COMPILE_EVENT } from '../src/contentCompileEvent.ts';
import {
  type CompileOutcome,
  type CompileTarget,
  type ContentCompileReport,
  createCompileQueue,
  processRecompiler,
  type RecompilerStore,
  settleCompile,
} from '../tools/contentRecompilePlugin.ts';

/** A compile the test finishes by hand, so ordering is driven by the test rather than by time. */
const manualCompiles = <T>() => {
  const pending: { resolve: (value: T) => void; reject: (error: Error) => void }[] = [];
  let running = 0;
  let overlapped = false;
  const compile = () =>
    new Promise<T>((resolve, reject) => {
      running += 1;
      overlapped ||= running > 1;
      const done = () => {
        running -= 1;
      };
      pending.push({
        resolve: (value) => {
          done();
          resolve(value);
        },
        reject: (error) => {
          done();
          reject(error);
        },
      });
    });
  return { compile, pending, overlapped: () => overlapped };
};

const flush = () => new Promise<void>((resolve) => setImmediate(resolve));
const noFailure = () => undefined;

const report = (value: Partial<ContentCompileReport> = {}): ContentCompileReport => ({
  outputs: [],
  removed: [],
  settled: true,
  ...value,
});

const target = (readAtLoad: (path: string) => boolean = () => false) => {
  const sent: unknown[] = [];
  const restart = vi.fn(() => Promise.resolve());
  const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const compileTarget = {
    server: { hot: { send: (payload: unknown) => sent.push(payload) }, config: { logger }, restart },
    readAtLoad,
  } as unknown as CompileTarget;
  return { sent, restart, logger, target: compileTarget };
};

describe('content compile queue', () => {
  it('compiles once more after a burst of edits saved mid-compile, never in parallel', async () => {
    const { compile, pending } = manualCompiles<number>();
    const outcomes: CompileOutcome<number>[] = [];
    const queue = createCompileQueue(
      compile,
      (outcome) => {
        outcomes.push(outcome);
      },
      noFailure,
    );

    const done = queue.request('a.jsonnet');
    await flush();
    void queue.request('b.jsonnet');
    void queue.request('c.jsonnet');
    expect(pending).toHaveLength(1);

    pending[0]!.resolve(1);
    await flush();
    expect(pending).toHaveLength(2);
    pending[1]!.resolve(2);
    await done;

    expect(pending).toHaveLength(2);
    expect(outcomes).toEqual([
      { phase: 'started', triggers: ['a.jsonnet'] },
      { phase: 'compiled', value: 1 },
      { phase: 'started', triggers: ['b.jsonnet', 'c.jsonnet'] },
      { phase: 'compiled', value: 2 },
    ]);
  });

  it('reports a failed compile and compiles again on the next edit', async () => {
    const { compile, pending } = manualCompiles<number>();
    const outcomes: CompileOutcome<number>[] = [];
    const queue = createCompileQueue(
      compile,
      (outcome) => {
        outcomes.push(outcome);
      },
      noFailure,
    );

    const failed = queue.request('a.jsonnet');
    await flush();
    pending[0]!.reject(new Error('syntax error'));
    await failed;
    const recovered = queue.request('a.jsonnet');
    await flush();
    pending[1]!.resolve(3);
    await recovered;

    expect(outcomes.map(({ phase }) => phase)).toEqual(['started', 'failed', 'started', 'compiled']);
    expect(outcomes[1]).toMatchObject({ error: new Error('syntax error') });
  });

  it('keeps an edit saved mid-compile when reporting the compile throws', async () => {
    const { compile, pending } = manualCompiles<number>();
    const failures: unknown[] = [];
    const queue = createCompileQueue(
      compile,
      (outcome) => {
        if (outcome.phase === 'compiled' && outcome.value === 1) {
          throw new Error('no page to tell');
        }
      },
      (error) => failures.push(error),
    );

    const done = queue.request('a.jsonnet');
    await flush();
    void queue.request('b.jsonnet');
    pending[0]!.resolve(1);
    await flush();
    pending[1]!.resolve(2);
    await done;

    expect(pending).toHaveLength(2);
    expect(failures).toEqual([new Error('no page to tell')]);
  });
});

describe('process recompiler', () => {
  it('keeps one queue across a server restart, so the old and new server never compile at once', async () => {
    const store: RecompilerStore = {};
    const { compile, pending, overlapped } = manualCompiles<ContentCompileReport>();
    const before = target();
    const first = processRecompiler(store, compile).recompiler;
    first.target = before.target;
    const done = first.queue.request('a.jsonnet');
    await flush();

    // The restarted server loads the plugin again and asks for a compile while the first one runs.
    const after = target();
    const second = processRecompiler(store, compile).recompiler;
    second.target = after.target;
    void second.queue.request('b.jsonnet');
    await flush();
    expect(pending).toHaveLength(1);
    pending[0]!.resolve(report());
    await flush();
    pending[1]?.resolve(report());
    await done;

    expect(pending).toHaveLength(2);
    expect(overlapped()).toBe(false);
    expect(after.sent).toContainEqual({
      type: 'custom',
      event: CONTENT_COMPILE_EVENT,
      data: { phase: 'compiled', changed: 0 },
    });
  });

  it('compiles again when the source set changed during a compile, as a checkout does', async () => {
    const { compile, pending } = manualCompiles<ContentCompileReport>();
    const { recompiler } = processRecompiler({}, compile);
    const done = recompiler.queue.request('a.jsonnet');
    await flush();
    pending[0]!.resolve(report({ settled: false }));
    await flush();
    pending[1]!.resolve(report());
    await done;

    expect(pending).toHaveLength(2);
  });
});

describe('content compile outcome', () => {
  const output = (path: string, written: boolean) => ({ target: path, reused: false, written, inputs: [] });

  it('restarts the server only when a compile rewrote or removed an output the config read', async () => {
    const readAtLoad = (path: string) => path.startsWith('/repo/packs/');
    const recompiled = target(readAtLoad);
    await settleCompile(recompiled.target, {
      phase: 'compiled',
      value: report({ outputs: [output('/repo/packs/a.json', false), output('/repo/site/b.json', true)] }),
    });
    expect(recompiled.restart).not.toHaveBeenCalled();
    expect(recompiled.sent).toEqual([
      { type: 'custom', event: CONTENT_COMPILE_EVENT, data: { phase: 'compiled', changed: 1 } },
    ]);

    const rewritten = target(readAtLoad);
    await settleCompile(rewritten.target, {
      phase: 'compiled',
      value: report({ outputs: [output('/repo/packs/a.json', true)] }),
    });
    expect(rewritten.restart).toHaveBeenCalledOnce();

    const removed = target(readAtLoad);
    await settleCompile(removed.target, { phase: 'compiled', value: report({ removed: ['/repo/packs/gone.json'] }) });
    expect(removed.restart).toHaveBeenCalledOnce();
  });

  it('tells open pages why a compile failed, leaving the server running', async () => {
    const failed = target();
    await settleCompile(failed.target, { phase: 'failed', error: new Error('syntax error') });

    expect(failed.restart).not.toHaveBeenCalled();
    expect(failed.sent).toEqual([
      { type: 'custom', event: CONTENT_COMPILE_EVENT, data: { phase: 'failed', message: 'syntax error' } },
    ]);
  });
});
