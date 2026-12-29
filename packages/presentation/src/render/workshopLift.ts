import { BLOCK_SIZE, type BlockEntity } from '@skelly/engine/world';
import { BoxGeometry, Group, Mesh, MeshLambertMaterial } from 'three';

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
