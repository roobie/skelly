import type { FurnitureDef, Registry } from '@skelly/engine/content';
import {
  advanceFloorLockedPlacement,
  commitFurnitureSlide,
  type FurnitureMover,
  furnitureMoveStamina,
  liftFurniture,
  movableRefusal,
  placeFurniture,
  placement,
  planFurnitureSlide,
  slidableFurniture,
  slideDestination,
  slideFurniture,
  tipCarried,
  turnCarried,
} from '@skelly/engine/internal/core/furnitureMove.ts';
import { ATTRIBUTE_AVERAGE } from '@skelly/engine/internal/core/modifiers.ts';
import { simSeconds } from '@skelly/engine/internal/core/time.ts';
import { Inventory } from '@skelly/engine/inventory';
import { decodeSave, type SaveSnapshot } from '@skelly/engine/save';
import { createSession, IDLE } from '@skelly/engine/session';
import { Character, reachTuning } from '@skelly/engine/sim';
import { makeScale, type Vec3, World } from '@skelly/engine/world';
import { CarriedPiece } from '@skelly/presentation/internal/render/carriedPiece.ts';
import { FurnitureMeshes } from '@skelly/presentation/internal/render/furniture.ts';
import { contentLookup } from '@skelly/presentation/ui';
import { Box3, InstancedMesh, Quaternion } from 'three';
import { describe, expect, it } from 'vitest';
import { stackActorFigureFiles } from './baseContentFiles.ts';
import { baseRegistry } from './baseRegistry.ts';
import { fixtureIds } from './fixtures/capabilityIds.ts';
import { encodeFixture, formatVersion } from './snapshotTestSupport.ts';

const base = baseRegistry();
const template = base.furniture.get('crate')!;
const liftKg = base.inventory.get(fixtureIds.player)!.furnitureMove.lift.averageKg;
const registry: Registry = {
  ...base,
  furniture: new Map([
    ...base.furniture,
    [
      'slide_fixture_small',
      {
        ...template,
        id: 'slide_fixture_small',
        size: [1, 1, 1] as Vec3,
        shape: [{ position: [0, 0, 0] as Vec3, size: [1, 1, 1] as Vec3 }],
        solidFill: 0.1,
        massKg: liftKg / 2,
      },
    ],
    [
      'slide_fixture',
      {
        ...template,
        id: 'slide_fixture',
        size: [4, 4, 2] as Vec3,
        shape: [{ position: [0, 0, 0] as Vec3, size: [4, 4, 2] as Vec3 }],
        solidFill: 0.1,
        massKg: liftKg * 4,
      },
    ],
    [
      'slide_fixture_edge',
      {
        ...template,
        id: 'slide_fixture_edge',
        size: [1, 1, 1] as Vec3,
        shape: [{ position: [0, 0, 0] as Vec3, size: [1, 1, 1] as Vec3 }],
        solidFill: 0.1,
        massKg: liftKg * 4,
      },
    ],
    [
      'slide_fixture_wide',
      {
        ...template,
        id: 'slide_fixture_wide',
        size: [2, 1, 1] as Vec3,
        shape: [{ position: [0, 0, 0] as Vec3, size: [2, 1, 1] as Vec3 }],
        solidFill: 0.1,
        massKg: liftKg * 4,
      },
    ],
  ]),
};
const spec = { type: 'slide_fixture', pos: [5, 1, 5] as Vec3, size: [4, 4, 2] as Vec3, facing: 'n' as const };
const tuning = registry.inventory.get(fixtureIds.player)!.furnitureMove.slide;
const messages = registry.ui.get(fixtureIds.ui)!.furnitureMoveMessages;
const player = () => ({ pos: [3, 1, 6] as Vec3, vel: [0, 0, 0] as Vec3, halfWidth: 0.4, height: 3.6, onGround: true });
const fixture = (content = registry) => {
  const inventory = new Inventory(content);
  const entity = inventory.furnish(spec)!;
  const mover: FurnitureMover = {
    inventory,
    player: player(),
    blockSize: 0.5,
    others: [],
    stamina: 100,
    terrainSolid: (_x, y) => y === 0,
  };
  return { inventory, entity, mover };
};

const runtime = (restore?: SaveSnapshot, spawn = player().pos) => {
  const world = new World();
  const stone = registry.blockIds.get('stone')!;
  if (!restore) {
    for (let x = 0; x < 16; x++) {
      for (let z = 0; z < 16; z++) {
        world.setBlock(x, 0, z, stone);
      }
    }
  }
  let walking = false;
  const solid = (x: number, y: number, z: number) => registry.blocks[world.getBlock(x, y, z)]?.solid === true;
  const session = createSession({
    registry,
    actorFigureFiles: stackActorFigureFiles(registry),
    world,
    isSolid: solid,
    isOpaque: solid,
    scale: makeScale(0.5),
    seed: 7,
    start: 43_200,
    spawn,
    ready: () => true,
    ...(restore ? { restore } : {}),
    controls: {
      active: () => true,
      intent: () => (walking ? { ...IDLE, right: 1, walk: true } : IDLE),
      yaw: () => 0,
      pitch: () => 0,
      walking: () => false,
      descending: () => false,
    },
    audio: { play: () => undefined },
    notice: () => undefined,
    onRead: () => undefined,
  });
  const advance = (seconds: number) => {
    session.sim.paused = false;
    for (let frame = 0; frame < Math.ceil(seconds * 60); frame++) {
      session.frame(1 / 60);
    }
  };
  return {
    session,
    world,
    advance,
    setWalking: (value: boolean) => {
      walking = value;
    },
  };
};

describe('shared furniture spatial planner', () => {
  const space = (mover: FurnitureMover) => ({
    inventory: mover.inventory,
    terrainSolid: mover.terrainSolid,
    blockSize: mover.blockSize,
    bodies: [mover.player, ...mover.others],
  });

  it.each([
    { source: [3, 1, 6], direction: [1, 0] },
    { source: [11, 1, 6], direction: [-1, 0] },
    { source: [7, 1, 3], direction: [0, 1] },
    { source: [7, 1, 9], direction: [0, -1] },
    { source: [5, 1, 4], direction: [1, 0] },
  ] as const)('takes the dominant direction away from $source, with x winning ties', ({ source, direction }) => {
    const { entity, mover } = fixture();
    const destination = slideDestination({ pos: [...source] }, entity);
    expect(destination).toEqual([entity.pos[0] + direction[0], entity.pos[1], entity.pos[2] + direction[1]]);
    const context = space(mover);
    const plan = planFurnitureSlide(context, entity, [destination[0] - entity.pos[0], destination[2] - entity.pos[2]]);
    expect(plan).not.toBeTypeOf('string');
    if (typeof plan === 'string') {
      throw new Error(plan);
    }
    commitFurnitureSlide(context, plan);
    expect(entity.pos).toEqual(destination);
  });

  it('has no player reach, stamina or carry-instead admission and publishes changed obstruction on commit only', () => {
    const { inventory, mover } = fixture();
    const entity = inventory.furnish({ type: 'slide_fixture_small', pos: [20, 1, 20], size: [1, 1, 1], facing: 'n' })!;
    expect(slideFurniture({ ...mover, stamina: 0 }, entity, 'push')).toBe(messages.carryInstead);
    inventory.canReachEntity = () => false;
    const context = space(mover);
    const mark = inventory.entities.standing;
    const plan = planFurnitureSlide(context, entity, [1, 0]);
    expect(plan).not.toBeTypeOf('string');
    expect(inventory.entities.standingChangesSince(mark)).toEqual([]);
    expect(inventory.entities.filling(20, 1, 20)).toBe(entity);
    if (typeof plan === 'string') {
      throw new Error(plan);
    }
    commitFurnitureSlide(context, plan);
    expect(inventory.entities.standingChangesSince(mark)).toContain(entity);
    expect(inventory.entities.filling(20, 1, 20)).toBeUndefined();
    expect(inventory.entities.filling(21, 1, 20)).toBe(entity);
  });

  it.each(['body', 'wall', 'piece', 'work', 'fixed', 'mounted', 'partial', 'unsupported'] as const)(
    'refuses %s without committing or crushing',
    (obstacle) => {
      const content =
        obstacle === 'mounted'
          ? {
              ...registry,
              furniture: new Map(registry.furniture).set(spec.type, {
                ...registry.furniture.get(spec.type)!,
                mount: 'wall' as const,
              }),
            }
          : registry;
      const setup = fixture(content);
      const { inventory, mover } = setup;
      const entity =
        obstacle === 'fixed' ? inventory.furnish({ ...spec, pos: [20, 1, 20], fixed: true })! : setup.entity;
      const context = {
        ...space(mover),
        bodies: [] as ReturnType<typeof player>[],
        crush: () => {
          throw new Error('refused plan crushed a body');
        },
        beforeRelocate: () => {
          throw new Error('refused plan notified relocation');
        },
      };
      switch (obstacle) {
        case 'body':
          context.bodies.push({ ...player(), pos: [9.5, 1, 6] });
          break;
        case 'wall':
          context.terrainSolid = (x, y, z) => y === 0 || (x === 9 && y === 1 && z === 5);
          break;
        case 'piece':
          expect(
            inventory.furnish({ type: 'slide_fixture_small', pos: [9, 1, 5], size: [1, 1, 1], facing: 'n' }),
          ).toBeDefined();
          break;
        case 'work':
          inventory.entities.hostWork(entity, inventory.create('canned_beans'));
          break;
        case 'partial':
          context.terrainSolid = (x, y) => y === 0 && x < 9;
          break;
        case 'unsupported':
          context.terrainSolid = () => false;
          break;
        default:
          break;
      }
      const before = [...entity.pos];
      const mark = inventory.entities.standing;
      const expected = {
        body: messages.otherInWay,
        work: messages.reserved,
        mounted: messages.fastened,
        fixed: messages.fastened,
        partial: messages.floorOnly,
        unsupported: messages.floorOnly,
        wall: messages.taken,
        piece: messages.taken,
      }[obstacle];
      expect(planFurnitureSlide(context, entity, [1, 0])).toBe(expected);
      expect(entity.pos).toEqual(before);
      expect(inventory.entities.standingChangesSince(mark)).toEqual([]);
    },
  );

  it('blocks a body at the crossed cell boundary even for a thin drawn placement', () => {
    const type = 'slide_fixture_small';
    const content: Registry = {
      ...registry,
      furniture: new Map(registry.furniture).set(type, {
        ...registry.furniture.get(type)!,
        shape: [{ position: [0, 0, 0], size: [0.1, 1, 1] }],
      }),
    };
    const { inventory, mover } = fixture(content);
    const entity = inventory.furnish({ type, pos: [20, 1, 20], size: [1, 1, 1], facing: 'n' })!;
    const body = { ...player(), pos: [20.99, 1, 20.5] as Vec3, halfWidth: 0.05, height: 0.8 };
    expect(planFurnitureSlide({ ...space(mover), bodies: [body] }, entity, [1, 0])).toBe(messages.otherInWay);
  });
});

describe('floor furniture steps', () => {
  it('drains stamina faster for a heavier carried piece under the same content curve', () => {
    const lightInventory = new Inventory(registry);
    const light = lightInventory.furnish(spec)!;
    const heavierRegistry: Registry = {
      ...registry,
      furniture: new Map(registry.furniture).set(spec.type, {
        ...registry.furniture.get(spec.type)!,
        massKg: registry.furniture.get(spec.type)!.massKg! * 2,
      }),
    };
    const heavyInventory = new Inventory(heavierRegistry);
    const heavy = heavyInventory.furnish(spec)!;

    expect(furnitureMoveStamina(lightInventory, light, 'carry')).toBeLessThan(
      furnitureMoveStamina(heavyInventory, heavy, 'carry'),
    );
  });

  it('starts dragging a heavy piece within interaction reach', () => {
    const blockSize = 0.5;
    const reachCells = Math.ceil(reachTuning(registry).reachMetres / blockSize) - 1;
    const spawn: Vec3 = [spec.pos[0] - reachCells, spec.pos[1], spec.pos[2] + 1];
    const { session } = runtime(undefined, spawn);
    const entity = session.inventory.furnish(spec)!;

    expect(session.inventory.canReachEntity(entity)).toBe(true);
    expect(session.liftFurniture(entity.uid, true)).toBeUndefined();
  });

  it('cancels a drag at its last valid placement after the player walks away', () => {
    const { session, world, advance, setWalking } = runtime();
    const entity = session.inventory.furnish(spec)!;
    expect(session.liftFurniture(entity.uid, true)).toBeUndefined();
    const validAimed: Vec3 = [spec.pos[0] + 1, spec.pos[1], spec.pos[2] + 1];
    const valid = session.furniturePlacement(validAimed);
    expect(valid).toHaveProperty('pos');
    if (!('pos' in valid)) {
      throw new Error(valid.refusal);
    }
    const lastValid: Vec3 = [...valid.pos];
    session.entities.moveCarried(entity, valid.pos);
    const [lastX, lastY, lastZ] = lastValid;
    const reachCells = Math.ceil(reachTuning(registry).reachMetres / makeScale(0.5).blockSize);
    for (let x = lastX - reachCells; x < lastX + 4 * reachCells; x++) {
      world.setBlock(x, lastY, lastZ - 1, registry.blockIds.get('stone')!);
    }
    for (let z = lastZ - 1; z < lastZ + entity.size[2]; z++) {
      world.setBlock(lastX + entity.size[0], lastY, z, registry.blockIds.get('stone')!);
    }

    setWalking(true);
    for (let frame = 0; frame < 300 && session.entities.carrying(); frame++) {
      advance(1 / 60);
    }
    setWalking(false);
    expect(session.entities.carrying()).toBeUndefined();
    expect(entity.pos).toEqual(lastValid);
  });

  it('keeps floor-drag previews observational between simulation ticks', () => {
    const { session } = runtime();
    const entity = session.inventory.furnish(spec)!;
    expect(session.liftFurniture(entity.uid, true)).toBeUndefined();
    const { version } = session.entities;

    expect(session.furniturePlacement([spec.pos[0], spec.pos[1], spec.pos[2] - 1])).toHaveProperty('pos');
    expect(session.entities.version).toBe(version);
  });

  it('holds a floor-locked drag at a wall instead of setting it down beyond the wall', () => {
    const { inventory, entity, mover } = fixture();
    const aimed: Vec3 = [spec.pos[0] + 2, spec.pos[1], spec.pos[2] + 5];
    const wallZ = spec.pos[2] + 3;
    const reachCells = Math.ceil(reachTuning(registry).reachMetres / mover.blockSize) - 1;
    const pathMover: FurnitureMover = {
      ...mover,
      player: { ...mover.player, pos: [aimed[0] + reachCells, spec.pos[1], wallZ] },
      terrainSolid: (x, y, z) => y === 0 || (y === 1 && z === wallZ && x >= spec.pos[0] && x < aimed[0] + 2),
    };
    expect(liftFurniture(pathMover, entity, true)).toBeUndefined();

    for (let step = 0; step < reachCells; step++) {
      const result = advanceFloorLockedPlacement(pathMover, aimed);
      expect(result).toHaveProperty('pos');
      if (!('pos' in result)) {
        throw new Error(result.refusal);
      }
      inventory.entities.moveCarried(entity, result.pos);
    }

    expect(entity.pos[2] + entity.size[2]).toBeLessThanOrEqual(wallZ);
    expect(placeFurniture(pathMover, aimed)).toBeUndefined();
    expect(entity.pos[2] + entity.size[2]).toBeLessThanOrEqual(wallZ);
  });

  it('does not let a floor drag cut between blocked orthogonal steps', () => {
    const { entity, mover } = fixture();
    const aimed: Vec3 = [spec.pos[0] + 3, spec.pos[1], spec.pos[2] + 2];
    const reachCells = Math.ceil(reachTuning(registry).reachMetres / mover.blockSize) - 1;
    const cornerMover: FurnitureMover = {
      ...mover,
      player: { ...mover.player, pos: [aimed[0] + reachCells, spec.pos[1], aimed[2] + 1] },
      terrainSolid: (x, y, z) =>
        y === 0 ||
        (y === 1 &&
          ((x === spec.pos[0] + entity.size[0] && z === spec.pos[2]) || (x === spec.pos[0] && z === aimed[2]))),
    };
    expect(liftFurniture(cornerMover, entity, true)).toBeUndefined();

    expect(advanceFloorLockedPlacement(cornerMover, aimed)).toEqual({ pos: spec.pos });
  });

  it('drains carried furniture stamina only while the player moves', () => {
    const { session, advance, setWalking } = runtime();
    const entity = session.inventory.furnish(spec)!;
    expect(session.liftFurniture(entity.uid, true)).toBeUndefined();
    const held = session.sim.body.exertion.amount;

    advance(1);
    expect(session.sim.body.exertion.amount).toBe(held);

    setWalking(true);
    advance(1);
    expect(session.sim.body.exertion.amount).toBeLessThan(held);
  });

  it('uses the hold path without changing floor height for any aimed height', () => {
    for (const [height, aimedHeight] of [
      [-8, -40],
      [1, 0],
      [12, 3],
      [1, 50],
    ] as const) {
      const inventory = new Inventory(registry);
      const entity = inventory.furnish({ ...spec, pos: [5, height, 5] })!;
      const mover: FurnitureMover = {
        ...fixture().mover,
        inventory,
        player: { ...player(), pos: [3, height, 6] },
        terrainSolid: (_x, y) => y === height - 1,
      };
      expect(liftFurniture(mover, entity, true)).toBeUndefined();
      expect(inventory.entities.carrying()).toBe(entity);
      expect(inventory.liftRefusal()).toBe(messages.handsFull);
      expect(entity.pos[1]).toBe(height);
      const aimed: Vec3 = [8, aimedHeight, 6];
      const spot = placement(mover, aimed);
      expect(spot).toHaveProperty('pos');
      if (!('pos' in spot)) {
        throw new Error(spot.refusal);
      }
      expect(spot.pos[1]).toBe(height);
      const meshes = new FurnitureMeshes(mover.blockSize);
      const view = new CarriedPiece(
        inventory.entities,
        (piece, def) => meshes.pieceMesh(piece, def),
        registry.inventory.get(fixtureIds.player)!.furnitureMove.carriedView,
      );
      view.update(1, new Quaternion(), mover.blockSize, spot.pos);
      expect(view.group.children).toHaveLength(0);
      expect(new Box3().setFromObject(view.floorGroup).min.y).toBeCloseTo(height * mover.blockSize);
      inventory.entities.moveCarried(entity, spot.pos);
      expect(placeFurniture(mover, aimed)).toBeUndefined();
      expect(entity.pos[1]).toBe(height);
      expect(entity.pos[0]).not.toBe(spec.pos[0]);
      expect(inventory.entities.carrying()).toBeUndefined();
      expect(entity.floorLocked).toBeUndefined();
    }
  });
  it('keeps a dragged piece at its last valid preview when placement becomes invalid', () => {
    const { inventory, entity, mover } = fixture();
    expect(liftFurniture(mover, entity, true)).toBeUndefined();
    const meshes = new FurnitureMeshes(mover.blockSize);
    const view = new CarriedPiece(
      inventory.entities,
      (piece, def) => meshes.pieceMesh(piece, def),
      registry.inventory.get(fixtureIds.player)!.furnitureMove.carriedView,
    );
    const aimed: Vec3 = [spec.pos[0] + 3, spec.pos[1], spec.pos[2] + 1];

    view.update(1, new Quaternion(), mover.blockSize);
    expect(view.floorGroup.visible).toBe(true);
    expect(view.floorGroup.position.toArray()).toEqual([0, 0, 0]);
    const spot = placement(mover, aimed);
    expect(spot).toHaveProperty('pos');
    if (!('pos' in spot)) {
      throw new Error(spot.refusal);
    }
    view.update(1, new Quaternion(), mover.blockSize, spot.pos);
    const previewPosition = view.floorGroup.position.toArray();
    expect(previewPosition).not.toEqual([0, 0, 0]);

    expect(placement({ ...mover, terrainSolid: () => false }, aimed)).toHaveProperty('refusal');
    view.update(1, new Quaternion(), mover.blockSize);
    expect(view.floorGroup.position.toArray()).toEqual(previewPosition);
    expect(turnCarried(inventory)).toBeUndefined();
    view.update(1, new Quaternion(), mover.blockSize);
    expect(view.floorGroup.visible).toBe(true);
    expect(view.floorGroup.position.toArray()).toEqual(previewPosition);
    expect(placeFurniture(mover, aimed)).toBeUndefined();
  });

  it('turns and tips a dragged piece like a held one, and the level-floor check still guards setting down', () => {
    const { inventory, entity, mover } = fixture();
    expect(liftFurniture(mover, entity, true)).toBeUndefined();
    expect(turnCarried(inventory)).toBeUndefined();
    expect(entity.size).toEqual([spec.size[2], spec.size[1], spec.size[0]]);
    expect(tipCarried(inventory)).toBeUndefined();
    expect(entity.tip).toBeDefined();
    expect(placeFurniture({ ...mover, terrainSolid: () => false }, [8, 1, 6])).toBe(messages.floorOnly);
    expect(placeFurniture(mover, [8, 1, 6])).toBeUndefined();
    expect(entity.pos[1]).toBe(spec.pos[1]);
  });
  it('lets strength against mass decide whether a piece lifts or drags', () => {
    const average = fixture();
    expect(slidableFurniture(average.inventory, average.entity)).toBe(true);
    expect(movableRefusal(average.inventory, average.entity)).toBe(messages.tooHeavy);
    const strong = new Character(registry);
    strong.initializeAttributes({ strength: 100 * ATTRIBUTE_AVERAGE });
    const inventory = new Inventory(registry, undefined, undefined, strong);
    const entity = inventory.furnish(spec)!;
    expect(slidableFurniture(inventory, entity)).toBe(false);
    expect(movableRefusal(inventory, entity)).toBeUndefined();
  });
  it('lifts a piece too heavy at average once a debug write raises the attributes lift reads, on the next try', () => {
    const character = new Character(registry);
    const inventory = new Inventory(registry, undefined, undefined, character);
    const entity = inventory.furnish(spec)!;
    const mover = { ...fixture().mover, inventory };
    expect(liftFurniture(mover, entity)).toBe(messages.tooHeavy);
    const { lift } = registry.inventory.get(fixtureIds.player)!.furnitureMove;
    const raised = Object.keys(lift.attributes ?? {});
    expect(raised.length).toBeGreaterThan(0);
    for (const id of raised) {
      expect(character.setAttribute(id, 100 * ATTRIBUTE_AVERAGE)).toBe(true);
    }
    expect(liftFurniture(mover, entity)).toBeUndefined();
    expect(inventory.entities.carrying()).toBe(entity);
  });

  const fixedKinds: Record<string, Partial<FurnitureDef>> = {
    mount: { mount: 'wall' },
    door: { door: { handlingSimSeconds: simSeconds(0.5), methods: {} } },
    climbable: { climbable: { speedMetresPerSimSecond: 1 } },
    vehicle: {
      vehicle: { blueprint: [...registry.vehicleBlueprints.keys()][0]!, removed: [], solidFill: 0.5 },
    },
    scenarioGoal: { scenarioGoal: true },
  };
  it.each(Object.entries(fixedKinds))(
    'keeps a fixture too heavy to lift with %s out of the movement selector',
    (_field, fields) => {
      const inventory = new Inventory({
        ...registry,
        furniture: new Map(registry.furniture).set('slide_fixture', {
          ...registry.furniture.get('slide_fixture')!,
          ...fields,
        }),
      });
      const entity = inventory.furnish(spec)!;
      expect(entity).toBeDefined();
      expect(slidableFurniture(inventory, entity)).toBe(false);
    },
  );

  it.each(['push'] as const)(
    'finishes one timed %s step with stamina and audible noise, without occupying hands',
    (way) => {
      const { session, advance } = runtime();
      const entity = session.inventory.furnish(spec)!;
      const before = session.sim.body.exertion.amount;
      expect(session.slideFurniture(entity.uid, way)).toBeUndefined();
      advance(tuning.stepSimSeconds / 2);
      expect(entity.pos).toEqual(spec.pos);
      advance(tuning.stepSimSeconds / 2);
      expect(entity.pos).toEqual([6, 1, 5]);
      expect(session.sim.body.exertion.amount).toBeLessThan(before);
      expect(session.playerAudio.vocalNoise?.radiusMetres).toBeGreaterThan(
        registry.sounds.get('furniture_scrape')!.noise.radiusMetres,
      );
      expect(session.entities.carrying()).toBeUndefined();
      expect(session.entities.isSolid(...entity.pos)).toBe(true);
      const vacated: Vec3 = [5, 1, 5];
      expect(session.entities.isSolid(...vacated)).toBe(false);
    },
  );

  it('refuses a blocked step atomically, including a wall added while the action is underway', () => {
    const { session, world, advance } = runtime();
    const entity = session.inventory.furnish(spec)!;
    expect(session.slideFurniture(entity.uid, 'push')).toBeUndefined();
    world.setBlock(9, 1, 5, registry.blockIds.get('stone')!);
    advance(tuning.stepSimSeconds);
    expect(entity.pos).toEqual(spec.pos);
    expect(session.playerAudio.vocalNoise).toBeUndefined();
    expect(session.slideFurniture(entity.uid, 'push')).toBe(messages.taken);
    expect(session.queue.busy).toBe(false);
  });

  it('places carried furniture on top of a non-solid piece without overlapping its reserved box', () => {
    const content = {
      ...registry,
      furniture: new Map(registry.furniture).set(spec.type, {
        ...registry.furniture.get(spec.type)!,
        solid: false,
      }),
    };
    const { inventory, entity: support, mover } = fixture(content);
    const type = 'slide_fixture_small';
    const piece = inventory.furnish({
      type,
      pos: [spec.pos[0] - 1, spec.pos[1], spec.pos[2]],
      size: content.furniture.get(type)!.size,
      facing: 'n',
    })!;
    expect(liftFurniture(mover, piece)).toBeUndefined();
    const aimed: Vec3 = [support.pos[0], support.pos[1] + support.size[1] + 1, support.pos[2]];
    expect(placeFurniture(mover, aimed)).toBeUndefined();
    expect(piece.pos[1]).toBe(support.pos[1] + support.size[1]);
    expect(inventory.entities.filling(...support.pos)).toBe(support);
    expect(inventory.entities.filling(...piece.pos)).toBe(piece);
  });

  it('reserves non-solid furniture boxes even though they cannot support a falling pile', () => {
    const type = 'slide_fixture_non_solid';
    const content = {
      ...registry,
      furniture: new Map(registry.furniture).set(type, {
        ...registry.furniture.get(spec.type)!,
        id: type,
        size: [1, 1, 1] as Vec3,
        solid: false,
      }),
    };
    const { inventory, entity, mover } = fixture(content);
    expect(
      inventory.furnish({
        type,
        pos: [spec.pos[0] + spec.size[0], spec.pos[1], spec.pos[2]],
        size: [1, 1, 1],
        facing: 'n',
      }),
    ).toBeDefined();
    expect(slideFurniture(mover, entity, 'push')).toBe(messages.taken);
  });

  it('pushes a piece off an edge through the ruin landing plan', () => {
    const { inventory, mover } = fixture();
    const edge = inventory.furnish({ type: 'slide_fixture_edge', pos: [15, 1, 5], size: [1, 1, 1], facing: 'n' })!;
    const mounted = inventory.furnish({
      type: 'slide_fixture_small',
      pos: [15, 2, 5],
      size: [1, 1, 1],
      facing: 'n',
      fixed: true,
    })!;
    const terrainSolid = (x: number, y: number) => (y === 0 && x === 15) || (y === -1 && x === 16);

    const crushes: Vec3[] = [];
    expect(
      slideFurniture(
        { ...mover, player: { ...player(), pos: [13, 1, 6] }, terrainSolid, crush: (path) => crushes.push(path) },
        edge,
        'push',
      ),
    ).toBeUndefined();
    expect(edge.pos).toEqual([16, 0, 5]);
    expect(inventory.entities.byUid(mounted.uid)).toBe(mounted);
    expect(crushes).toEqual([[16, 0, 5]]);
  });

  it('round-trips a push-off landing through save and restore', async () => {
    const { session, world, advance } = runtime();
    const edge = session.inventory.furnish({
      type: 'slide_fixture_edge',
      pos: [5, 1, 5],
      size: [1, 1, 1],
      facing: 'n',
    })!;
    world.setBlock(6, 0, 5, registry.blockIds.get('air')!);
    world.setBlock(6, -1, 5, registry.blockIds.get('stone')!);

    expect(session.slideFurniture(edge.uid, 'push')).toBeUndefined();
    advance(tuning.stepSimSeconds);
    expect(edge.pos).toEqual([6, 0, 5]);
    const snapshot = session.snapshot({ worldId: 'edge-world', characterId: 'edge-character' });
    const decoded = await decodeSave(await encodeFixture(snapshot), {
      version: formatVersion,
      contentLookup: (...query) => contentLookup(registry, ...query),
    });
    const loaded = runtime(decoded.snapshot);

    expect(loaded.session.entities.byUid(edge.uid)?.pos).toEqual(edge.pos);
  });

  it('refuses an edge with no reachable landing without moving the piece', () => {
    const { inventory, mover } = fixture();
    const edge = inventory.furnish({ type: 'slide_fixture_edge', pos: [15, 1, 5], size: [1, 1, 1], facing: 'n' })!;
    const terrainSolid = (x: number, y: number) => y === 0 && x === 15;

    expect(slideFurniture({ ...mover, player: { ...player(), pos: [13, 1, 6] }, terrainSolid }, edge, 'push')).toBe(
      messages.nowhereToLand,
    );
    expect(inventory.entities.byUid(edge.uid)).toBe(edge);
    expect(edge.pos).toEqual([15, 1, 5]);
  });

  it('refuses a target footprint with a floor hole or blocked edge landing without moving the piece', () => {
    const { inventory, entity, mover } = fixture();
    const wide = inventory.furnish({ type: 'slide_fixture_wide', pos: [15, 1, 5], size: [2, 1, 1], facing: 'n' })!;
    const partialFloor = (x: number, y: number) => y === 0 && (x === 15 || x === 16);
    expect(
      slideFurniture({ ...mover, player: { ...player(), pos: [13, 1, 6] }, terrainSolid: partialFloor }, wide, 'push'),
    ).toBe(messages.floorOnly);
    expect(wide.pos).toEqual([15, 1, 5]);

    const step = (x: number, y: number, z: number) => y === 0 || (x === 9 && y === 1 && z === 5);
    expect(slideFurniture({ ...mover, terrainSolid: step }, entity, 'push')).toBe(messages.taken);
    expect(entity.pos).toEqual(spec.pos);

    const edge = mover.inventory.furnish({
      type: 'slide_fixture_edge',
      pos: [25, 1, 5],
      size: [1, 1, 1],
      facing: 'n',
    })!;
    const terrainSolid = (x: number, y: number) => (y === 0 && x === 25) || (y === -1 && x === 26);
    expect(
      slideFurniture(
        {
          ...mover,
          player: { ...player(), pos: [23, 1, 6] },
          terrainSolid,
          others: [{ ...player(), pos: [26.5, 0, 5.5] }],
        },
        edge,
        'push',
      ),
    ).toBe(messages.fallsOnOther);
    expect(edge.pos).toEqual([25, 1, 5]);
  });

  it('refuses fastened pieces, carry-sized pieces, exhaustion and destinations occupied by a body', () => {
    const { entity, inventory, mover } = fixture();
    const fixed = inventory.furnish({ ...spec, pos: [5, 1, 10], fixed: true })!;
    expect(slidableFurniture(inventory, entity)).toBe(true);
    expect(slidableFurniture(inventory, fixed)).toBe(true);
    expect(slideFurniture(mover, fixed, 'push')).toBe(messages.fastened);
    const small = inventory.furnish({ type: 'slide_fixture_small', pos: [5, 1, 12], size: [1, 1, 1], facing: 'n' })!;
    expect(slidableFurniture(inventory, small)).toBe(false);
    expect(slideFurniture(mover, small, 'push')).toBe(messages.carryInstead);
    expect(slideFurniture({ ...mover, stamina: 0 }, entity, 'push')).toBe(messages.slideTired);
    inventory.canReachEntity = () => false;
    expect(slideFurniture(mover, entity, 'push')).toBe(messages.outOfReach);
    inventory.canReachEntity = () => true;
    expect(slideFurniture({ ...mover, others: [{ ...player(), pos: [9.5, 1, 6] }] }, entity, 'push')).toBe(
      messages.otherInWay,
    );
  });

  it('removes a falling piece from its landed batch and restores it without a simulation edit', () => {
    const { inventory, entity } = fixture();
    const meshes = new FurnitureMeshes(0.5);
    const count = () =>
      meshes.group.children.reduce((sum, child) => sum + (child instanceof InstancedMesh ? child.count : 0), 0);
    meshes.sync(inventory.entities);
    expect(count()).toBe(1);
    meshes.sync(inventory.entities, [], new Set([entity.uid]));
    expect(count()).toBe(0);
    meshes.sync(inventory.entities);
    expect(count()).toBe(1);
    meshes.dispose();
  });

  it('reports a standing piece drop with its source and landing', () => {
    const { inventory, entity } = fixture();
    const records = inventory.entities.falls.reader();
    const from = [...entity.pos];
    inventory.entities.drop(entity, entity.pos[1] - 1);
    expect(records.read()).toEqual([{ kind: 'piece', uid: entity.uid, from, to: entity.pos }]);
  });

  it('reports no fall for a level slide or the pile it shunts aside', () => {
    const { inventory, entity, mover } = fixture();
    const item = inventory.create('canned_beans');
    expect(inventory.add(item, { kind: 'pile', pos: [9, 1, 5] })).toBe(true);
    const records = inventory.entities.falls.reader();
    expect(slideFurniture(mover, entity, 'push')).toBeUndefined();
    expect(inventory.locate(item)).not.toMatchObject({ pile: { pos: [9, 1, 5] } });
    expect(records.read()).toEqual([]);
  });

  it('reports a pile fall only when its floor is lost, leaving a supported stack in place', () => {
    const { inventory, entity, mover } = fixture();
    const top = inventory.furnish({ ...spec, type: 'slide_fixture_small', pos: [5, 5, 5], size: [1, 1, 1] })!;
    const supported = inventory.furnish({ ...spec, type: 'slide_fixture_small', pos: [7, 5, 5], size: [1, 1, 1] })!;
    const item = inventory.create('canned_beans');
    expect(inventory.add(item, { kind: 'pile', pos: [5, 6, 5] })).toBe(true);
    const records = inventory.entities.falls.reader();
    expect(slideFurniture(mover, entity, 'push')).toBeUndefined();
    expect(records.read().filter((record) => record.kind === 'pile')).toEqual([
      { kind: 'pile', uid: item.uid, from: [5, 6, 5], to: [5, 2, 5] },
    ]);
    expect(top.pos).toEqual([5, 1, 5]);
    expect(supported.pos).toEqual([7, 5, 5]);
    expect(inventory.pileAt([5, 2, 5])?.items.some((placed) => placed.item === item)).toBe(true);
  });

  it('notifies relocation owners before a committed slide and stack fall, never for a preview or refusal', () => {
    const { inventory, entity, mover } = fixture();
    const top = inventory.furnish({ ...spec, type: 'slide_fixture_small', pos: [5, 5, 5], size: [1, 1, 1] })!;
    const relocated: number[] = [];
    const moving = {
      ...mover,
      beforeRelocate: (piece: typeof entity) => {
        expect(entity.pos).toEqual(spec.pos);
        expect(top.pos).toEqual([5, 5, 5]);
        relocated.push(piece.uid);
      },
    };
    expect(slideFurniture(moving, entity, 'push', { commit: false })).toBeUndefined();
    expect(slideFurniture({ ...moving, stamina: 0 }, entity, 'push')).toBe(messages.slideTired);
    expect(relocated).toEqual([]);
    expect(slideFurniture(moving, entity, 'push')).toBeUndefined();
    expect(relocated).toEqual([entity.uid, top.uid]);
  });

  it('round-trips a completed push and can pick up the restored piece for floor-locked holding', async () => {
    const { session, advance } = runtime();
    const entity = session.inventory.furnish(spec)!;
    expect(session.slideFurniture(entity.uid, 'push')).toBeUndefined();
    advance(tuning.stepSimSeconds);
    const snapshot = session.snapshot({ worldId: 'slide-world', characterId: 'slide-character' });
    const decoded = await decodeSave(await encodeFixture(snapshot), {
      version: formatVersion,
      contentLookup: (...query) => contentLookup(registry, ...query),
    });
    const loaded = runtime(decoded.snapshot);
    const restored = loaded.session.entities.byUid(entity.uid)!;
    expect(restored.pos).toEqual([6, 1, 5]);
    expect(loaded.session.entities.at(6, 1, 5)).toBe(restored);
    expect(loaded.session.inventory.furnish(spec)).toBeUndefined();
    // Walk into reach between steps, as a player does after pushing away.
    loaded.setWalking(true);
    for (let frame = 0; frame < 60 && loaded.session.body.pos[0] < 4; frame++) {
      loaded.advance(1 / 60);
    }
    loaded.setWalking(false);
    expect(loaded.session.liftFurniture(restored.uid, true)).toBeUndefined();
    expect(loaded.session.entities.carrying()).toBe(restored);
    const holding = loaded.session.snapshot({ worldId: 'slide-world', characterId: 'slide-character' });
    const savedHold = await decodeSave(await encodeFixture(holding), {
      version: formatVersion,
      contentLookup: (...query) => contentLookup(registry, ...query),
    });
    const heldPos: Vec3 = [...restored.pos];
    const resumed = runtime(savedHold.snapshot);
    expect(resumed.session.entities.carrying()).toMatchObject({ uid: restored.uid, floorLocked: true });
    expect(resumed.session.placeFurniture([heldPos[0] + 2, heldPos[1], heldPos[2] + 1])).toBeUndefined();
    expect(resumed.session.entities.byUid(restored.uid)?.pos).toEqual(heldPos);
  });
});
