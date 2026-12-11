import { coreMessage } from '@skelly/engine/internal/core/coreText.ts';
import { type FaceAnchor, facePosition, solidPiecesInCell } from '@skelly/engine/internal/core/faceAnchor.ts';
import { pickFace } from '@skelly/engine/internal/core/facePicking.ts';
import { pickInteractionTarget } from '@skelly/engine/internal/core/interactionPick.ts';
import { createFacePlacement } from '@skelly/engine/internal/game/facePlacement.ts';
import { isReplayActionPayload } from '@skelly/engine/internal/game/replayCommands.ts';
import { Inventory, mountedAxes } from '@skelly/engine/inventory';
import { bindReach } from '@skelly/engine/sim';
import type { Vec3 } from '@skelly/engine/world';
import { PlacementPicking } from '@skelly/presentation/internal/presentation/placementPicking.ts';
import type { ModelLibrary } from '@skelly/presentation/internal/render/models.ts';
import { PileMeshes } from '@skelly/presentation/render';
import { BoxGeometry, Group, Mesh, MeshBasicMaterial, Vector3 } from 'three';
import { expect, it } from 'vitest';
import { baseRegistry } from './baseRegistry.ts';
import { BASE_CLOCK } from './dayPhaseFixture.ts';
import { FIXTURE_CHEST_METRES } from './fixtures/reacher.ts';

const base = baseRegistry();
const id = 'fixture_placement_charge';
const shapeId = 'fixture_placement_shape';
const grenade = base.items.get('frag_grenade')!;
const modelId = 'fixture_placement_model';
/** Wider than any footprint cube, so only its drawn bounds can reach its edges. */
const MODEL_HALF_WIDTH_METRES = 0.4;
const registry = {
  ...base,
  models: new Map(base.models).set(modelId, {
    ...base.models.get(grenade.model!)!,
    id: modelId,
    drawnBounds: { min: [-MODEL_HALF_WIDTH_METRES, 0, -0.05], max: [MODEL_HALF_WIDTH_METRES, 0.05, 0.05] },
    anchors: { support: [0, 0, 0] },
  }),
  items: new Map(base.items).set(id, {
    ...grenade,
    id,
    model: modelId,
    explosive: {
      ...grenade.explosive!,
      blast: { ...grenade.explosive!.blast, materialTargets: 'face-neighbours' as const },
    },
  }),
  furniture: new Map(base.furniture).set(shapeId, {
    ...base.furniture.get('crate')!,
    id: shapeId,
    solid: false,
    size: [2, 2, 1] as Vec3,
    shape: [{ position: [0, 0, 0] as Vec3, size: [0.25, 2, 1] as Vec3 }],
  }),
};
const anchor: FaceAnchor = { kind: 'cell', cell: [0, 0, 0], point: [0.5, 0.5, 0], normal: [0, 0, -1] };
const fixture = () => {
  const inventory = new Inventory(registry);
  inventory.faceEnvironment = { blockSize: 0.5, isTerrain: (x, y, z) => x === 0 && y === 0 && z === 0 };
  const item = inventory.create(id);
  if (!inventory.add(item, { kind: 'hand', side: 'right' })) {
    throw new Error('Cannot hold fixture charge');
  }
  return { inventory, item };
};

it('separates held-mode denial from a bad face and spends nothing on either refusal', () => {
  const { inventory, item } = fixture();
  let blocked: string | undefined;
  const owner = createFacePlacement(inventory, () => blocked);
  const before = inventory.snapshotState();
  expect(owner.admission(item.uid).refusal).toBeUndefined();
  expect(owner.preview(item.uid, undefined).refusal).toBeDefined();
  expect(owner.preview(item.uid, anchor).refusal).toBeUndefined();
  blocked = 'fixture hands unavailable';
  expect(owner.place(item.uid, anchor)).toBe(blocked);
  expect(inventory.snapshotState()).toEqual(before);
  blocked = undefined;
  expect(owner.place(item.uid, anchor)).toBeUndefined();
  expect(owner.admission(item.uid).refusal).toBeDefined();
  expect(inventory.locate(item)?.kind).toBe('face');
  expect(isReplayActionPayload({ kind: 'item.place', itemUid: item.uid, anchor })).toBe(true);
  expect(
    isReplayActionPayload({ kind: 'item.place', itemUid: item.uid, anchor: { ...anchor, normal: [0, 0, 0] } }),
  ).toBe(false);
});

it('distinguishes a missing placement subject from a missing aimed surface', () => {
  const { inventory } = fixture();
  const owner = createFacePlacement(inventory, () => undefined);
  const absentUid = inventory.factory.next;
  expect(inventory.itemByUid(absentUid)).toBeUndefined();
  expect(owner.admission(absentUid).refusal?.reason).toBe(coreMessage(registry, 'gone'));
  expect(owner.preview(absentUid, anchor).refusal?.reason).toBe(coreMessage(registry, 'gone'));
});

it('denies held placement admission when the hand owner cannot release its grasp', () => {
  const { inventory, item } = fixture();
  const owner = createFacePlacement(inventory, () => undefined);
  const reason = 'fixture occupied grasp';
  inventory.handHold = { moveRefusal: () => reason, liftRefusal: () => reason };
  expect(owner.admission(item.uid).refusal?.reason).toBe(reason);
  expect(owner.place(item.uid, anchor)).toBe(reason);
  expect(inventory.locate(item)?.kind).toBe('hand');
});

it('ends an admitted held pick with its hand-ownership reason when the item is put down', () => {
  const { inventory, item } = fixture();
  const owner = createFacePlacement(inventory, () => undefined);
  const reasons: string[] = [];
  const picking = new PlacementPicking(
    () => 'n',
    (reason) => reasons.push(reason),
  );
  expect(picking.enter({ kind: 'item', itemUid: item.uid }, owner.admission(item.uid))).toBe(true);
  expect(inventory.move(item, { kind: 'pile', pos: [0, 1, 0] }).ok).toBe(true);
  expect(picking.admit(owner.admission(item.uid))).toBe(false);
  expect(picking.current).toBeUndefined();
  expect(reasons).toEqual([coreMessage(registry, 'notInHands', { item: inventory.name(item) })]);
  expect(inventory.locate(item)?.kind).toBe('pile');
});

it("reaches a mounted point only from its face's side, so a face behind its wall refuses", () => {
  const { inventory, item } = fixture();
  const blockSize = 0.5;
  const isSolid = (x: number, y: number, z: number) => x === 0 && y === 0 && z === 0;
  // The chest level with the face's centre, a block off the wall on either side.
  const chestLevel = 0.5 - FIXTURE_CHEST_METRES / blockSize;
  const position: Vec3 = [0.5, chestLevel, 1.5];
  bindReach({
    chestHeightMetres: FIXTURE_CHEST_METRES,
    inventory,
    position,
    blockSize,
    clock: BASE_CLOCK,
    obstacles: { isSolid, version: 0 },
  });
  expect(inventory.canReachCell([0, 0, 0])).toBe(true);
  expect(inventory.plan(item, { kind: 'face', anchor }).ok).toBe(false);
  position[2] = -1.5;
  expect(inventory.plan(item, { kind: 'face', anchor }).ok).toBe(true);
});

it('explains why a surface-mounted item cannot be worn without spending it', () => {
  const { inventory, item } = fixture();
  const plan = inventory.plan(item, { kind: 'worn' });
  expect(plan.ok).toBe(false);
  expect(!plan.ok && plan.reason).toBe(coreMessage(registry, 'notWearable'));
  expect(inventory.locate(item)?.kind).toBe('hand');
});

it('picks the solid box of a shaped piece and refuses its broad-bounds air', () => {
  const { inventory } = fixture();
  const piece = inventory.entities.add({
    type: shapeId,
    pos: [2, 0, 0],
    size: registry.furniture.get(shapeId)!.size,
    facing: 'n',
  })!;
  const ray = {
    entities: inventory.entities,
    origin: [2.125, 1, -2] as Vec3,
    direction: [0, 0, 1] as Vec3,
    maxDistance: 5,
    blockSize: 0.5,
    isSolid: () => false,
    blockers: () => false,
  };
  const hit = pickFace(ray)!;
  expect(hit).toMatchObject({ kind: 'piece', uid: piece.uid, part: 'body', box: 0 });
  const resolved = inventory.resolveFace(hit)!;
  expect(resolved.point[0]).toBeCloseTo(ray.origin[0]);
  expect(resolved.normal).toEqual([0, 0, -1]);
  expect(pickFace({ ...ray, origin: [3, 1, -2] })).toBeUndefined();
  expect(pickFace({ ...ray, blockers: (_x, _y, z) => z === -1 })).toBeUndefined();
  expect(solidPiecesInCell([2, 1, 0], inventory.entities, 0.5)).toEqual([piece]);
  expect(solidPiecesInCell([3, 1, 0], inventory.entities, 0.5)).toEqual([]);
});

it('picks a swung leaf at its live face and cannot pick it after it breaks', () => {
  const { inventory } = fixture();
  const door = [...registry.furniture.values()].find((definition) => definition.door && !definition.window)!;
  const piece = inventory.entities.add({ type: door.id, pos: [2, 0, 0], size: door.size, facing: 'n' })!;
  expect(inventory.entities.setOpen(piece, true)).toBeUndefined();
  const leaf: FaceAnchor = {
    kind: 'piece',
    uid: piece.uid,
    part: 'leaf',
    box: 0,
    point: [0.5, 0.5, 0],
    normal: [0, 0, -1],
  };
  const at = facePosition(leaf, inventory.entities, 0.5, () => false)!;
  const ray = {
    entities: inventory.entities,
    origin: at.point.map((value, axis) => value + at.normal[axis]! * 2) as Vec3,
    direction: at.normal.map((value) => -value) as Vec3,
    maxDistance: 5,
    blockSize: 0.5,
    isSolid: () => false,
    blockers: () => false,
  };
  expect(pickFace(ray)).toMatchObject({ kind: 'piece', uid: piece.uid, part: 'leaf' });
  expect(inventory.entities.setOpen(piece, false)).toBeUndefined();
  expect(inventory.entities.ruin(piece)).toBe('broken');
  expect(pickFace(ray)).toBeUndefined();
});

it('renders and picks an attachment at the live support, then releases its face model on recovery', () => {
  const { inventory, item } = fixture();
  const definition = [...registry.furniture.values()].find((entry) => entry.door && !entry.window)!;
  const piece = inventory.entities.add({ type: definition.id, pos: [2, 0, 0], size: definition.size, facing: 'n' })!;
  const leaf: FaceAnchor = {
    kind: 'piece',
    uid: piece.uid,
    part: 'leaf',
    box: 0,
    point: [0.5, 0.5, 0],
    normal: [0, 0, -1],
  };
  expect(createFacePlacement(inventory, () => undefined).place(item.uid, leaf)).toBeUndefined();
  const source = new Group();
  const geometry = new BoxGeometry(0.1, 0.1, 0.1);
  const material = new MeshBasicMaterial();
  source.add(new Mesh(geometry, material));
  const models = { version: 1, has: () => true, partLook: () => source.clone() } as unknown as ModelLibrary;
  const meshes = new PileMeshes(0.5, models);
  meshes.sync(inventory);
  const before = meshes.drawnModel(item.uid)!.position.clone();
  expect(inventory.entities.setOpen(piece, true)).toBeUndefined();
  meshes.sync(inventory);
  const after = meshes.drawnModel(item.uid)!;
  expect(after.position.distanceTo(before)).toBeGreaterThan(0);
  const support = inventory.resolveFace(leaf)!;
  expect(after.position.distanceTo(new Vector3(...support.point).multiplyScalar(0.5))).toBeLessThan(1e-8);
  const [level] = mountedAxes(support.normal);
  const pickBeside = (metres: number) =>
    pickInteractionTarget({
      entities: inventory.entities,
      inventory,
      origin: support.point.map(
        (value, axis) => value + support.normal[axis]! * 2 + (level[axis]! * metres) / 0.5,
      ) as Vec3,
      direction: support.normal.map((value) => -value) as Vec3,
      maxDistance: 5,
      blockSize: 0.5,
      isSolid: () => false,
      isOpaque: () => false,
      worldSeed: 1,
      hasModel: () => true,
    });
  expect(pickBeside(0)).toMatchObject({ kind: 'item', item });
  // A visible edge offers the item, not its host behind it.
  expect(pickBeside(MODEL_HALF_WIDTH_METRES * 0.9)).toMatchObject({ kind: 'item', item });
  expect(inventory.move(item, { kind: 'hand', side: 'right' }).ok).toBe(true);
  meshes.sync(inventory);
  expect(meshes.drawnModel(item.uid)).toBeUndefined();
  meshes.dispose();
  geometry.dispose();
  material.dispose();
});
