import { buildRegistry } from '@skelly/engine/content';
import { doorPanel } from '@skelly/engine/internal/core/blockEntities.ts';
import type { TemplateDef } from '@skelly/engine/internal/core/content.ts';
import { furnitureMoveStamina } from '@skelly/engine/internal/core/furnitureMove.ts';
import { pickFurniture } from '@skelly/engine/internal/core/furniturePick.ts';
import { handlingWeights } from '@skelly/engine/internal/core/inventory.ts';
import { couldFit } from '@skelly/engine/internal/core/items.ts';
import { shapeBlocks } from '@skelly/engine/internal/core/shapeSolid.ts';
import {
  cellsOf,
  compileTemplate,
  placedPieces,
  stampPlacement,
  type Turn,
} from '@skelly/engine/internal/core/templates.ts';
import { DOOR_ACTION, registerDoorAction } from '@skelly/engine/internal/game/doorAction.ts';
import { HandlingQueue, Inventory, ItemFactory, weightOf } from '@skelly/engine/inventory';
import { compareCodeUnits } from '@skelly/engine/packs';
import { reachTuning } from '@skelly/engine/sim';
import {
  BLOCK_SIZE,
  BlockEntities,
  type Body,
  Chunk,
  type Facing,
  panelFor,
  poseKey,
  searchTime,
} from '@skelly/engine/world';
import { FurnitureMeshes } from '@skelly/presentation/internal/render/furniture.ts';
import { Box3, type Group, InstancedMesh, Matrix4, type Mesh, type MeshLambertMaterial, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { baseRegistry } from './baseRegistry.ts';
import { FIXTURE_MATERIAL, fixtureBreach, fixtureMaterialSource } from './economyFixtures.ts';

const registry = baseRegistry();

const cubeCorners = (point: (x: number, y: number, z: number) => Vector3): Vector3[] => {
  const corners: Vector3[] = [];
  for (const x of [-0.5, 0.5]) {
    for (const y of [-0.5, 0.5]) {
      for (const z of [-0.5, 0.5]) {
        corners.push(point(x, y, z));
      }
    }
  }
  return corners;
};

const renderedCorners = (matrix: Matrix4): Vector3[] =>
  cubeCorners((x, y, z) => new Vector3(x, y, z).applyMatrix4(matrix));

const panelCorners = (box: ReturnType<typeof doorPanel>): Vector3[] =>
  cubeCorners((x, y, z) =>
    new Vector3(box.center[0] + x * box.size[0], box.center[1] + y * box.size[1], box.center[2] + z * box.size[2])
      .applyAxisAngle(new Vector3(0, 1, 0), box.rotationY)
      .add(new Vector3(...box.pivot)),
  );

const maxCornerError = (expected: Vector3[], actual: Vector3[]): number =>
  Math.max(...expected.map((point) => Math.min(...actual.map((other) => point.distanceTo(other)))));

const drawnPanelMatrix = (furniture: FurnitureMeshes, panel: Mesh, index: number, open: boolean): Matrix4 => {
  if (open) {
    return panel.matrixWorld;
  }
  const batch = furniture.group.children.find(
    (child): child is InstancedMesh =>
      child instanceof InstancedMesh && child.geometry === panel.geometry && child.material === panel.material,
  )!;
  const instance = new Matrix4();
  batch.getMatrixAt(index, instance);
  return instance.premultiply(batch.matrixWorld);
};

/** A cupboard next to a player in a hoodie, and a can of beans in the cupboard. */
const kitchen = () => {
  const inv = new Inventory(registry);
  const hoodie = inv.create('hoodie');
  inv.worn.torso = hoodie;
  const cupboard = inv.furnish({ type: 'kitchen_cupboard', pos: [0, 0, 0], size: [2, 2, 1], facing: 'n' }, [
    { type: 'canned_beans', count: 1, condition: 1 },
  ])!;
  const [beans] = cupboard.pockets![0]!.map((p) => p.item);
  return { inv, hoodie, cupboard, beans: beans! };
};

describe('furniture', () => {
  it('holds what worldgen rolled for it, once', () => {
    const { inv, cupboard, beans } = kitchen();
    expect(inv.locate(beans)).toMatchObject({ kind: 'furniture', entity: cupboard, pocket: 0 });
    expect(inv.furnish({ type: 'kitchen_cupboard', pos: [0, 0, 0], size: [2, 2, 1], facing: 'n' })).toBeUndefined();
    expect([...inv.entities.all]).toHaveLength(1);
    expect(inv.entities.at(1, 1, 0)).toBe(cupboard);
    expect(inv.entities.at(2, 0, 0)).toBeUndefined();
  });

  it('adds container contents to furniture mass and carry fatigue', () => {
    const { inv, cupboard, beans } = kitchen();
    const fullMassKg = inv.entities.massKg(cupboard)!;
    const fullCarry = furnitureMoveStamina(inv, cupboard, 'carry');
    const pile = { kind: 'pile', pos: [0, 0, 0] as [number, number, number] } as const;
    const furniture = { kind: 'furniture', entity: cupboard, pocket: 0 } as const;

    inv.entities.markSearched(cupboard);
    expect(inv.move(beans, pile).ok).toBe(true);
    const emptyMassKg = inv.entities.massKg(cupboard)!;
    const emptyCarry = furnitureMoveStamina(inv, cupboard, 'carry');
    expect(fullMassKg - emptyMassKg).toBeCloseTo(weightOf(registry, beans) / 1000);
    expect(emptyCarry).toBeLessThan(fullCarry);

    expect(inv.move(beans, furniture).ok).toBe(true);
    expect(inv.entities.massKg(cupboard)).toBeCloseTo(fullMassKg);
    expect(furnitureMoveStamina(inv, cupboard, 'carry')).toBe(fullCarry);
  });

  it('throws for required fixed stock that fits no pocket, and leaves out a rolled item', () => {
    const cupboard: Parameters<Inventory['furnish']>[0] = {
      type: 'kitchen_cupboard',
      pos: [0, 0, 0],
      size: [2, 2, 1],
      facing: 'n',
    };
    const { pockets } = registry.furniture.get('kitchen_cupboard')!.container!;
    const factory = new ItemFactory();
    const oversized = [...registry.items.keys()].find(
      (id) =>
        !pockets.some(
          ({ grid }) => !grid || couldFit(registry, { w: grid[0], h: grid[1] }, factory.create(registry, id)),
        ),
    );
    if (oversized === undefined) {
      throw new Error('fixture needs an item larger than the cupboard');
    }
    const loot = [{ type: oversized, count: 1, condition: 1 }];
    expect(new Inventory(registry).furnish(cupboard, loot)!.pockets!.flat()).toEqual([]);
    expect(() => new Inventory(registry).furnish(cupboard, loot, [], 1)).toThrow('does not fit');
  });

  it('has to be searched before anything moves in or out', () => {
    const { inv, hoodie, cupboard, beans } = kitchen();
    const toPocket = { kind: 'pocket', owner: hoodie, pocket: 0 } as const;
    expect(inv.plan(beans, toPocket)).toMatchObject({ ok: false, reason: expect.any(String) });
    const matches = inv.create('matches');
    inv.add(matches, toPocket);
    expect(inv.plan(matches, { kind: 'furniture', entity: cupboard, pocket: 0 })).toMatchObject({ ok: false });
    inv.entities.markSearched(cupboard);
    const plan = inv.plan(beans, toPocket);
    expect(plan.ok).toBe(true);
    const def = registry.furniture.get('kitchen_cupboard')!;
    const [w, h] = registry.items.get('canned_beans')!.size;
    const cells = w * h;
    const expected =
      def.container!.pockets[0]!.handlingSimSeconds +
      inv.pocketHandling(hoodie, 0) +
      2 * handlingWeights(registry).perCellSimSeconds * cells;
    expect(plan.ok && plan.durationSimSeconds).toBeCloseTo(expected);
  });

  it('counts a container item once when it is returned and taken again', () => {
    const { inv, cupboard, beans } = kitchen();
    inv.entities.markSearched(cupboard);
    const pile = { kind: 'pile', pos: [0, 0, 0] as [number, number, number] } as const;
    const furniture = { kind: 'furniture', entity: cupboard, pocket: 0 } as const;

    expect(inv.move(beans, pile).ok).toBe(true);
    expect(inv.move(beans, furniture).ok).toBe(true);
    expect(inv.move(beans, pile).ok).toBe(true);
    expect(inv.looted.get('canned_beans')).toBe(1);
  });

  it('carries the counted units through stack splits and counts new units only', () => {
    const { inv, cupboard } = kitchen();
    const nails = inv.create('nails', 20);
    const furniture = { kind: 'furniture', entity: cupboard, pocket: 0 } as const;
    const pile = { kind: 'pile', pos: [0, 0, 0] as [number, number, number] } as const;
    expect(inv.add(nails, furniture)).toBe(true);
    inv.entities.markSearched(cupboard);

    expect(inv.move(nails, pile, 8).ok).toBe(true);
    const firstTake = inv.pileAt(pile.pos)!.items.find(({ item }) => item.type === 'nails')!.item;
    expect(firstTake.lootedCount).toBe(8);
    expect(inv.move(firstTake, furniture).ok).toBe(true);
    expect(nails).toMatchObject({ count: 20, lootedCount: 8 });
    expect(inv.move(nails, pile, 5).ok).toBe(true);
    expect(inv.looted.get('nails')).toBe(8);

    expect(inv.move(nails, pile).ok).toBe(true);
    expect(inv.looted.get('nails')).toBe(20);
    expect(inv.pileAt(pile.pos)!.items.find(({ item }) => item.type === 'nails')!.item).toMatchObject({
      count: 20,
      lootedCount: 20,
    });
  });

  it('is out of reach when the game says so', () => {
    const { inv, hoodie, cupboard, beans } = kitchen();
    inv.entities.markSearched(cupboard);
    inv.canReachEntity = () => false;
    expect(inv.plan(beans, { kind: 'pocket', owner: hoodie, pocket: 0 })).toMatchObject({
      ok: false,
      reason: expect.any(String),
    });
  });

  it('searching takes a moment, longer for bigger containers', () => {
    const { inv, cupboard } = kitchen();
    const queue = new HandlingQueue(inv);
    queue.registerAction('test.search', () => {
      inv.entities.markSearched(cupboard);
    });
    const tuning = reachTuning(registry);
    const { minSimSeconds, maxSimSeconds } = tuning.search;
    const time = searchTime(registry.furniture.get('kitchen_cupboard')!, tuning);
    expect(time).toBeGreaterThanOrEqual(minSimSeconds);
    expect(time).toBeLessThan(searchTime(registry.furniture.get('wardrobe')!, tuning));
    expect(searchTime(registry.furniture.get('wardrobe')!, tuning)).toBeLessThanOrEqual(maxSimSeconds);
    queue.enqueueAction('test.search', 'Search', time, { entityUid: cupboard.uid });
    queue.tick(time - 0.1);
    expect(cupboard.searched).toBe(false);
    const { done } = queue.tick(0.2);
    expect(done).toHaveLength(1);
    expect(cupboard.searched).toBe(true);
  });

  it('tagged door jobs play open, close, and blocked-close sounds at the door centre', () => {
    const inv = new Inventory(registry);
    const door = inv.furnish({ type: 'wood_door', pos: [4, 0, 0], size: [2, 4, 1], facing: 'n' })!;
    const queue = new HandlingQueue(inv);
    const bodyAt = (pos: [number, number, number]): Body => ({
      pos,
      vel: [0, 0, 0],
      halfWidth: 0.2,
      height: 1.8,
      onGround: true,
    });
    let player = bodyAt([0, 0, 0]);
    const sounds: { event: string; position: [number, number, number] }[] = [];
    registerDoorAction({
      queue,
      inventory: inv,
      player: () => player,
      others: () => [],
      vehicleIn: () => false,
      playWorldSound: (event, position) => {
        sounds.push({ event, position: [...position] });
      },
      closeBlockedMessages: {
        player: 'fixture player blocks',
        other: 'fixture other blocks',
        vehicle: 'fixture vehicle blocks',
      },
    });
    const enqueue = (closing: boolean) =>
      queue.enqueueAction(DOOR_ACTION, 'Door', 0.1, { entityUid: door.uid, closing });

    enqueue(false);
    queue.tick(0.1);
    expect(door.open).toBe(true);
    expect(sounds).toEqual([{ event: 'door_open', position: [5, 2, 0.5] }]);

    enqueue(true);
    queue.tick(0.1);
    expect(door.open).toBe(false);
    expect(sounds[1]).toEqual({ event: 'door_close', position: [5, 2, 0.5] });

    enqueue(false);
    queue.tick(0.1);
    player = bodyAt([5, 0, 0.5]);
    enqueue(true);
    expect(queue.tick(0.1).failed[0]?.reason).toBe('fixture player blocks');
    expect(door.open).toBe(true);
    expect(sounds[3]).toEqual({ event: 'door_blocked_close', position: [5, 2, 0.5] });
  });

  it('doors stop you only while closed', () => {
    const inv = new Inventory(registry);
    const door = inv.furnish({ type: 'wood_door', pos: [4, 0, 0], size: [2, 4, 1], facing: 'n' })!;
    expect(inv.entities.isSolid(5, 3, 0)).toBe(true);
    inv.entities.setOpen(door, true);
    expect(inv.entities.isSolid(5, 3, 0)).toBe(false);
    const bed = inv.furnish({ type: 'bed', pos: [0, 0, 4], size: [2, 1, 4], facing: 'n' })!;
    expect(inv.entities.isSolid(0, 0, 4)).toBe(true);
    expect(bed.pockets).toBeUndefined();
  });

  it('picks a door by its panel and lets an open doorway ray reach furniture behind it', () => {
    const entities = new BlockEntities(registry);
    const door = entities.add({ type: 'wood_door', pos: [4, 1, 0], size: [2, 4, 1], facing: 'n' })!;
    const empty = () => false;
    const pick = (origin: [number, number, number], direction: [number, number, number], maxDistance: number) =>
      pickFurniture({ entities, origin, direction, maxDistance, blockSize: 0.5, isSolid: empty });
    const closedHit = pick([5, 3.24, 4], [0, 0, -1], 8);
    expect(closedHit).toBe(door);
    const closedOffPanel = pick([8, 3.24, 0.1], [-1, 0, 0], 8);
    expect(closedOffPanel).toBeUndefined();

    entities.setOpen(door, true);
    const swungHit = pick([8, 3.24, 1.5], [-1, 0, 0], 10);
    expect(swungHit).toBe(door);

    const fridge = entities.add({ type: 'fridge', pos: [5, 1, -4], size: [2, 4, 2], facing: 'n' })!;
    const throughDoor = pick([5, 3.24, 4], [0, 0, -1], 12);
    expect(throughDoor).toBe(fridge);
    expect(throughDoor).not.toBe(door);
    const stoppedByWall = pickFurniture({
      entities,
      origin: [5, 3.24, 4],
      direction: [0, 0, -1],
      maxDistance: 12,
      blockSize: 0.5,
      isSolid: (x, y, z) => x === 5 && y === 3 && z === 2,
    });
    expect(stoppedByWall).toBeUndefined();
  });

  it('draws every instance of a shaped furniture in one draw object', () => {
    const fixture = {
      id: 'fixture_shaped_furniture',
      name: 'Fixture shaped furniture',
      size: [1, 2, 1] as [number, number, number],
      color: '#123456',
      massKg: 1,
      breach: fixtureBreach(),
      material: FIXTURE_MATERIAL,
      shape: [
        { position: [0.1, 0, 0.1], size: [0.3, 0.5, 0.3] },
        { position: [0.6, 0.5, 0.1], size: [0.3, 0.5, 0.3] },
      ],
      solidFill: 0.01,
    };
    const { registry: fixtureRegistry, issues } = buildRegistry([
      fixtureMaterialSource(),
      { source: 'furniture-render-fixture.json', data: { furniture: [fixture] } },
    ]);
    expect(issues).toEqual([]);

    const entities = new BlockEntities(fixtureRegistry);
    for (const x of [0, 3, 6]) {
      entities.add({ type: fixture.id, pos: [x, 0, 0], size: fixture.size, facing: 'n' });
    }
    const furniture = new FurnitureMeshes(BLOCK_SIZE);
    furniture.sync(entities);

    const [batch, ...rest] = furniture.group.children.filter((child) => child.type !== 'LineSegments');
    expect(rest).toEqual([]);
    expect(batch).toBeInstanceOf(InstancedMesh);
    const { count, geometry, material } = batch as InstancedMesh;
    expect(count).toBe(3);
    expect(geometry.groups).toEqual([]);
    expect(Array.isArray(material)).toBe(false);
  });

  // A one-cell-wide lamp drawn as a stem between a base and a shade must still stand in the way at every height, as the
  // plain box it replaced did: a stem too thin for `solidFill` would let bodies and shots through its middle.
  it('blocks every cell a one-cell-wide standing lamp fills', () => {
    const lamps = [...registry.furniture.values()].filter(
      ({ power, shape, solidFill, size: [width, height, depth] }) =>
        power?.light !== undefined &&
        shape !== undefined &&
        solidFill !== undefined &&
        width === 1 &&
        depth === 1 &&
        height > 1,
    );
    expect(lamps.length).toBeGreaterThan(0);
    for (const { id, shape, solidFill, size } of lamps) {
      const layers = shapeBlocks(shape!, solidFill!).map(([, y]) => y);
      expect([id, [...new Set(layers)].sort((a, b) => a - b)]).toEqual([id, [...new Array(size[1]).keys()]]);
    }
  });

  it('renders wall-mount shapes flush with the back face in every facing', () => {
    const fixture = {
      id: 'fixture_plaque',
      name: 'Fixture plaque',
      size: [1, 1, 1],
      color: '#99794c',
      breach: fixtureBreach(),
      material: FIXTURE_MATERIAL,
      mount: 'wall',
      solid: false,
      shape: [{ position: [0, 0, 0.875], size: [1, 1, 0.125] }],
    };
    const { registry: fixtureRegistry, issues } = buildRegistry([
      fixtureMaterialSource(),
      { source: 'plaque-render-fixture.json', data: { furniture: [fixture] } },
    ]);
    expect(issues).toEqual([]);
    for (const facing of ['n', 'e', 's', 'w'] as const) {
      const entities = new BlockEntities(fixtureRegistry);
      entities.add({ type: fixture.id, pos: [0, 0, 0], size: [1, 1, 1], facing });
      const furniture = new FurnitureMeshes(BLOCK_SIZE);
      furniture.sync(entities);
      const mesh = furniture.group.children.find((child) => child.type === 'Mesh')!;
      const bounds = new Box3().setFromObject(mesh);
      const depthAxis = facing === 'n' || facing === 's' ? 'z' : 'x';
      const faceAxis = depthAxis === 'z' ? 'x' : 'z';
      expect(bounds.max[depthAxis] - bounds.min[depthAxis]).toBeCloseTo(0.125 * BLOCK_SIZE);
      expect(bounds.max[faceAxis] - bounds.min[faceAxis]).toBeCloseTo(BLOCK_SIZE);
      if (facing === 'n' || facing === 'w') {
        expect(bounds.max[depthAxis]).toBeCloseTo(BLOCK_SIZE);
      } else {
        expect(bounds.min[depthAxis]).toBeCloseTo(0);
      }
    }
  });

  it('repaints a door leaf once a blow breaks it, on the view that already drew it intact', () => {
    const entities = new BlockEntities(registry);
    const door = entities.add({ type: 'wood_door', pos: [4, 1, 0], size: [2, 4, 1], facing: 'n' })!;
    const furniture = new FurnitureMeshes(BLOCK_SIZE);
    const colours = (): string[] => {
      const found: string[] = [];
      furniture.group.traverse((child) => {
        if ((child as Mesh).isMesh) {
          found.push(((child as Mesh).material as MeshLambertMaterial).color.getHexString());
        }
      });
      return found.sort(compareCodeUnits);
    };
    furniture.sync(entities);
    const intact = colours();
    for (let blows = 0; entities.bash(door, { strength: 1e6, kind: 'blunt' }) !== 'broken'; blows++) {
      expect(blows).toBeLessThan(1000);
    }
    furniture.sync(entities);
    expect(colours()).not.toEqual(intact);
  });

  it('repaints a door leaf damaged short of breaking, on the view that already drew it intact', () => {
    const entities = new BlockEntities(registry);
    const door = entities.add({ type: 'wood_door', pos: [4, 1, 0], size: [2, 4, 1], facing: 'n' })!;
    const furniture = new FurnitureMeshes(BLOCK_SIZE);
    const colours = (): string[] => {
      const found: string[] = [];
      furniture.group.traverse((child) => {
        if ((child as Mesh).isMesh) {
          found.push(((child as Mesh).material as MeshLambertMaterial).color.getHexString());
        }
      });
      return found.sort(compareCodeUnits);
    };
    furniture.sync(entities);
    const intact = colours();
    const { durability } = entities.defOf(door).breach;
    expect(entities.bash(door, { strength: durability * 0.8, kind: 'blunt' })).toBe('damaged');
    furniture.sync(entities);
    expect(door.broken).toBeUndefined();
    expect(colours()).not.toEqual(intact);
  });

  it('keeps a drawn door leaf when a blow leaves its look unchanged', () => {
    const entities = new BlockEntities(registry);
    const door = entities.add({ type: 'wood_door', pos: [4, 1, 0], size: [2, 4, 1], facing: 'n' })!;
    const { durability, minimumStrength } = entities.defOf(door).breach;
    const furniture = new FurnitureMeshes(BLOCK_SIZE);
    entities.bash(door, { strength: durability * 0.8, kind: 'blunt' });
    furniture.sync(entities);
    const [drawn] = furniture.group.children;
    const { standing } = entities;
    expect(entities.bash(door, { strength: minimumStrength, kind: 'blunt' })).toBe('damaged');
    expect(entities.standing).toBe(standing);
    furniture.sync(entities);
    expect(furniture.group.children[0]).toBe(drawn);
  });

  it('touches only the mesh of the piece that changed, and frees a removed piece', () => {
    const entities = new BlockEntities(registry);
    const crate = entities.add({ type: 'crate', pos: [0, 0, 0], size: [2, 2, 2], facing: 'n' })!;
    const furniture = new FurnitureMeshes(BLOCK_SIZE);
    furniture.sync(entities);
    const [drawnCrate] = furniture.group.children;
    const door = entities.add({ type: 'wood_door', pos: [4, 1, 0], size: [2, 4, 1], facing: 'n' })!;
    furniture.sync(entities);
    const before = [...furniture.group.children];

    const { durability } = entities.defOf(door).breach;
    expect(entities.bash(door, { strength: durability * 0.8, kind: 'blunt' })).toBe('damaged');
    furniture.sync(entities);
    const after = [...furniture.group.children];
    expect(after).toContain(drawnCrate);
    expect(before.filter((child) => !after.includes(child))).toHaveLength(1);
    expect(after.filter((child) => !before.includes(child))).toHaveLength(1);

    entities.remove(crate);
    furniture.sync(entities);
    expect(furniture.group.children).not.toContain(drawnCrate);
    expect(furniture.group.children).toHaveLength(after.length - 1);
  });

  it("repaints a piece that isn't a door only when its damage crosses into another of its material's steps", () => {
    const entities = new BlockEntities(registry);
    const { uid } = entities.add({ type: 'crate', pos: [0, 0, 0], size: [2, 2, 2], facing: 'n' })!;
    const def = entities.defOf(entities.byUid(uid)!);
    const steps = registry.furnitureMaterials.get(def.material)?.damaged ?? [];
    if (steps.length < 2) {
      throw new Error(`the crate's material "${def.material}" needs two damage steps for this test`);
    }
    const furniture = new FurnitureMeshes(BLOCK_SIZE);
    /** The crate's pose key and drawn colour once its saved damage is this share of its durability. */
    const drawnAt = (fraction: number) => {
      const state = entities.snapshotState();
      entities.restoreState({
        ...state,
        entities: state.entities.map(({ damage: _saved, ...saved }) =>
          saved.uid === uid && fraction > 0 ? { ...saved, damage: fraction * def.breach.durability } : saved,
        ),
      });
      const piece = entities.byUid(uid)!;
      furniture.sync(entities);
      const mesh = furniture.group.children[0] as Mesh;
      return {
        pose: poseKey(piece, entities.wearOf(piece)),
        colour: (mesh.material as MeshLambertMaterial).color.getHexString(),
      };
    };
    const intact = drawnAt(0);
    const first = drawnAt(steps[0]!.from);
    const deeperInFirst = drawnAt((steps[0]!.from + steps[1]!.from) / 2);
    const second = drawnAt(steps[1]!.from);
    expect(first.colour).not.toBe(intact.colour);
    expect(deeperInFirst).toEqual(first);
    expect(second.pose).not.toBe(first.pose);
    expect(second.colour).not.toBe(first.colour);
  });

  it('picks a closed body-door container only through its visible door, not its body', () => {
    const fixture = {
      id: 'fixture_safe',
      name: 'Fixture safe',
      size: [3, 2, 2],
      color: '#59656a',
      breach: fixtureBreach(),
      material: FIXTURE_MATERIAL,
      container: { pockets: [{ grid: [2, 2], handlingSimSeconds: 1 }] },
      door: { handlingSimSeconds: 0.5, methods: {} },
      shape: [{ position: [0, 0, 0], size: [3, 2, 2] }],
    };
    const { registry: fixtureRegistry, issues } = buildRegistry([
      fixtureMaterialSource(),
      { source: 'safe-pick-fixture.json', data: { furniture: [fixture] } },
    ]);
    expect(issues).toEqual([]);
    const entities = new BlockEntities(fixtureRegistry);
    const safe = entities.add({ type: fixture.id, pos: [4, 1, 8], size: [3, 2, 2], facing: 'n' })!;
    const pick = (origin: [number, number, number], direction: [number, number, number], maxDistance: number) =>
      pickFurniture({ entities, origin, direction, maxDistance, blockSize: BLOCK_SIZE, isSolid: () => false });
    expect(pick([5.5, 2.5, 7], [0, 0, 1], 3)).toBe(safe);
    expect(pick([3, 2, 9], [1, 0, 0], 3)).toBeUndefined();
    expect(pick([5.5, 2.5, 11], [0, 0, -1], 6)).toBeUndefined();
  });

  it('moves the affordance onto the open door panel and follows open state without a new selection', () => {
    const definition = registry.furniture.get('wood_door')!;
    const entities = new BlockEntities(registry);
    const door = entities.add({ type: definition.id, pos: [4, 1, 8], size: definition.size, facing: 'n' })!;
    const furniture = new FurnitureMeshes(BLOCK_SIZE);
    const marker = furniture.group.children[0]!;

    furniture.mark(door, definition);
    const closedPosition = marker.position.clone();
    entities.setOpen(door, true);
    furniture.mark(door, definition);
    expect(marker.position.distanceTo(closedPosition)).toBeGreaterThan(0.1);
    const panel = panelFor(door, definition, BLOCK_SIZE);
    const expected = new Vector3(
      panel.pivot[0] + panel.center[0] * Math.cos(panel.rotationY) + panel.center[2] * Math.sin(panel.rotationY),
      panel.pivot[1] + panel.center[1],
      panel.pivot[2] - panel.center[0] * Math.sin(panel.rotationY) + panel.center[2] * Math.cos(panel.rotationY),
    );
    expect(marker.position.distanceTo(expected)).toBeLessThan(0.001);
    entities.setOpen(door, false);
    furniture.mark(door, definition);
    expect(marker.position.distanceTo(closedPosition)).toBeLessThan(0.001);
  });

  it('keeps the open HQ safe body solid and pickable while its door swings outward', () => {
    const definition = registry.furniture.get('camp_hq_safe')!;
    const entities = new BlockEntities(registry);
    const safe = entities.add({ type: definition.id, pos: [4, 1, 8], size: definition.size, facing: 'n' })!;
    entities.setOpen(safe, true);

    expect(entities.blocks(safe)).toBe(true);
    expect(entities.isSolid(5, 2, 8)).toBe(true);
    expect(
      pickFurniture({
        entities,
        origin: [5.5, 2.5, 7],
        direction: [0, 0, 1],
        maxDistance: 3,
        blockSize: BLOCK_SIZE,
        isSolid: () => false,
      }),
    ).toBe(safe);

    const furniture = new FurnitureMeshes(BLOCK_SIZE);
    furniture.sync(entities);
    furniture.group.updateMatrixWorld(true);
    const assembly = furniture.group.children[0] as Group;
    const bodyBounds = new Box3().setFromObject(assembly.children[0]!);
    const door = assembly.children[1] as Group;
    const panelBounds = new Box3().setFromObject(door.children[0]!);
    expect(panelBounds.max.x).toBeLessThan(bodyBounds.min.x);
    expect(panelBounds.max.z).toBeLessThanOrEqual(bodyBounds.min.z);
  });

  it('picks a non-solid container only where its low shape is drawn', () => {
    const fixture = {
      id: 'fixture_body',
      name: 'Fixture body',
      size: [4, 2, 2],
      color: '#554f43',
      massKg: 1,
      breach: fixtureBreach(),
      material: FIXTURE_MATERIAL,
      solid: false,
      container: { pockets: [{ grid: [6, 4], handlingSimSeconds: 1.2 }] },
      shape: [{ position: [0, 0, 0], size: [4, 0.5, 2] }],
    };
    const { registry: fixtureRegistry, issues } = buildRegistry([
      fixtureMaterialSource(),
      { source: 'body-fixture.json', data: { furniture: [fixture] } },
    ]);
    expect(issues).toEqual([]);
    const entities = new BlockEntities(fixtureRegistry);
    const corpse = entities.add({ type: fixture.id, pos: [4, 1, 8], size: [4, 2, 2], facing: 'n' })!;
    const pick = (height: number) =>
      pickFurniture({
        entities,
        origin: [5.5, height, 6],
        direction: [0, 0, 1],
        maxDistance: 4,
        blockSize: BLOCK_SIZE,
        isSolid: (x, y, z) => entities.isSolid(x, y, z),
      });

    expect(entities.at(5, 1, 8)).toBe(corpse);
    expect(entities.isSolid(5, 1, 8)).toBe(false);
    expect(pick(2.5)).toBeUndefined();
    expect(pick(1.5)).toBe(corpse);
  });

  it('shares the renderer door-panel transform with the core box within 1 mm for every facing/state', () => {
    const entities = new BlockEntities(registry);
    const facings: Facing[] = ['n', 'e', 's', 'w'];
    const doors = facings.map(
      (facing, index) =>
        entities.add({
          type: 'wood_door',
          pos: [index * 4, 1, 0],
          size: facing === 'n' || facing === 's' ? [2, 4, 1] : [1, 4, 2],
          facing,
        })!,
    );
    const furniture = new FurnitureMeshes(0.5);
    for (const open of [false, true]) {
      for (const door of doors) {
        entities.setOpen(door, open);
      }
      furniture.sync(entities);
      furniture.group.updateMatrixWorld(true);
      for (let index = 0; index < doors.length; index++) {
        const door = doors[index]!;
        const box = doorPanel(door, 0.5);
        const standalone = furniture.pieceMesh(door, registry.furniture.get(door.type)!) as import('three').Group;
        standalone.updateMatrixWorld(true);
        const panel = standalone.children[0] as import('three').Mesh;
        // A detailed leaf is built in its own hinge frame: its core slab spans the panel's length and height, and its
        // depth is the panel's thin side.
        const { max } = panel.geometry.boundingBox!;
        const slab = new Matrix4().makeScale(2 * max.x, 2 * max.y, Math.min(...box.size));
        const matrix = drawnPanelMatrix(furniture, panel, index, open);
        const error = maxCornerError(panelCorners(box), renderedCorners(matrix.clone().multiply(slab)));
        expect(error, `${door.facing} door ${open ? 'open' : 'closed'}`).toBeLessThan(0.001);
      }
    }
  });
});

describe('templates', () => {
  /** An asymmetric template: an L of blocks, and a wardrobe facing east. */
  const template: TemplateDef = {
    id: 'l_shape',
    lootContext: { usage: ['Residential'], tier: 'Tier1' },
    size: [3, 5, 2],
    palette: { '#': 'brick', '.': 'air', R: { furniture: 'wardrobe', facing: 'e', loot: 'wardrobe' } },
    layers: [
      ['##.', '#..'],
      ['R..', 'R..'],
      ['R..', 'R..'],
      ['R..', 'R..'],
      ['R..', 'R..'],
    ],
  };

  it('turns by quarter turns: stamped blocks and pieces agree', () => {
    const compiled = compileTemplate(registry, template);
    expect(compiled.pieces).toEqual([
      { furniture: 'wardrobe', loot: 'wardrobe', facing: 'e', pos: [0, 1, 0], size: [1, 4, 2] },
    ]);
    const brick = registry.blockIds.get('brick')!;
    const facings = ['e', 's', 'w', 'n'];
    for (const turn of [0, 1, 2, 3] as Turn[]) {
      const chunk = new Chunk(0, 0, 0);
      const placement = { template: compiled, origin: [4, 2, 4] as [number, number, number], turn };
      stampPlacement(chunk, placement);
      const bricks = [...cellsOf([12, 1, 12])]
        .filter(([x, , z]) => chunk.get(x, 2, z) === brick)
        .map(([x, , z]) => [x, z] as const);
      // Three bricks in an L inside the turned 3 × 2 (or 2 × 3) footprint.
      expect(bricks).toHaveLength(3);
      const [piece] = placedPieces(placement);
      expect(piece!.facing).toBe(facings[turn]);
      const size = turn % 2 === 0 ? [1, 4, 2] : [2, 4, 1];
      expect(piece!.size).toEqual(size);
      // The wardrobe stands on the column where the template's corner brick is.
      const { pos } = piece!;
      const corner = bricks.find(
        ([x, z]) => x >= pos[0] && x < pos[0] + size[0]! && z >= pos[2] && z < pos[2] + size[2]!,
      );
      expect(corner, `turn ${turn}`).toBeDefined();
    }
  });
});
