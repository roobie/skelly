import { Line, Mesh, type Object3D, Points, type Scene } from 'three';
import { ItemShadowCasters } from './itemShadowCasters.ts';
import { sceneObjectsOf } from './sceneObjects.ts';

type Caster = Mesh | Line | Points;

/** One scene scan feeds the sun's flat draw and the lamps' spatial index. */
export class FlatShadowCasters {
  readonly casters: Caster[] = [];
  private readonly meshes: Mesh[] = [];
  readonly index = new ItemShadowCasters();
  private readonly objects;
  private readonly scene: Scene;

  constructor(scene: Scene) {
    this.objects = sceneObjectsOf(scene);
    this.scene = Object.create(scene) as Scene;
  }

  scan(): void {
    this.casters.length = 0;
    this.meshes.length = 0;
    for (const object of this.objects.objects) {
      if (object.castShadow && (object instanceof Mesh || object instanceof Line || object instanceof Points)) {
        this.casters.push(object);
        if (object instanceof Mesh) {
          this.meshes.push(object);
        }
      }
    }
  }

  updateIndex(): boolean {
    return this.index.update(this.meshes);
  }

  visible(casters: readonly Caster[]): Caster[] {
    return casters.filter((caster) => {
      for (let ancestor: Object3D | null = caster; ancestor; ancestor = ancestor.parent) {
        if (!ancestor.visible) {
          return false;
        }
      }
      return true;
    });
  }

  /** Retain world matrices, upload identities and hooks, but never descend into a caster's children. */
  withScene(casters: readonly Caster[], draw: (scene: Scene) => void): void {
    const children = new Map<Caster, Object3D[]>();
    this.scene.children = this.visible(casters);
    for (const caster of casters) {
      if (!children.has(caster)) {
        children.set(caster, caster.children);
        caster.children = [];
      }
    }
    try {
      draw(this.scene);
    } finally {
      for (const [caster, original] of children) {
        caster.children = original;
      }
      this.scene.children = [];
    }
  }
}
