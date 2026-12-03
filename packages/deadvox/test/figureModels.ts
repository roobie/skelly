// The player figure's exported models, loaded from their files, behind the `ModelLibrary` calls the world figure
// and the first-person arms make. Tests spread it into their library fakes so the view arms rig the real arm model.

import { ARM_SEGMENTS, FIGURE_LIMBS, type Registry } from '@skelly/engine/content';
import type { ItemLook } from '@skelly/presentation/internal/render/itemLook.ts';
import { indexModelMaterials } from '@skelly/presentation/internal/render/models.ts';
import type { ModelLibrary } from '@skelly/presentation/render';
import { Group, type Object3D } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { modFileBytes } from './modFile.ts';

export type FigureModels = Pick<ModelLibrary, 'has' | 'part' | 'partLook' | 'heldLook'>;

/** `worn` names further models to load beside the figure's, such as the head gear a test puts on. */
export const loadFigureModels = async (
  registry: Registry,
  figureId = 'player',
  worn: readonly string[] = [],
): Promise<FigureModels> => {
  const figure = registry.figures.get(figureId)!;
  const loader = new GLTFLoader();
  const ids = [
    ...new Set([
      figure.body.model,
      ...FIGURE_LIMBS.map((limb) => figure.limbs[limb].model),
      ...ARM_SEGMENTS.flatMap((segment) =>
        figure.armRig[segment].model === undefined ? [] : [figure.armRig[segment].model],
      ),
      ...worn,
    ]),
  ];
  const parsed = await Promise.all(
    ids.map((id) => {
      const bytes = modFileBytes(registry.models.get(id)!.file);
      return loader.parseAsync(Uint8Array.from(bytes).buffer, '').then(indexModelMaterials);
    }),
  );
  const scenes = new Map<string, Object3D>(ids.map((id, index) => [id, parsed[index]!.scene]));
  // A look draws its own model, with an empty group standing in for each fitted part.
  const partLook = (look: ItemLook): Object3D | undefined => {
    const scene = scenes.get(look.model);
    if (!scene) {
      return undefined;
    }
    const root = new Group().add(scene.clone());
    for (const slot of look.slots) {
      if (slot.model !== undefined) {
        root.add(Object.assign(new Group(), { name: `fitted-${slot.slot}` }));
      }
    }
    return root;
  };
  return { has: (id) => scenes.has(id), part: (id) => scenes.get(id)?.clone(), partLook, heldLook: () => undefined };
};
