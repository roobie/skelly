// Dead humans (`packages/deadvox/DESIGN.md`, "Dead humans"): each corpse piece drawn as its figure lying in the figure's corpse pose,
// wearing the items its block entity owns. Only the drawing lives here; the piece stays furniture for loot,
// picking and saves.

import type { FurnitureDef, Registry } from '@skelly/engine/content';
import type { ColumnReveal } from '@skelly/engine/mesh';
import { type GroundLie, groundLie, LEVEL_LIE, type LieGround, lieRotation } from '@skelly/engine/pose';
import { type BlockEntities, type BlockEntity, type Body, rotationOf } from '@skelly/engine/world';
import { Group, Matrix4, Quaternion, Vector3 } from 'three';
import { bakeMeshes, disposeBaked } from './bakedMeshes.ts';
import { type ModelLibrary, visibleBounds } from './models.ts';
import { FIGURE_PIVOT, figureModelIds, PlayerMeshes, type WornPresentation } from './playerFigure.ts';
import { freezeMatrices } from './staticMatrices.ts';
import { wornModelIds } from './wornModels.ts';

/** The world's default layer: a corpse blocks the flashlight's shadow like any other piece. */
const WORLD_LAYER = 0;

/** One dead body: `group` stands as the piece stands, and `laid` holds the figure lying in it. */
interface Corpse {
  group: Group;
  laid: Group;
  meshes: PlayerMeshes;
  worn: WornPresentation;
  key: string;
  /** Whether the figure is laid out and can be shown. */
  settled: boolean;
  /** The settled figure merged in place of `laid`, so a body in the world costs a few draws, not one per part. */
  baked?: Group;
}

const STILL_BODY: Body = { pos: [0, 0, 0], vel: [0, 0, 0], halfWidth: 0, height: 0, onGround: true };

/**
 * Draws parts loaded since the last call; once all have, lays the figure with its head toward the piece's +x, centred
 * over the footprint and resting on its floor.
 */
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
  // Measured detached, so the figure's own frame is the world frame whether or not the piece is placed yet.
  group.remove(laid);
  laid.updateMatrixWorld(true);
  const head = meshes.group.getObjectByName(FIGURE_PIVOT.head)!.getWorldPosition(new Vector3());
  meshes.group.rotation.y = Math.atan2(head.z, head.x);
  const box = visibleBounds(laid);
  const centre = box.getCenter(new Vector3());
  laid.position.set(-centre.x, -box.min.y, -centre.z);
  group.add(laid);
};

/** Swaps a settled figure for its merged stand-in; a settled figure never moves again within its piece. */
const bake = (corpse: Corpse): void => {
  if (!corpse.settled || corpse.baked) {
    return;
  }
  corpse.baked = bakeMeshes(corpse.laid);
  corpse.group.remove(corpse.laid);
  corpse.group.add(corpse.baked);
};

const dispose = (corpse: Corpse): void => {
  if (corpse.baked) {
    disposeBaked(corpse.baked);
  }
  corpse.meshes.dispose();
};

/** The ground dead bodies lie along, and a version that moves whenever the slopes under one may have changed. */
export interface RestingGround extends LieGround {
  readonly version: () => number;
}

/**
 * How a piece lying from its middle along its +x, as long and wide as its footprint, rests on the ground under its
 * base, in blocks; undefined on level ground.
 */
const lieUnder = (
  ground: LieGround,
  base: Vector3,
  right: Vector3,
  size: FurnitureDef['size'],
): GroundLie | undefined => {
  const length = Math.hypot(right.x, right.z);
  const lie = groundLie(ground, [base.x, base.y, base.z], [right.x / length, right.z / length], {
    ahead: size[0] / 2,
    behind: size[0] / 2,
    halfWidth: size[2] / 2,
  });
  return lie === LEVEL_LIE ? undefined : lie;
};

/** Where the figures are drawn: the block size, and the ground placed bodies lie along. */
interface CorpseScene {
  readonly blockSize: number;
  readonly ground: LieGround | undefined;
}

/**
 * Stands the corpse's frame where `entity` stands: its footprint's bottom centre, turned as it is turned, and, standing
 * upright, laid along the ground it rests on as a lying body is; see `packages/engine/src/core/groundLie.ts`,
 * `groundLie`.
 */
const place = (corpse: Corpse, entity: BlockEntity, def: FurnitureDef, { blockSize, ground }: CorpseScene): void => {
  const [x, y, z] = entity.pos;
  const [width, height, depth] = entity.size;
  const [right, up, back] = rotationOf(entity).map((axis) => new Vector3(...axis));
  const { quaternion, position } = corpse.group;
  quaternion.setFromRotationMatrix(new Matrix4().makeBasis(right!, up!, back!));
  position.set(x + width / 2, y + height / 2, z + depth / 2).addScaledVector(up!, -def.size[1] / 2);
  const upright = up!.y === 1;
  const lie = ground && upright ? lieUnder(ground, position, right!, def.size) : undefined;
  if (lie) {
    quaternion.premultiply(new Quaternion(...lieRotation(lie)));
    position.y += lie.lift;
  }
  position.multiplyScalar(blockSize);
};

export class CorpseFigures {
  readonly group = new Group();
  private readonly blockSize: number;
  private readonly registry: Registry;
  private readonly models: ModelLibrary;
  private readonly reveal: ColumnReveal | undefined;
  private readonly ground: RestingGround | undefined;
  private corpses = new Map<BlockEntity, Corpse>();
  private drawn = '';
  private carried: Corpse | undefined;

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

  /**
   * Follows the pieces as they are added, moved or taken away, and the ground under them, and finishes figures whose
   * models have loaded.
   */
  sync(entities: BlockEntities): void {
    const key = [
      entities.standing,
      this.models.version,
      this.reveal?.revealVersion ?? 0,
      this.ground?.version(),
    ].join();
    if (key === this.drawn) {
      return;
    }
    this.drawn = key;
    const corpses = new Map<BlockEntity, Corpse>();
    for (const entity of entities.all) {
      const def = entities.defOf(entity);
      if (!def.corpse) {
        continue;
      }
      const corpseKey = this.keyOf(entity);
      const previous = this.corpses.get(entity);
      const corpse = previous?.key === corpseKey ? previous : this.corpse(entity, def.corpse, corpseKey);
      settle(corpse);
      bake(corpse);
      place(corpse, entity, def, { blockSize: this.blockSize, ground: this.ground });
      corpse.group.visible = corpse.settled && (this.reveal?.isRevealed(entity.pos[0], entity.pos[2]) ?? true);
      // Each sync re-places before freezing, so a moved body recomposes once and then stands still until
      // the next sync. A body still loading stays unfrozen: `settle` moves its parts in place, and the
      // carried `figure` clones stay unfrozen with their holder.
      if (corpse.settled) {
        freezeMatrices(corpse.group);
      }
      corpses.set(entity, corpse);
    }
    for (const [entity, corpse] of this.corpses) {
      if (corpses.get(entity) !== corpse) {
        dispose(corpse);
      }
    }
    this.group.clear();
    for (const corpse of corpses.values()) {
      this.group.add(corpse.group);
    }
    this.corpses = corpses;
  }

  /** Frees what the drawn bodies own; the shared models and their materials stay with the model library. */
  dispose(): void {
    if (this.carried) {
      dispose(this.carried);
      this.carried = undefined;
    }
    for (const corpse of this.corpses.values()) {
      dispose(corpse);
    }
    this.corpses.clear();
    this.group.clear();
    this.drawn = '';
  }

  /**
   * A corpse built as it lies where `entity` stands, for drawing it away from the world, such as carried. It stays
   * unbaked: one carried body is no draw cost worth owning merged geometry for. Its item-state materials stay
   * owned here until the next carried figure replaces it or this renderer is disposed.
   */
  figure(entity: BlockEntity, def: FurnitureDef): Group {
    if (this.carried) {
      dispose(this.carried);
    }
    const corpse = this.corpse(entity, def.corpse!, '');
    this.carried = corpse;
    settle(corpse);
    place(corpse, entity, def, { blockSize: this.blockSize, ground: undefined });
    corpse.group.visible = corpse.settled;
    return corpse.group;
  }

  /** A settled body is baked and never looks again, so it is built anew as its own clothes arrive, and only then. */
  private keyOf(entity: BlockEntity): string {
    return JSON.stringify([
      entity.worn,
      wornModelIds(this.registry, entity.worn ?? {}).map((model) => this.models.has(model)),
    ]);
  }

  /** Every model the corpse `entity` is drawn with: its figure's and its clothes'. */
  modelsOf(entity: BlockEntity, def: FurnitureDef): string[] {
    const figure = this.registry.figures.get(def.corpse!.figure)!;
    return [...figureModelIds(figure), ...wornModelIds(this.registry, entity.worn ?? {})];
  }

  private corpse(entity: BlockEntity, { figure: figureId }: NonNullable<FurnitureDef['corpse']>, key: string): Corpse {
    const figure = this.registry.figures.get(figureId)!;
    const meshes = new PlayerMeshes(this.blockSize, figure, this.registry.models, this.models);
    meshes.setLayer(WORLD_LAYER);
    meshes.holdPose(figure.corpsePose);
    const laid = new Group().add(meshes.group);
    return {
      group: new Group().add(laid),
      laid,
      meshes,
      worn: { registry: this.registry, worn: entity.worn ?? {} },
      key,
      settled: false,
    };
  }
}
