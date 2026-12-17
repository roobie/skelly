import type { Registry } from '@skelly/engine/content';
import type { DeadBody, Inventory } from '@skelly/engine/inventory';
import type { ColumnReveal } from '@skelly/engine/mesh';
import { groundLie, LEVEL_LIE, type LieGround, lieRotation } from '@skelly/engine/pose';
import type { Body } from '@skelly/engine/world';
import { Group, Quaternion, Vector3 } from 'three';
import { bakeMeshes, disposeBaked } from './bakedMeshes.ts';
import { type ModelLibrary, visibleBounds } from './models.ts';
import { FIGURE_PIVOT, figureModelIds, PlayerMeshes, type WornPresentation } from './playerFigure.ts';
import { freezeMatrices } from './staticMatrices.ts';
import { wornModelIds } from './wornModels.ts';

interface Corpse {
  group: Group;
  laid: Group;
  meshes: PlayerMeshes;
  worn: WornPresentation;
  key: string;
  settled: boolean;
  baked?: Group;
  /** The inputs of the last placement; none until the corpse is first placed. */
  placedFor?: readonly number[];
}
const STILL_BODY: Body = { pos: [0, 0, 0], vel: [0, 0, 0], halfWidth: 0, height: 0, onGround: true };
const settle = (corpse: Corpse): void => {
  if (corpse.settled) {
    return;
  }
  const { group, laid, meshes } = corpse;
  meshes.sync({
    body: STILL_BODY,
    yaw: 0,
    stepOffset: 0,
    gaitPhase: 0,
    moving: false,
    stance: 'standing',
    dt: 0,
    thirdPerson: true,
    wornItems: corpse.worn,
  });
  if (!meshes.loaded) {
    return;
  }
  corpse.settled = true;
  group.remove(laid);
  laid.updateMatrixWorld(true);
  const head = meshes.group.getObjectByName(FIGURE_PIVOT.head)!.getWorldPosition(new Vector3());
  meshes.group.rotation.y = Math.atan2(head.z, head.x);
  const box = visibleBounds(laid);
  const centre = box.getCenter(new Vector3());
  laid.position.set(-centre.x, -box.min.y, -centre.z);
  group.add(laid);
  corpse.baked = bakeMeshes(laid);
  group.remove(laid);
  group.add(corpse.baked);
};
const dispose = (corpse: Corpse): void => {
  if (corpse.baked) {
    disposeBaked(corpse.baked);
  }
  corpse.meshes.dispose();
};

/**
 * The ground dead bodies lie along, and a version that moves whenever anything a body's lie reads may have changed:
 * a solid it rests on or the slopes under it.
 */
export interface RestingGround extends LieGround {
  readonly version: () => number;
}

/** Human appearance is a reader of the same saved owners as killed actors. */
export class CorpseFigures {
  readonly group = new Group();
  private readonly corpses = new Map<number, Corpse>();
  private readonly blockSize: number;
  private readonly registry: Registry;
  private readonly models: ModelLibrary;
  private readonly reveal: ColumnReveal | undefined;
  private readonly ground: RestingGround | undefined;
  constructor(
    blockSize: number,
    registry: Registry,
    models: ModelLibrary,
    { reveal, ground }: { reveal?: ColumnReveal; ground?: RestingGround | undefined } = {},
  ) {
    this.blockSize = blockSize;
    this.registry = registry;
    this.models = models;
    this.reveal = reveal;
    this.ground = ground;
  }

  sync(inventory: Inventory): void {
    const present = new Set<number>();
    for (const record of inventory.deadBodies.values()) {
      if (!('figure' in record.look)) {
        continue;
      }
      present.add(record.id);
      const figure = this.registry.figures.get(record.look.figure)!;
      const ids = [...figureModelIds(figure), ...wornModelIds(this.registry, record.worn)];
      const key = JSON.stringify([record.worn, ids.map((id) => this.models.has(id))]);
      let corpse = this.corpses.get(record.id);
      if (!corpse || corpse.key !== key) {
        if (corpse) {
          this.group.remove(corpse.group);
          dispose(corpse);
        }
        const meshes = new PlayerMeshes(this.blockSize, figure, this.registry.models, this.models);
        meshes.setLayer(0);
        meshes.holdPose(figure.corpsePose);
        const laid = new Group().add(meshes.group);
        corpse = {
          group: new Group().add(laid),
          laid,
          meshes,
          worn: { registry: this.registry, worn: record.worn },
          key,
          settled: false,
        };
        this.corpses.set(record.id, corpse);
        this.group.add(corpse.group);
      }
      const wasSettled = corpse.settled;
      settle(corpse);
      const placed = this.placeIfChanged(corpse, record);
      corpse.group.visible =
        corpse.settled && (this.reveal?.isRevealed(record.body.pos[0], record.body.pos[2]) ?? true);
      if (corpse.settled && (placed || !wasSettled)) {
        freezeMatrices(corpse.group);
      }
    }
    this.pruneMissingBodies(present);
  }

  /** Places the corpse when an input of its lie differs from the last placement; true when it did. */
  private placeIfChanged(corpse: Corpse, record: DeadBody): boolean {
    const inputs = this.placementInputs(record);
    if (corpse.placedFor?.every((value, index) => value === inputs[index])) {
      return false;
    }
    this.place(corpse, record);
    corpse.placedFor = inputs;
    return true;
  }

  /** What `place` reads, by value: the record's vectors are mutable, so they are copied, not referenced. */
  private placementInputs({ body, facing, look }: DeadBody): readonly number[] {
    const span = 'type' in look ? this.registry.furniture.get(look.type)!.size : undefined;
    return [...body.pos, facing[0], facing[2], this.ground?.version() ?? 0, span?.[0] ?? 0, span?.[2] ?? 0];
  }

  private place(corpse: Corpse, record: DeadBody) {
    corpse.group.rotation.set(0, Math.atan2(-record.facing[2], record.facing[0]), 0);
    corpse.group.position.set(...record.body.pos);
    if (this.ground && 'type' in record.look) {
      const { size } = this.registry.furniture.get(record.look.type)!;
      const lie = groundLie(this.ground, record.body.pos, [record.facing[0], record.facing[2]], {
        ahead: size[0] / 2,
        behind: size[0] / 2,
        halfWidth: size[2] / 2,
      });
      if (lie !== LEVEL_LIE) {
        corpse.group.quaternion.premultiply(new Quaternion(...lieRotation(lie)));
        corpse.group.position.y += lie.lift;
      }
    }
    corpse.group.position.multiplyScalar(this.blockSize);
  }

  private pruneMissingBodies(present: Set<number>) {
    for (const [id, corpse] of this.corpses) {
      if (!present.has(id)) {
        this.group.remove(corpse.group);
        dispose(corpse);
        this.corpses.delete(id);
      }
    }
  }

  dispose(): void {
    for (const corpse of this.corpses.values()) {
      dispose(corpse);
    }
    this.corpses.clear();
    this.group.clear();
  }
}
