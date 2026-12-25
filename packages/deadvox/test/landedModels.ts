import type { Registry } from '@skelly/engine/content';
import { ModelLibrary } from '@skelly/presentation/render';
import { type Loader, LoadingManager } from 'three';
import { type GLTF, GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { vi } from 'vitest';
import { modFileBytes } from './modFile.ts';

/** Stands in for an image a model embeds: what these cases read is geometry. */
const imageLoader = {
  isImageBitmapLoader: true,
  load(_url: string, onLoad: (image: ImageBitmap) => void) {
    onLoad({ width: 8, height: 8 } as ImageBitmap);
  },
};
const parser = new GLTFLoader(new LoadingManager());
parser.manager.addHandler(/.*/, imageLoader as unknown as Loader);

/**
 * A real model library over the shipped models `ids`, each of which loads only once `land` delivers it or fails once
 * `fail` does, so a case chooses which models have loaded and when. `restore` gives the loader back.
 */
export const landedModels = (registry: Registry, ids: Iterable<string>) => {
  const defs = [...new Set(ids)].map((id) => registry.models.get(id)!);
  const fetching = new Map<string, (gltf: GLTF) => void>();
  const failing = new Map<string, (error: unknown) => void>();
  const spy = vi.spyOn(GLTFLoader.prototype, 'load').mockImplementation((url, onLoad, _onProgress, onError) => {
    fetching.set(url, onLoad);
    failing.set(url, onError!);
  });
  const reports: string[] = [];
  const models = new ModelLibrary(
    { ...registry, models: new Map(defs.map((def) => [def.id, def])) },
    (message) => reports.push(message),
    Object.fromEntries(defs.map((def) => [def.file, def.file])),
    { modelLoadConcurrency: defs.length, modelFetchRetry: { retries: 0, backoffRealSeconds: 0 } },
  );
  return {
    models,
    reports,
    /** `change` may alter what the file holds before the library has it. */
    async land(id: string, change?: (file: GLTF) => void): Promise<void> {
      const { file } = registry.models.get(id)!;
      const gltf = await parser.parseAsync(Uint8Array.from(modFileBytes(file)).buffer, '');
      change?.(gltf);
      fetching.get(file)!(gltf);
    },
    fail(id: string): void {
      failing.get(registry.models.get(id)!.file)!(new Error('not fetched'));
    },
    restore: () => spy.mockRestore(),
  };
};
