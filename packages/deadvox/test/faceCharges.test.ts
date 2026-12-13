import { panelFor } from '@skelly/engine/internal/core/blockEntities.ts';
import { Fuses } from '@skelly/engine/internal/core/explosive.ts';
import { type FaceAnchor, facePosition } from '@skelly/engine/internal/core/faceAnchor.ts';
import {
  type FurnitureMover,
  liftFurniture,
  releaseFaceSupports,
  ruinFurniture,
} from '@skelly/engine/internal/core/furnitureMove.ts';
import { savedItemTree } from '@skelly/engine/internal/core/itemTree.ts';
import { simSeconds } from '@skelly/engine/internal/core/time.ts';
import { isReplayActionPayload } from '@skelly/engine/internal/game/replayCommands.ts';
import { Inventory, type Item } from '@skelly/engine/inventory';
import { BlockEntities, type Vec3 } from '@skelly/engine/world';
import { describe, expect, it } from 'vitest';
import { baseRegistry } from './baseRegistry.ts';

const base = baseRegistry();
const chargeId = 'fixture_face_charge';
const grenade = base.items.get('frag_grenade')!;
const registry = {
  ...base,
  items: new Map(base.items).set(chargeId, {
    ...grenade,
    id: chargeId,
    explosive: {
      ...grenade.explosive!,
      fuseSimSeconds: simSeconds(5),
      blast: { ...grenade.explosive!.blast, materialTargets: 'face-neighbours' as const },
    },
  }),
};
const anchor: FaceAnchor = { kind: 'cell', cell: [0, 0, 0], point: [0.5, 0.5, 0], normal: [0, 0, -1] };
const environment = { blockSize: 0.5, isTerrain: (x: number, y: number, z: number) => x === 0 && y === 0 && z === 0 };
const fixture = () => {
  const inventory = new Inventory(registry);
  inventory.faceEnvironment = environment;
  const charge = inventory.create(chargeId);
  if (!inventory.add(charge, { kind: 'hand', side: 'right' })) {
    throw new Error('Cannot hold fixture charge');
  }
  const fuses = new Fuses(
    registry,
    {
      items: () => [...inventory.items()].map(({ item }) => item),
      resolve: (uid) => inventory.itemByUid(uid),
    },
    () => undefined,
  );
  return { inventory, charge, fuses };
};

describe('face-owned charges', () => {
  it('previews without acquiring and transfers the same item hand to face to hand', () => {
    const { inventory, charge } = fixture();
    const target = { kind: 'face' as const, anchor };
    expect(inventory.plan(charge, target).ok).toBe(true);
    expect(inventory.mounted).toEqual([]);
    expect(inventory.hands.right).toBe(charge);
    expect(inventory.move(charge, target).ok).toBe(true);
    expect(inventory.hands.right).toBeUndefined();
    expect([...inventory.items()].map(({ item }) => item.uid)).toEqual([charge.uid]);
    expect(inventory.locate(charge)?.kind).toBe('face');
    expect(inventory.move(charge, { kind: 'hand', side: 'right' }).ok).toBe(true);
    expect(inventory.mounted).toEqual([]);
    expect(inventory.hands.right).toBe(charge);
  });

  it('keeps the pin and owner on refused placement, and keeps pinned placement inert', () => {
    const { inventory, charge, fuses } = fixture();
    const target = { kind: 'face' as const, anchor: { ...anchor, cell: [4, 0, 0] as Vec3 } };
    expect(inventory.move(charge, target).ok).toBe(false);
    expect(inventory.hands.right).toBe(charge);
    expect(fuses.state(charge)).toBe('in');
    expect(inventory.move(charge, { kind: 'face', anchor }).ok).toBe(true);
    expect(fuses.advance(10, (item) => inventory.locate(item)?.kind === 'hand')).toEqual([]);
    expect(fuses.state(charge)).toBe('in');
  });

  it('restores a burning attached item through the sole item tree and recovery never resets its fuse', () => {
    const { inventory, charge, fuses } = fixture();
    expect(fuses.togglePin(charge)).toBe('pulled');
    expect(inventory.move(charge, { kind: 'face', anchor }).ok).toBe(true);
    fuses.advance(0.25, () => false);
    fuses.advance(1, () => false);
    const state = inventory.snapshotState();
    expect([...savedItemTree(state)].map(({ item }) => item.uid)).toEqual([charge.uid]);
    const resumed = Inventory.restoreState(registry, state);
    resumed.faceEnvironment = environment;
    const restored = resumed.itemByUid(charge.uid)!;
    const continued = new Fuses(
      registry,
      {
        items: () => [...resumed.items()].map(({ item }) => item),
        resolve: (uid) => resumed.itemByUid(uid),
      },
      () => undefined,
    );
    expect(restored.fuseRemainingSimSeconds).toBe(charge.fuseRemainingSimSeconds);
    expect(resumed.move(restored, { kind: 'hand', side: 'left' }).ok).toBe(true);
    expect(continued.togglePin(restored)).toBe('burning');
    expect(continued.advance(1, () => true)).toEqual([]);
    expect(restored.fuseRemainingSimSeconds).toBe(charge.fuseRemainingSimSeconds! - 1);
    expect(continued.advance(10, () => true)).toEqual([restored]);
    expect(resumed.consume(restored)).toBe(true);
    expect(resumed.itemByUid(charge.uid)).toBeUndefined();
    expect(resumed.mounted).toEqual([]);
  });

  it('restores a burning charge on a piece into the shared piece store play passes, which is empty until restore', () => {
    const { inventory, charge, fuses } = fixture();
    const piece = inventory.entities.add({
      type: 'crate',
      pos: [2, 0, 0],
      size: registry.furniture.get('crate')!.size,
      facing: 'n',
    })!;
    fuses.togglePin(charge);
    expect(
      inventory.move(charge, {
        kind: 'face',
        anchor: { kind: 'piece', uid: piece.uid, part: 'body', box: 0, point: [0.5, 0.5, 0], normal: [0, 0, -1] },
      }).ok,
    ).toBe(true);
    fuses.advance(1, () => false);
    const shared = new BlockEntities(registry);
    const resumed = Inventory.restoreState(registry, structuredClone(inventory.snapshotState()), shared);
    resumed.faceEnvironment = environment;
    expect(resumed.entities).toBe(shared);
    expect(resumed.mounted.map(({ item }) => item.uid)).toEqual([charge.uid]);
    expect(resumed.itemByUid(charge.uid)!.fuseRemainingSimSeconds).toBe(charge.fuseRemainingSimSeconds);
    expect(resumed.resolveFace(resumed.mounted[0]!.anchor)).toBeDefined();
  });

  it('rejects duplicate ownership and malformed or dangling saved supports', () => {
    const { inventory, charge } = fixture();
    expect(inventory.move(charge, { kind: 'face', anchor }).ok).toBe(true);
    const state = { ...structuredClone(inventory.snapshotState()) };
    state.hands.left = state.mounted[0]!.item;
    expect(() => Inventory.restoreState(registry, state)).toThrow('Duplicate item id');
    state.hands = {};
    state.mounted[0]!.anchor.normal = [0, 0, -0.5];
    expect(() => Inventory.restoreState(registry, state)).toThrow('Invalid mounted item');
    state.mounted[0]!.anchor = {
      kind: 'piece',
      uid: 999,
      part: 'leaf',
      box: 0,
      point: [0.5, 0.5, 0],
      normal: [0, 0, -1],
    };
    expect(() => Inventory.restoreState(registry, state)).toThrow('Missing mounted support');
  });

  it('resolves a door charge from the live leaf when it swings, not its occupied cells', () => {
    const { inventory, charge } = fixture();
    const door = [...registry.furniture.values()].find((definition) => definition.door && !definition.window)!;
    const piece = inventory.entities.add({ type: door.id, pos: [2, 0, 0], size: door.size, facing: 'n' })!;
    const leaf: FaceAnchor = {
      kind: 'piece',
      uid: piece.uid,
      part: 'leaf',
      box: 0,
      point: [0.75, 0.5, 0],
      normal: [0, 0, -1],
    };
    expect(inventory.move(charge, { kind: 'face', anchor: leaf }).ok).toBe(true);
    const before = inventory.resolveFace(leaf)!;
    expect(inventory.entities.setOpen(piece, true)).toBeUndefined();
    const after = inventory.resolveFace(leaf)!;
    expect(after.point).not.toEqual(before.point);
    expect(after.normal).not.toEqual(before.normal);
    expect(inventory.mounted[0]!.item).toBe(charge);
  });

  it('keeps a hatch charge on the same panel face as the hatch stands up open and lies back shut', () => {
    const { inventory } = fixture();
    const hatch = [...registry.furniture.values()].find((definition) => definition.door?.hatch)!;
    const piece = inventory.entities.add({ type: hatch.id, pos: [2, 0, 0], size: hatch.size, facing: 'n' })!;
    const top: FaceAnchor = {
      kind: 'piece',
      uid: piece.uid,
      part: 'leaf',
      box: 0,
      point: [0.5, 1, 0.5],
      normal: [0, 1, 0],
    };
    const shut = inventory.resolveFace(top)!;
    expect(inventory.entities.setOpen(piece, true)).toBeUndefined();
    const open = inventory.resolveFace(top)!;
    const panel = panelFor(piece, hatch, environment.blockSize);
    // The centre of the panel's broad face on the side the normal names, wherever the panel stands.
    const faceCentre = panel.center.map(
      (part, axis) =>
        (panel.pivot[axis]! + part + (open.normal[axis]! * panel.size[axis]!) / 2) / environment.blockSize,
    );
    expect(open.normal[1]).toBe(0);
    for (const [axis, part] of open.point.entries()) {
      expect(part).toBeCloseTo(faceCentre[axis]!);
    }
    expect(inventory.entities.setOpen(piece, false)).toBeUndefined();
    expect(inventory.resolveFace(top)).toEqual(shut);
  });

  it('records explicit anchors for replay and rejects impossible face coordinates', () => {
    const payload = { kind: 'inventory.move', itemUid: 1, count: 1, target: { kind: 'face', anchor } };
    expect(isReplayActionPayload(payload)).toBe(true);
    expect(
      isReplayActionPayload({ ...payload, target: { kind: 'face', anchor: { ...anchor, point: [0.5, 0.5, 0.2] } } }),
    ).toBe(false);
    const { inventory } = fixture();
    const recorded = inventory.targetState({ kind: 'face', anchor });
    expect(inventory.resolveTarget(recorded)).toEqual({ kind: 'face', anchor });
  });

  it('refuses a charge on the air of a shaped piece rather than manufacturing a body surface', () => {
    const { inventory } = fixture();
    const piece = inventory.entities.add({
      type: 'crate',
      pos: [2, 0, 0],
      size: registry.furniture.get('crate')!.size,
      facing: 'n',
    })!;
    expect(
      facePosition(
        { kind: 'piece', uid: piece.uid, part: 'body', box: 999, point: [0.5, 0.5, 0], normal: [0, 0, -1] },
        inventory.entities,
        0.5,
        () => false,
      ),
    ).toBeUndefined();
  });
});

const releaseFixture = () => {
  const result = fixture();
  const context: FurnitureMover = {
    inventory: result.inventory,
    terrainSolid: (_x, y) => y < 0,
    blockSize: 0.5,
    player: { pos: [30, 0, 30], vel: [0, 0, 0], halfWidth: 0.4, height: 3.6, onGround: true },
    others: [],
    stamina: 100,
  };
  result.inventory.releaseSupports = (loss) => releaseFaceSupports(context, loss);
  return { ...result, context };
};

const mountOnPiece = (inventory: Inventory, item: Item, uid: number, part: 'body' | 'leaf') => {
  const moved = inventory.move(item, {
    kind: 'face',
    anchor: { kind: 'piece', uid, part, box: 0, point: [0.5, 0.5, 0], normal: [0, 0, -1] },
  });
  if (!moved.ok) {
    throw new Error('Cannot mount fixture charge');
  }
};

const crateSupport = (inventory: Inventory) =>
  inventory.entities.add({
    type: 'crate',
    pos: [2, 0, 0],
    size: registry.furniture.get('crate')!.size,
    facing: 'n',
  })!;

describe('admitted face-support loss', () => {
  it('lands a burning charge when its piece is ruined without changing its UID or fuse', () => {
    const { inventory, charge, fuses, context } = releaseFixture();
    const piece = crateSupport(inventory);
    fuses.togglePin(charge);
    mountOnPiece(inventory, charge, piece.uid, 'body');
    fuses.advance(1, () => false);
    fuses.advance(1, () => false);
    const before = charge.fuseRemainingSimSeconds;
    expect(ruinFurniture(context, piece)).toContain(piece);
    expect(inventory.mounted).toEqual([]);
    expect(inventory.locate(charge)?.kind).toBe('pile');
    expect([...inventory.items()].filter(({ item }) => item.uid === charge.uid)).toHaveLength(1);
    expect(charge.fuseRemainingSimSeconds).toBe(before);
    expect(fuses.advance(10, () => false)).toEqual([charge]);
  });

  it('refuses ruin without changing the owner or fuse when a released charge has no landing', () => {
    const { inventory, charge, fuses, context } = releaseFixture();
    const piece = crateSupport(inventory);
    fuses.togglePin(charge);
    mountOnPiece(inventory, charge, piece.uid, 'body');
    fuses.advance(1, () => false);
    const before = inventory.snapshotState();
    const burning = charge.fuseRemainingSimSeconds;
    expect(ruinFurniture({ ...context, terrainSolid: () => true }, piece)).toBeUndefined();
    expect(inventory.snapshotState()).toEqual(before);
    expect(charge.fuseRemainingSimSeconds).toBe(burning);
  });

  it('refuses both carry admissions while charged and clears that refusal on ordinary recovery', () => {
    const { inventory, charge, context, fuses } = releaseFixture();
    const piece = crateSupport(inventory);
    fuses.togglePin(charge);
    mountOnPiece(inventory, charge, piece.uid, 'body');
    fuses.advance(1, () => false);
    const reason = inventory.entities.liftRefusal(piece);
    expect(reason).toBeDefined();
    const before = inventory.snapshotState();
    const { version } = inventory.entities;
    for (const floorLocked of [false, true]) {
      expect(liftFurniture(context, piece, floorLocked)).toBe(reason);
    }
    expect(() => inventory.entities.lift(piece)).toThrow(reason);
    expect(inventory.snapshotState()).toEqual(before);
    expect(inventory.entities.version).toBe(version);
    expect(inventory.move(charge, { kind: 'hand', side: 'right' }).ok).toBe(true);
    expect(inventory.entities.liftRefusal(piece)).toBeUndefined();
    expect(fuses.state(charge)).toBe('burning');
  });

  it('keeps an attachment on a surviving piece as it falls after its floor piece is ruined', () => {
    const { inventory, charge, context } = releaseFixture();
    const floor = crateSupport(inventory);
    const host = inventory.entities.add({
      type: floor.type,
      pos: [floor.pos[0], floor.pos[1] + floor.size[1], floor.pos[2]],
      size: [...floor.size],
      facing: 'n',
    })!;
    mountOnPiece(inventory, charge, host.uid, 'body');
    const support = inventory.mounted[0]!.anchor;
    const before = inventory.resolveFace(support)!;
    expect(ruinFurniture(context, floor)).toContain(floor);
    const after = inventory.resolveFace(support)!;
    expect(after.point[1]).toBeLessThan(before.point[1]);
    expect(after.piece).toBe(host);
    expect(inventory.locate(charge)?.kind).toBe('face');
    inventory.assertMountedSupports();
  });

  it('releases a broken leaf without detaching a charge from another surviving piece', () => {
    const { inventory, charge } = releaseFixture();
    const door = [...registry.furniture.values()].find((definition) => definition.door && !definition.window)!;
    const piece = inventory.entities.add({ type: door.id, pos: [5, 0, 0], size: door.size, facing: 'n' })!;
    mountOnPiece(inventory, charge, piece.uid, 'leaf');
    const frame = inventory.create(chargeId);
    expect(inventory.add(frame, { kind: 'hand', side: 'right' })).toBe(true);
    mountOnPiece(inventory, frame, crateSupport(inventory).uid, 'body');
    expect(inventory.entities.ruin(piece)).toBe('broken');
    expect(inventory.locate(charge)?.kind).toBe('pile');
    expect(inventory.locate(frame)?.kind).toBe('face');
    inventory.assertMountedSupports();
  });
});
