import { contentVehicleFrame, type FurnitureDef, type Registry, type VehicleFittingDef } from '@skelly/engine/content';
import { seatedPose } from '@skelly/engine/vehicles';
import { BLOCK_SIZE, type BlockEntity, rotationOf } from '@skelly/engine/world';
import { BoxGeometry, Group, Matrix4, Mesh, MeshLambertMaterial, type Object3D, Vector3 } from 'three';
import { applyItemStateLook } from './itemStateLook.ts';
import type { ModelLibrary } from './models.ts';
import { kitSite } from './vehicles.ts';

/** A furniture def's vehicle: its content blueprint and the fittings the wreck is without. */
export type VehicleLook = NonNullable<FurnitureDef['vehicle']>;

const liftMaterial = new MeshLambertMaterial({ color: '#277e78' });
const armMaterial = new MeshLambertMaterial({ color: '#e4b62f' });
const LIFT_ARM_HEIGHT = 0.12;
const boxGeometry = new BoxGeometry(1, 1, 1);

interface BoxShape {
  position: readonly [number, number, number];
  size: readonly [number, number, number];
}

const addBox = (group: Group, material: MeshLambertMaterial, blockSize: number, shape: BoxShape): void => {
  const mesh = new Mesh(boxGeometry, material);
  mesh.scale.set(shape.size[0] * blockSize, shape.size[1] * blockSize, shape.size[2] * blockSize);
  const [x, y, z] = shape.position;
  mesh.position.set(x * blockSize, y * blockSize, z * blockSize);
  group.add(mesh);
};

interface VehicleView {
  readonly blockSize?: number;
  readonly content?: ContentVehicleView | undefined;
}

/** What a vehicle look is drawn from: the registry that holds its blueprint, and the model library that draws its parts. */
export interface ContentVehicleView {
  readonly registry: Registry;
  readonly models: ModelLibrary;
}

/** A look's cached group with the models it was drawn without, which it is drawn again once one of them loads. */
interface CachedLook {
  readonly group: Group;
  readonly loading: readonly string[];
}

const contentGroups = new WeakMap<ModelLibrary, Map<string, CachedLook>>();

/** One kept fitting as a posed holder: its part model cloned and wearing its authored finish, or nothing yet. */
const contentPart = (fitting: VehicleFittingDef, content: ContentVehicleView): Group | undefined => {
  const model = content.registry.items.get(fitting.part)?.model;
  const part = model === undefined ? undefined : content.models.part(model);
  if (!part) {
    return undefined;
  }
  part.traverse((object: Object3D) => {
    object.castShadow = true;
    object.receiveShadow = true;
  });
  if (fitting.finish !== undefined && model !== undefined) {
    const finishLook = content.registry.finishes.get(fitting.finish);
    if (finishLook) {
      const { id: _id, ...finish } = finishLook;
      applyItemStateLook(part, { model, state: { finish }, slots: [], hidden: [], key: '' }, content.registry);
    }
  }
  const holder = new Group();
  holder.position.set(fitting.at[0], fitting.at[1], fitting.at[2]);
  holder.scale.x = fitting.mirror === true ? -1 : 1;
  holder.add(part);
  return holder;
};

/**
 * One kept fitting's factory load-out, each item's model seated at its slot as a parked build draws it (`vehicles.ts`,
 * `kitSite`). An item draws once its model loads; `contentDisplay` asks only once the fitting's part has drawn.
 */
const contentKit = (fitting: VehicleFittingDef, content: ContentVehicleView): Group | undefined =>
  kitSite(
    { position: fitting.at, yaw: 0 },
    Object.entries(fitting.stowed ?? {}).flatMap(([slot, type]) => {
      const itemModel = content.registry.items.get(type)?.model;
      const model = itemModel === undefined ? undefined : content.models.part(itemModel);
      const mirror = fitting.mirror === true;
      return model
        ? [{ pose: seatedPose(content.registry, { owner: fitting.part, slot, item: type, mirror }), model }]
        : [];
    }),
  );

/**
 * A blueprint's fitted part models and their load-outs, cached per blueprint and `removed` set, in the piece's pose. The parts' own
 * models are authored in the model frame — z forward, y up, the near side at −x, metres, origin at the vehicle's
 * ground centre — and the piece's front is local −z, so each part turns 180° about y when it is placed. The kept
 * parts stand in the piece by `packages/engine/src/core/vehicleShapeSolid.ts`, `contentVehicleFrame`, the frame its
 * collision is read in, so the piece is drawn where it stops movement. A part whose model is still loading is
 * skipped, and the piece restages once one of its own models loads (see `furniture.ts`, `sync`). A cached look is
 * built again only then, so a model of another look leaves it alone.
 */
const contentDisplay = (look: VehicleLook, content: ContentVehicleView): Group => {
  let cache = contentGroups.get(content.models);
  if (cache === undefined) {
    cache = new Map();
    contentGroups.set(content.models, cache);
  }
  const key = JSON.stringify([look.blueprint, look.removed]);
  let cached = cache.get(key);
  if (cached === undefined || cached.loading.some((model) => content.models.has(model))) {
    const group = new Group();
    const { cx, cy, cz } = contentVehicleFrame(content.registry, look);
    const centre = new Group();
    centre.position.set(cx, -cy, cz);
    const kept = (content.registry.vehicleBlueprints.get(look.blueprint)?.fittings ?? []).filter(
      ({ id }) => !look.removed.includes(id),
    );
    for (const fitting of kept) {
      // Kit waits for its part, as a parked build's does, so it never hangs on a part not yet drawn.
      const part = contentPart(fitting, content);
      const kit = part && contentKit(fitting, content);
      if (part) {
        centre.add(part);
      }
      if (kit) {
        centre.add(kit);
      }
    }
    centre.rotation.y = Math.PI;
    group.add(centre);
    cached = { group, loading: loadingModels(look, content) };
    cache.set(key, cached);
  }
  return cached.group.clone();
};

/** The part and load-out models a vehicle look is drawn with. */
export const vehicleLookModels = (look: VehicleLook, registry: Registry): string[] =>
  (registry.vehicleBlueprints.get(look.blueprint)?.fittings ?? [])
    .filter(({ id }) => !look.removed.includes(id))
    .flatMap(({ part, stowed }) => [part, ...Object.values(stowed ?? {})])
    .flatMap((type) => registry.items.get(type)?.model ?? []);

/** The models of a vehicle look that have not loaded, so a drawing of it is still missing their parts. */
export const loadingModels = (look: VehicleLook, content: ContentVehicleView): string[] =>
  vehicleLookModels(look, content.registry).filter((model) => !content.models.has(model));

/**
 * Renders a furniture def's vehicle look in the piece's pose, standing on the piece's own floor. Collision turns the
 * piece about its box's centre (`packages/engine/src/core/orientation.ts`, `rotatedPoint`), so the look is anchored
 * there too: the box's centre less half the piece's own height along its local up, which is the world floor centre
 * only while the piece stands upright.
 */
export const vehicleModel = (
  entity: BlockEntity,
  look: VehicleLook,
  { blockSize = BLOCK_SIZE, content }: VehicleView = {},
): Group => {
  const group = new Group();
  if (!content) {
    return group;
  }
  const [right, up, back] = rotationOf(entity).map((axis) => new Vector3(...axis));
  group.quaternion.setFromRotationMatrix(new Matrix4().makeBasis(right!, up!, back!));
  const [x, y, z] = entity.pos;
  const [width, height, depth] = entity.size;
  // The world box is the turned piece, so the piece's own height is the box's extent along its local up.
  const ownHeight = Math.abs(up!.x) * width + Math.abs(up!.y) * height + Math.abs(up!.z) * depth;
  group.position
    .set(x + width / 2, y + height / 2, z + depth / 2)
    .addScaledVector(up!, -ownHeight / 2)
    .multiplyScalar(blockSize);
  group.add(contentDisplay(look, content));
  return group;
};

/** A two-post lift: each post carries a beam along its inner face, and two arms reach in from the beam's ends. */
export const workshopLift = (entity: BlockEntity, blockSize = BLOCK_SIZE): Group => {
  const group = new Group();
  const [width, height, length] = entity.size;
  const feetY = entity.pos[1] - 1;
  const liftTop = entity.pos[1] + height - feetY;
  group.position.set(entity.pos[0] * blockSize, feetY * blockSize, entity.pos[2] * blockSize);
  const postX = [0.25, width - 0.45] as const;
  const postZ = length / 2;
  const armY = liftTop - LIFT_ARM_HEIGHT / 2;
  for (const x of postX) {
    const inward = x < width / 2 ? 1 : -1;
    addBox(group, liftMaterial, blockSize, {
      position: [x, liftTop / 2, postZ],
      size: [0.2, liftTop, 0.2],
    });
    addBox(group, armMaterial, blockSize, {
      position: [x + inward * 0.2, armY, postZ],
      size: [0.2, LIFT_ARM_HEIGHT, 4.38],
    });
    for (const zOffset of [-2.1, 2.1]) {
      addBox(group, armMaterial, blockSize, {
        position: [x + inward * 0.65, armY, postZ + zOffset],
        size: [1.3, LIFT_ARM_HEIGHT, 0.18],
      });
    }
  }
  return group;
};
