import type { SaveBackendPreference, SaveSnapshot } from '@skelly/engine/save';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SaveStorage } from '../src/presentation/saveStorage.ts';

type Operation = 'probe' | 'read' | 'encode' | 'commit';
interface Request {
  id: number;
  operation: Operation;
  slot?: string;
  generation?: number;
  payload?: ArrayBuffer;
}
interface Reply {
  id: number;
  result?: unknown;
}

// Advancing time without dispatching tasks models a main-thread stall independently of worker replies.
const createMainClock = () => {
  let nowRealMs = 0;
  let nextId = 0;
  const timers = new Map<number, { due: number; callback: () => void }>();
  return {
    get nowRealMs(): number {
      return nowRealMs;
    },
    setTimeout(callback: () => void, delay = 0): number {
      nextId += 1;
      timers.set(nextId, { due: nowRealMs + delay, callback });
      return nextId;
    },
    clearTimeout(id: number): void {
      timers.delete(id);
    },
    advanceWithoutTasks(milliseconds: number): void {
      nowRealMs += milliseconds;
    },
    runDue(): number {
      let ran = 0;
      const due = [...timers].filter(([, scheduled]) => scheduled.due <= nowRealMs);
      for (const [id, timer] of due) {
        if (timers.delete(id)) {
          ran += 1;
          timer.callback();
        }
      }
      return ran;
    },
    get nextDue(): number {
      if (timers.size === 0) {
        throw new Error('No timer to dispatch');
      }
      return Math.min(...[...timers.values()].map(({ due }) => due));
    },
    get pendingTimers(): number {
      return timers.size;
    },
  };
};

const clients: SaveStorage[] = [];
afterEach(() => {
  for (const client of clients.splice(0)) {
    client.close();
  }
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const DEADLINE = 100;
const PAYLOAD = new Uint8Array([1, 2, 3]);
const beginRequest = async (
  operation: Operation = 'commit',
  backend: SaveBackendPreference = 'indexeddb',
  forSave = false,
) => {
  const clock = createMainClock();
  const warning = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  vi.spyOn(performance, 'now').mockImplementation(() => clock.nowRealMs);
  vi.stubGlobal('setTimeout', clock.setTimeout);
  vi.stubGlobal('clearTimeout', clock.clearTimeout);
  vi.stubGlobal('navigator', {
    storage: {},
    locks: {
      request: (_name: string, _options: unknown, callback: () => unknown) => Promise.resolve(callback()),
    },
  });
  let worker: FakeWorker | undefined;
  let blocked = false;
  let selectedBackend = backend === 'auto' ? 'opfs' : backend;
  let requestPosted: ((request: Request) => void) | undefined;
  const whenRequest = new Promise<Request>((resolve) => {
    requestPosted = resolve;
  });
  class FakeWorker {
    onmessage: ((event: MessageEvent<Reply>) => void) | undefined;
    onerror: ((event: ErrorEvent) => void) | undefined;
    onmessageerror: (() => void) | undefined;
    terminated = false;
    backendCommitted = false;
    private target: Request | undefined;
    private queuedReply: Reply | undefined;

    constructor() {
      worker = this;
    }
    postMessage(message: Request): void {
      if (message.operation === operation && !blocked) {
        blocked = true;
        this.target = message;
        requestPosted!(message);
        return;
      }
      const result = {
        probe: { backend: selectedBackend },
        read: { a: null, b: null },
        encode: PAYLOAD,
        commit: { generation: message.generation, slot: message.slot },
      }[message.operation];
      queueMicrotask(() => this.deliver({ id: message.id, result }));
    }
    queueCommitReply(): void {
      if (this.target?.operation !== 'commit') {
        throw new Error('No pending commit');
      }
      this.backendCommitted = true;
      this.queuedReply = {
        id: this.target.id,
        result: { slot: this.target.slot, generation: this.target.generation },
      };
    }
    deliverQueuedReply(): void {
      if (!this.queuedReply) {
        throw new Error('No queued reply');
      }
      this.deliver(this.queuedReply);
      this.queuedReply = undefined;
    }
    private deliver(data: Reply): void {
      if (!this.terminated) {
        this.onmessage?.({ data } as MessageEvent<Reply>);
      }
    }
    terminate(): void {
      this.terminated = true;
    }
  }
  vi.stubGlobal('Worker', FakeWorker);
  const storage = new SaveStorage({ backend, requestTimeoutMs: DEADLINE });
  clients.push(storage);
  if (operation !== 'probe') {
    await storage.status();
    if (clock.pendingTimers !== 0) {
      throw new Error('Startup retained a timer');
    }
  }
  const encode = (generation: number) =>
    operation === 'encode'
      ? // Transport-only fixture: the fake worker returns bytes without interpreting the snapshot.
        storage.encodeSnapshot({} as SaveSnapshot, generation, {
          worldOptions: { blockSize: 1, startId: 'fixture_start', site: 'fixture', storeys: 1, density: null },
          version: { schemaVersion: 1, simulationHash: 'a'.repeat(64), contentPacks: [], generators: {} },
          buildRevision: 'fixture',
        })
      : Promise.resolve(PAYLOAD);
  const save = () => storage.save('a'.repeat(64), encode);
  let pending: Promise<unknown>;
  if (forSave) {
    pending = save();
  } else if (operation === 'probe') {
    pending = storage.status();
  } else if (operation === 'read') {
    pending = storage.readRawSlots('a'.repeat(64));
  } else {
    pending = storage.save('a'.repeat(64), async () => PAYLOAD);
  }
  const outcome = pending.then(
    (result) => ({ kind: 'success' as const, result }),
    (error: unknown) => ({ kind: 'error' as const, error }),
  );
  const request = await whenRequest;
  if (!worker || request.operation !== operation || clock.pendingTimers !== 1) {
    throw new Error('Fixture did not reach its pending worker request');
  }
  return {
    clock,
    worker,
    outcome,
    request,
    warning,
    save,
    changeBackend: (next: 'opfs' | 'indexeddb') => {
      selectedBackend = next;
    },
  };
};

const timeoutError = async (outcome: Awaited<ReturnType<typeof beginRequest>>['outcome']): Promise<Error> => {
  const result = await outcome;
  if (result.kind !== 'error' || !(result.error instanceof Error)) {
    throw new Error('Expected a rejected request');
  }
  return result.error;
};

describe('save worker deadlines', () => {
  it.each(['read', 'encode'] as const)(
    'a %s deadline before commit stays retryable and Retry saves',
    async (operation) => {
      const { clock, outcome, save } = await beginRequest(operation, 'indexeddb', true);
      clock.advanceWithoutTasks(DEADLINE);
      expect(clock.runDue()).toBe(1);
      const error = await timeoutError(outcome);
      expect(error).toMatchObject({ kind: 'request-timeout' });
      await expect(save()).resolves.toMatchObject({ generation: 1 });
    },
  );

  it('a worker crash after a sent commit stays unacknowledged when no landed write is found', async () => {
    const { worker, outcome } = await beginRequest();
    worker.onerror?.({ message: 'worker stopped' } as ErrorEvent);
    await expect(outcome).resolves.toMatchObject({ kind: 'error', error: { kind: 'unacknowledged' } });
  });

  it('a changed backend during commit recovery keeps its cause on the next write', async () => {
    const { worker, outcome, changeBackend, save } = await beginRequest('commit', 'auto');
    changeBackend('indexeddb');
    worker.onerror?.({ message: 'worker stopped' } as ErrorEvent);
    await expect(outcome).resolves.toMatchObject({ kind: 'error', error: { kind: 'backend-changed' } });
    await expect(save()).rejects.toMatchObject({ kind: 'backend-changed' });
  });

  it.each(['waiting', 'grace'] as const)('a matching queued reply cancels the %s timer', async (phase) => {
    const { clock, worker, outcome, warning } = await beginRequest();
    clock.advanceWithoutTasks(10);
    worker.queueCommitReply();
    if (phase === 'grace') {
      clock.advanceWithoutTasks(1000);
      expect(clock.runDue()).toBe(1);
      expect(worker.terminated).toBe(false);
      expect(clock.pendingTimers).toBe(1);
    }
    worker.deliverQueuedReply();
    expect((await outcome).kind).toBe('success');
    expect(worker.backendCommitted).toBe(true);
    expect(clock.pendingTimers).toBe(0);
    clock.advanceWithoutTasks(1000);
    expect(clock.runDue()).toBe(0);
    expect(worker.terminated).toBe(false);
    expect(warning).not.toHaveBeenCalled();
  });

  it.each([
    ['commit', 'indexeddb', 'indexeddb', PAYLOAD.byteLength],
    ['read', 'opfs', 'opfs', null],
    ['probe', 'auto', null, null],
  ] as const)(
    'an on-time %s timeout reports its request without a grace period',
    async (requestOperation, preference, selectedBackend, inputBytes) => {
      const { clock, worker, outcome, request, warning } = await beginRequest(requestOperation, preference);
      clock.advanceWithoutTasks(DEADLINE);
      expect(clock.runDue()).toBe(1);
      expect(worker.terminated).toBe(true);
      expect(clock.pendingTimers).toBe(0);
      const error = await timeoutError(outcome);
      expect(error.cause).toEqual({
        requestId: request.id,
        operation: requestOperation,
        backend: selectedBackend,
        elapsedRealMs: clock.nowRealMs,
        timerOvershootRealMs: 0,
        inputBytes,
        stallGraceApplied: false,
      });
      expect(error.message).toContain(JSON.stringify(error.cause));
      expect(warning).toHaveBeenCalledTimes(1);
      expect(warning).toHaveBeenCalledWith(error);
    },
  );

  it('a silent worker gets only one stall grace even when the grace callback is also late', async () => {
    const { clock, worker, outcome, warning } = await beginRequest();
    clock.advanceWithoutTasks(1000);
    const initialOvershootRealMs = clock.nowRealMs - DEADLINE;
    expect(clock.runDue()).toBe(1);
    expect(worker.terminated).toBe(false);
    expect(warning).not.toHaveBeenCalled();
    expect(clock.pendingTimers).toBe(1);
    const untilGrace = clock.nextDue - clock.nowRealMs;
    expect(untilGrace).toBeGreaterThan(0);
    clock.advanceWithoutTasks(untilGrace + 1000);
    expect(clock.runDue()).toBe(1);
    expect(worker.terminated).toBe(true);
    expect(clock.pendingTimers).toBe(0);
    const error = await timeoutError(outcome);
    expect(error.cause).toMatchObject({
      elapsedRealMs: clock.nowRealMs,
      timerOvershootRealMs: initialOvershootRealMs,
      stallGraceApplied: true,
    });
    expect(warning).toHaveBeenCalledTimes(1);
  });
});
