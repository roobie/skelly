import type { FromMesher, MesherPort, MesherSource } from '@skelly/engine/mesh';
import { workerPoolSize } from './poolSize.ts';

/** A module worker running the mesher, seen as the streamer's port. */
export const workerMesherPort = (worker: Worker): MesherPort => ({
  post: (msg, transfer) => worker.postMessage(msg, [...transfer]),
  listen: (handlers) => {
    worker.onmessage = (event: MessageEvent<FromMesher>) => handlers.message(event.data);
    worker.onerror = (event) => handlers.failure(event.message || 'World mesh worker failed');
    worker.onmessageerror = () => handlers.failure('World mesh worker reply could not be decoded');
  },
});

/** The browser's world meshers: one module worker each. */
export const browserMesherSource = (): MesherSource => ({
  count: workerPoolSize(3),
  create: () => workerMesherPort(new Worker(new URL('./mesh.worker.ts', import.meta.url), { type: 'module' })),
});
