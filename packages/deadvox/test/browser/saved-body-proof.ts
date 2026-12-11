import { actorFigure } from '@skelly/engine/content';
import { snapshotItem } from '@skelly/engine/internal/core/items.ts';
import { proneTorsoIndices } from '@skelly/engine/pose';
import type { Vec3 } from '@skelly/engine/world';
import { MobActorMeshes } from '@skelly/presentation/internal/render/mobActors.ts';
import { fetchActorFigureFiles } from '@skelly/presentation/play';
import { productAssets as assets } from '../../src/product/assets.ts';
import type { PlayTestHandle } from './playTestHandle.ts';

export const savedBodyProof = async (play: PlayTestHandle) => {
  const { session, engine, view } = play;
  const { inventory } = session;
  const { blockSize } = engine.config.scale;
  const figures = await fetchActorFigureFiles(engine.registry, assets.figures);
  const renderer = view.actorMeshes;
  if (!(renderer instanceof MobActorMeshes)) {
    throw new Error('Saved body proof needs drawn actor figures');
  }
  const record = (id: number) => {
    const found = inventory.deadBodies.get(id);
    if (!found) {
      throw new Error('Saved body proof lost its owner');
    }
    return found;
  };
  const subjects = () =>
    [...session.actors.store.entries()]
      .filter(([, actor]) => actor.type.id === 'saved_body_shambler')
      .map(([id, actor]) => ({ id, position: actor.body.pos.map((v) => v * blockSize) as Vec3 }));
  const lookAt = (point: readonly number[]) => {
    const eye = play.eye().map((v) => v * blockSize);
    const d = point.map((v, axis) => v - eye[axis]!);
    return { yaw: Math.atan2(-d[0]!, -d[2]!), pitch: Math.asin(d[1]! / Math.hypot(...d)) };
  };
  const outer = (id: number) => {
    const body = record(id);
    if (!('actor' in body.look)) {
      throw new Error('Rendered voxel proof needs an actor body');
    }
    const figure = actorFigure(figures, engine.registry.actors.get(body.look.actor)!, body.look.figureSeed).body;
    const drawnId = body.sourceActorId ?? -body.id;
    const points = proneTorsoIndices(figure).flatMap((index) => {
      const bone = figure.bones[index]!;
      const matrix = renderer.boneMatrix(drawnId, bone.id);
      if (!matrix || matrix.every((value) => value === 0)) {
        return [];
      }
      return (bone.voxels ?? []).map(
        (voxel) =>
          [0, 1, 2].map(
            (axis) =>
              matrix[axis * 4]! * voxel[0] +
              matrix[axis * 4 + 1]! * voxel[1] +
              matrix[axis * 4 + 2]! * voxel[2] +
              matrix[axis * 4 + 3]!,
          ) as Vec3,
      );
    });
    if (points.length === 0) {
      throw new Error('Saved body has no drawn torso voxels');
    }
    const anchor = body.body.pos.map((v) => v * blockSize);
    const distance = (voxel: Vec3) => Math.hypot(voxel[0] - anchor[0]!, voxel[2] - anchor[2]!);
    const point = points.reduce((best, next) => (distance(next) > distance(best) ? next : best));
    return {
      point,
      look: lookAt(point),
      offset: distance(point),
      uprightHalf: body.body.halfWidth * blockSize,
      drawn: renderer.group.visible,
    };
  };
  return {
    subjects,
    lookAt,
    outer,
    kill: (id: number) => {
      session.actors.injureVitals(id, Number.MAX_SAFE_INTEGER);
      const body = [...inventory.deadBodies.values()].find((candidate) => candidate.sourceActorId === id);
      if (!body) {
        throw new Error('Fixture death did not publish a body');
      }
      return body.id;
    },
    stock: (id: number) => {
      const body = record(id);
      return {
        id: body.id,
        look: body.look,
        pos: [...body.body.pos],
        facing: body.facing,
        severed: body.severed,
        wounds: body.wounds,
        worn: Object.fromEntries(Object.entries(body.worn).map(([slot, item]) => [slot, snapshotItem(item!)])),
        carry: body.carry.map((item) => snapshotItem(item)),
        searched: body.searched,
      };
    },
    reachable: (id: number) => inventory.canReachDeadBody(record(id)),
    position: (id: number) => record(id).body.pos.map((v) => v * blockSize) as Vec3,
    searched: (id: number) => record(id).searched,
    search: (id: number) => session.searchDeadBody(id),
    takeCarry: (id: number, coatUid: number) => {
      const [item] = record(id).carry;
      const coat = inventory.itemByUid(coatUid);
      if (!(item && coat)) {
        throw new Error('Fixture lost carried stock or its receiving garment');
      }
      const result = session.queue.enqueue(item, { kind: 'pocket', owner: coat, pocket: 0 });
      if (!result.ok) {
        throw new Error(`Fixture carried stock take refused: ${result.reason}`);
      }
      return item.uid;
    },
    takeGarment: (id: number) => {
      const item = Object.values(record(id).worn).find(
        (candidate) =>
          candidate !== undefined &&
          engine.registry.items.get(candidate.type)?.container?.pockets[0]?.grid !== undefined,
      );
      if (!item) {
        throw new Error('Fixture has no garment to take');
      }
      const result = session.queue.enqueue(item, { kind: 'hand', side: 'left' });
      if (!result.ok) {
        throw new Error(`Fixture garment take refused: ${result.reason}`);
      }
      return item.uid;
    },
  };
};
