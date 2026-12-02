import { afterEach, expect, it, vi } from 'vitest';
import { SaveStorage } from '../src/presentation/saveStorage.ts';

afterEach(() => vi.unstubAllGlobals());

it('never retires OPFS worlds without the lock that guards writes', async () => {
  vi.stubGlobal('navigator', { storage: {} });
  const posted = vi.fn();
  vi.stubGlobal(
    'Worker',
    class {
      onmessage: ((event: MessageEvent) => void) | undefined;
      onerror: ((event: ErrorEvent) => void) | undefined;
      onmessageerror: ((event: MessageEvent) => void) | undefined;
      postMessage(message: { id: number; operation: string }): void {
        posted(message.operation);
        queueMicrotask(() =>
          this.onmessage?.(
            new MessageEvent('message', {
              data: { id: message.id, result: message.operation === 'probe' ? { backend: 'opfs' } : 'deleted' },
            }),
          ),
        );
      }
      terminate(): void {
        // All replies are already settled; this fixture owns no worker process.
      }
    },
  );
  const storage = new SaveStorage({ backend: 'opfs' });
  try {
    await expect(storage.retire('99999999-9999-4999-8999-999999999999')).rejects.toThrow('Web Locks');
    expect(posted).not.toHaveBeenCalledWith('retire');
  } finally {
    storage.close();
  }
});
