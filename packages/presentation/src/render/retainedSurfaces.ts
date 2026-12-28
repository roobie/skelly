import { type Material, Mesh, type Object3D } from 'three';
import { materialLook } from './itemStateLook.ts';
import { isMarkedSurface } from './partWear.ts';

/**
 * A marked part's materials are dropped with its model, and three frees a program with its last material, so a painter
 * draws one of its own per look and keeps it, or every new still would link its program again.
 */
export const retainedSurfaces = () => {
  const retained = new Map<string, Material>();
  const retainedFor = (material: Material): Material => {
    if (!isMarkedSurface(material)) {
      return material;
    }
    const look = materialLook(material);
    const held = retained.get(look) ?? material.clone();
    retained.set(look, held);
    return held;
  };
  return {
    /** Draws `model`'s marked materials as the painter's own, and gives the model back as it was. */
    draw(model: Object3D, render: () => void): void {
      const drawnAs: [Mesh, Mesh['material']][] = [];
      model.traverse((object) => {
        if (object instanceof Mesh) {
          drawnAs.push([object, object.material]);
          object.material = Array.isArray(object.material)
            ? object.material.map(retainedFor)
            : retainedFor(object.material);
        }
      });
      try {
        render();
      } finally {
        for (const [mesh, material] of drawnAs) {
          mesh.material = material;
        }
      }
    },
    dispose(): void {
      for (const material of retained.values()) {
        material.dispose();
      }
      retained.clear();
    },
  };
};
