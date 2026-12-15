import { actorFigure } from '@skelly/engine/content';
import type { ActorRegions } from '@skelly/engine/internal/core/actorRegions.ts';
import type { Detonation } from '@skelly/engine/internal/core/actorSystem.ts';
import { blastCells, blastMaterialTargets, fragmentDirections } from '@skelly/engine/internal/core/explosive.ts';
import { HUMANOID_REGION_NAMES } from '@skelly/engine/internal/core/humanoidRegionNames.ts';
import { SAVE_SCHEMA_VERSION } from '@skelly/engine/internal/core/saveFormat.ts';
import { severedItem } from '@skelly/engine/internal/core/severedItem.ts';
import { gameMinutes, simSeconds } from '@skelly/engine/internal/core/time.ts';
import { type Item, pocketGroundItem, SLING_SLOT } from '@skelly/engine/inventory';
import { Rng } from '@skelly/engine/math';
import { bodySkeleton } from '@skelly/engine/pose';
import {
  decodeSave,
  encodeSave,
  type SaveContentQuery,
  type SaveSnapshot,
  type SaveVersionComponents,
} from '@skelly/engine/save';
import { createSession, IDLE } from '@skelly/engine/session';
import { dominantSide, selectPrimaryAction } from '@skelly/engine/sim';
import type { SoundEmission } from '@skelly/engine/sound';
import { makeScale, type SolidAt, type Vec3, World } from '@skelly/engine/world';
import { itemLook } from '@skelly/presentation/internal/render/itemLook.ts';
import { ModelLibrary, PlayerMeshes } from '@skelly/presentation/render';
import { Mesh } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { describe, expect, it, vi } from 'vitest';
import { stackActorFigureFiles, withFixtureFigures } from './baseContentFiles.ts';
import { baseRegistry } from './baseRegistry.ts';
import { modFileBytes } from './modFile.ts';
import type { MoveIntent } from './playerFixture.ts';

const registry = baseRegistry();
const BLOCK = 0.5;
const GRENADE = 'frag_grenade';
const FUSE = registry.items.get(GRENADE)!.explosive!.fuseSimSeconds;
const SHAMBLER = registry.actors.get('shambler')!;
const PARTS_FIXTURE = 'fixture_parts';
const OPEN: SolidAt = (_x, y) => y < 0;
/** A wall across the x axis in block column 2, well above head height. */
const WALL_AT_X2: SolidAt = (x, y) => y < 0 || (x === 2 && y < 10);

const version: SaveVersionComponents = {
  simulationHash: 'a'.repeat(64),
  schemaVersion: SAVE_SCHEMA_VERSION,
  generators: {
    worldgen: 'worldgen-v2',
    'bodyPlan.humanoid': 'humanoid-figure-v1',
    'bodyPlan.fused-mass': 'fused-mass-figure-v1',
  },
  contentPacks: [{ id: 'deadvox.base', version: '1', canonicalHash: '0'.repeat(64) }],
};
const contentLookup = (...[kind, id]: SaveContentQuery): boolean => {
  switch (kind) {
    case 'item':
      return registry.items.has(id);
    case 'actor':
      return registry.actors.has(id);
    case 'sound':
      return registry.sounds.has(id);
    default:
      return true;
  }
};

const runtime = (
  isSolid: SolidAt = OPEN,
  restore?: Readonly<SaveSnapshot>,
  content = registry,
  {
    onDetonation,
    onFuseLit,
    onSound,
    intent,
    terrainDestruction,
    world = new World(),
  }: {
    onDetonation?: (position: Vec3, radiusMetres: number) => void;
    onFuseLit?: (item: Item) => void;
    onSound?: (sound: Readonly<SoundEmission>) => void;
    intent?: () => MoveIntent;
    terrainDestruction?: Parameters<typeof createSession>[0]['terrainDestruction'];
    world?: World;
  } = {},
) =>
  createSession({
    registry: content,
    actorFigureFiles: withFixtureFigures(stackActorFigureFiles(content), { [PARTS_FIXTURE]: SHAMBLER.id }),
    world,
    isSolid,
    isOpaque: () => false,
    scale: makeScale(BLOCK),
    seed: 71,
    start: 0,
    spawn: [0, 0, 0],
    ready: () => true,
    controls: {
      active: () => intent !== undefined,
      intent: intent ?? (() => IDLE),
      yaw: () => 0,
      pitch: () => 0,
      walking: () => false,
      descending: () => false,
    },
    audio: { play: onSound ?? (() => undefined) },
    notice: () => undefined,
    onRead: () => undefined,
    ...(onDetonation ? { onDetonation } : {}),
    ...(onFuseLit ? { onFuseLit } : {}),
    ...(terrainDestruction ? { terrainDestruction } : {}),
    ...(restore ? { restore } : {}),
  });
type Runtime = ReturnType<typeof runtime>;

const faceChargeContent = (id: string) => ({
  ...registry,
  items: new Map(registry.items).set(id, {
    ...registry.items.get(GRENADE)!,
    id,
    explosive: {
      ...registry.items.get(GRENADE)!.explosive!,
      fuseSimSeconds: simSeconds(5),
      blast: { ...registry.items.get(GRENADE)!.explosive!.blast, materialTargets: 'face-neighbours' as const },
    },
  }),
});

/** A grenade that has just landed in a pile at block `pos`; with its pin pulled, its fuse lights on the next step. */
const landedGrenade = (session: Runtime, pos: Vec3, pinPulled = true): Item => {
  const grenade = session.inventory.create(GRENADE);
  if (pinPulled) {
    session.fuses.togglePin(grenade);
  }
  if (!session.inventory.add(grenade, { kind: 'pile', pos })) {
    throw new Error('Could not land the grenade fixture');
  }
  return grenade;
};

/** A grenade in the player's right hand, its pin pulled. */
const liveInHand = (session: Runtime): Item => {
  const grenade = session.inventory.create(GRENADE);
  if (!session.inventory.add(grenade, { kind: 'hand', side: 'right' })) {
    throw new Error('Could not hold the grenade fixture');
  }
  session.fuses.togglePin(grenade);
  return grenade;
};

const healthLost = (before: ActorRegions, after: ActorRegions): number =>
  HUMANOID_REGION_NAMES.reduce((sum, region) => sum + before[region]! - after[region]!, 0);

/** A detonation in blocks at `origin`; without `fragmentCount`, it throws no fragments. */
const detonation = (origin: Vec3, blast: Detonation['blast'], fragmentCount = 0): Detonation => ({
  blast,
  fragments: {
    damageKind: 'pierce',
    origin,
    directions: fragmentDirections(Rng.stream(5, 'test-fragments'), fragmentCount),
    damage: 5,
    impulse: 0.1,
    rangeMetres: 10,
  },
});

const PLANK_WALL = registry.blockIds.get('plank_wall')!;
const FLOOR = registry.blockIds.get('concrete')!;
type TerrainDestruction = NonNullable<Parameters<typeof createSession>[0]['terrainDestruction']>;

/** A session whose blasts strike the blocks of `world`, which is its whole terrain: concrete at y 0, air elsewhere. */
const destructible = (
  world: World,
  restore?: Readonly<SaveSnapshot>,
  content = registry,
  {
    onDetonation,
    onSound,
  }: {
    onDetonation?: (position: Vec3, radiusMetres: number) => void;
    onSound?: (sound: Readonly<SoundEmission>) => void;
  } = {},
): Runtime => {
  const terrain = {
    world,
    terrain: { scale: { minCy: 0, maxCy: 0 } },
    getBlock: (x: number, y: number, z: number) => world.getBlock(x, y, z),
    naturalBlock: (_x: number, y: number, _z: number) => (y === 0 ? FLOOR : 0),
    ensureColumn: () => undefined,
    ensureCell: () => undefined,
  } as unknown as TerrainDestruction['terrain'];
  const source: TerrainDestruction['source'] = {
    furnitureIn: () => [],
    lootPointsIn: () => [],
    supplySourcesIn: () => [],
    actorsIn: () => [],
  };
  return runtime((x, y, z) => content.blocks[world.getBlock(x, y, z)]!.solid, restore, content, {
    terrainDestruction: { terrain, source },
    world,
    ...(onDetonation ? { onDetonation } : {}),
    ...(onSound ? { onSound } : {}),
  });
};

/** Fills the block box from `min` to `max`, both inclusive. */
const fill = (world: World, [x0, y0, z0]: Vec3, [x1, y1, z1]: Vec3, block: number): void => {
  for (let x = x0; x <= x1; x++) {
    for (let y = y0; y <= y1; y++) {
      for (let z = z0; z <= z1; z++) {
        world.setBlock(x, y, z, block);
      }
    }
  }
};

describe('blast material planning', () => {
  const blast = {
    materialTargets: 'face-neighbours' as const,
    materialKind: 'breach',
    materialStrength: 40,
    damageKind: 'blunt',
    radiusMetres: 4,
    damage: 10,
    strikeSoundLimit: 1,
    impulse: 1,
  };
  const host: Vec3 = [0, 0, 0];
  const neighbourhood: Vec3[] = [host, [-1, 0, 0], [1, 0, 0], [0, -1, 0], [0, 1, 0], [0, 0, -1], [0, 0, 1]];
  const visible: Vec3 = [-3, 0, 0];
  const hidden: Vec3 = [2, 0, 0];
  const solids = new Set([...neighbourhood, visible, hidden].map((cell) => cell.join(',')));
  const isTerrain: SolidAt = (x, y, z) => solids.has([x, y, z].join(','));
  const origin: Vec3 = [-1.25, 0.5, 0.5];
  const scene = {
    origin,
    blockSize: 1,
    isTerrain,
    pieces: [],
    pieceVisible: () => false,
    piecesInCell: () => [],
  };

  it('unions the full face neighbourhood with visible shares once, without unshielding ordinary targets', () => {
    const plan = blastMaterialTargets({ ...scene, blast, support: { cell: host } });
    const targets = new Map(plan.cells.map(({ cell, blow }) => [cell.join(','), blow]));
    expect(targets.size).toBe(plan.cells.length);
    for (const cell of neighbourhood) {
      expect(targets.get(cell.join(','))).toEqual({ strength: blast.materialStrength, kind: 'breach' });
    }
    expect(targets.has(hidden.join(','))).toBe(false);
    expect(targets.get(visible.join(','))!.strength).toBeGreaterThan(0);
    expect(targets.get(visible.join(','))!.strength).toBeLessThan(blast.materialStrength);
    expect(plan.pieces).toEqual([]);
  });

  it('does not clip the supported neighbourhood to the radial radius', () => {
    const plan = blastMaterialTargets({
      ...scene,
      blast: { ...blast, radiusMetres: 0.1 },
      support: { cell: host },
    });
    expect(new Set(plan.cells.map(({ cell }) => cell.join(',')))).toEqual(
      new Set(neighbourhood.map((cell) => cell.join(','))),
    );
    expect(plan.cells.every(({ blow }) => blow.strength === blast.materialStrength)).toBe(true);
  });

  it.each([
    { materialTargets: 'radial' as const, support: { cell: host } },
    { materialTargets: 'face-neighbours' as const, support: undefined },
  ])('uses ordinary radial selection without both shape and support ($materialTargets, $support)', (selection) => {
    const plan = blastMaterialTargets({
      ...scene,
      blast: { ...blast, materialTargets: selection.materialTargets },
      ...(selection.support ? { support: selection.support } : {}),
    });
    expect(plan.cells).toEqual(
      [...blastCells({ origin, blast, blockSize: 1, isSolid: isTerrain })].map(({ cell, share }) => ({
        cell,
        blow: { strength: blast.materialStrength * share, kind: 'breach' },
      })),
    );
    expect(plan.cells.length).toBeGreaterThan(0);
    expect(plan.cells.some(({ cell }) => cell.join(',') === hidden.join(','))).toBe(false);
  });

  it('hits a named thin host and each neighbouring piece once at its greatest assigned strength', () => {
    const leaf = { id: 'leaf' };
    const spanning = { id: 'spanning' };
    const visiblePiece = { id: 'visible' };
    const shieldedPiece = { id: 'shielded' };
    const plan = blastMaterialTargets({
      ...scene,
      blast,
      isTerrain: () => false,
      pieces: [
        { piece: leaf, centre: [0.01, 0.5, 0.5] },
        { piece: spanning, centre: [0.5, 1, 0.5] },
        { piece: visiblePiece, centre: [-3, 0.5, 0.5] },
        { piece: shieldedPiece, centre: [2, 0.5, 0.5] },
      ],
      pieceVisible: (piece) => piece !== leaf && piece !== shieldedPiece,
      piecesInCell: () => [spanning],
      support: { cell: host, piece: leaf },
    });
    expect(plan.cells).toEqual([]);
    expect(plan.pieces.filter(({ piece }) => piece === spanning)).toHaveLength(1);
    expect(plan.pieces.filter(({ piece }) => piece === leaf)).toEqual([
      { piece: leaf, blow: { strength: blast.materialStrength, kind: 'breach' } },
    ]);
    expect(plan.pieces.find(({ piece }) => piece === spanning)!.blow.strength).toBe(blast.materialStrength);
    expect(plan.pieces.find(({ piece }) => piece === visiblePiece)!.blow.strength).toBeGreaterThan(0);
    expect(plan.pieces.find(({ piece }) => piece === visiblePiece)!.blow.strength).toBeLessThan(blast.materialStrength);
    expect(plan.pieces.some(({ piece }) => piece === shieldedPiece)).toBe(false);
  });
});

describe('buried ownership', () => {
  it.each([
    { queued: false, nested: false },
    { queued: true, nested: false },
    { queued: true, nested: true },
  ])('refuses buried attachment fitting and ends denied work ($queued, $nested)', ({ queued, nested }) => {
    const world = new World();
    fill(world, [-2, 0, -2], [2, 0, 2], FLOOR);
    world.setBlock(0, 3, 0, FLOOR);
    const session = destructible(world);
    session.body.pos = [2, 1, 0.5];
    const gun = session.inventory.create('pump_shotgun');
    const sling = session.inventory.create('weapon_sling');
    expect(session.inventory.add(gun, { kind: 'hand', side: 'right' })).toBe(true);
    expect(session.inventory.add(sling, { kind: 'pile', pos: [0, 1, 0] })).toBe(true);
    expect(session.firearmAttachments.offers(gun.uid, SLING_SLOT).map(({ item }) => item.uid)).toContain(sling.uid);
    if (nested) {
      const container = session.inventory.create('fanny_pack');
      expect(session.inventory.add(container, { kind: 'pile', pos: [0, 1, 0] })).toBe(true);
      expect(session.inventory.move(sling, { kind: 'pocket', owner: container, pocket: 0 }).ok).toBe(true);
    }
    if (queued) {
      expect(session.firearmAttachments.fit(gun.uid, SLING_SLOT, sling.uid)).toBeUndefined();
      expect(session.queue.busy).toBe(true);
    }
    world.support.replaced(registry, [0, 3, 0], BLOCK);
    session.sim.scheduler.advance(0.25);
    const buried = session.inventory.itemByUid(sling.uid)!;
    expect(session.inventory.placeOf(session.inventory.locate(buried)!)?.kind).toBe('buried');
    expect(session.inventory.fittingSourceRefusal(buried)).toBeDefined();
    if (!queued) {
      expect(session.firearmAttachments.offers(gun.uid, SLING_SLOT)).toEqual([]);
      expect(session.firearmAttachments.fit(gun.uid, SLING_SLOT, sling.uid)).toBeDefined();
    }
    expect(() => session.sim.scheduler.advance(session.queue.remaining + 1)).not.toThrow();
    expect(session.queue.busy).toBe(false);
    expect(gun.slots?.[SLING_SLOT]).toBeUndefined();
    expect(session.inventory.itemByUid(sling.uid)).toBe(buried);
  });
});

const supportedId = 'fixture_supported_charge';
const supportedDoorId = 'fixture_supported_door';
const supportedChargeContent = (radiusMetres = 0.1) => {
  const material = 'fixture_charge_material';
  const door = [...registry.furniture.values()].find(
    (definition) => definition.door && !definition.window && !definition.container,
  )!;
  const wallMaterial = registry.blocks[PLANK_WALL]!.material;
  const item = faceChargeContent(supportedId).items.get(supportedId)!;
  return {
    ...registry,
    items: new Map(registry.items).set(supportedId, {
      ...item,
      explosive: {
        ...item.explosive!,
        fuseSimSeconds: simSeconds(0.5),
        blast: {
          ...item.explosive!.blast,
          radiusMetres,
          materialStrength: 40,
          materialKind: 'breach',
          damage: 5,
          strikeSoundLimit: 0,
        },
        fragments: { ...item.explosive!.fragments, count: 1, rangeMetres: 0.01 },
      },
    }),
    blockMaterials: new Map(registry.blockMaterials).set(wallMaterial, {
      ...registry.blockMaterials.get(wallMaterial)!,
      minimumStrength: 1,
      durability: 1,
      breakable: true,
      resistance: { ...registry.blockMaterials.get(wallMaterial)!.resistance, breach: 0, fragment: 1 },
    }),
    furnitureMaterials: new Map(registry.furnitureMaterials).set(material, {
      ...registry.furnitureMaterials.get(door.material)!,
      id: material,
      resistance: { ...registry.furnitureMaterials.get(door.material)!.resistance, breach: 0, fragment: 1 },
    }),
    furniture: new Map(registry.furniture).set(supportedDoorId, {
      ...door,
      id: supportedDoorId,
      material,
      breach: { minimumStrength: 1, durability: 1 },
    }),
  };
};

const mountLiveCharge = (
  session: Runtime,
  anchor: import('@skelly/engine/internal/core/faceAnchor.ts').FaceAnchor,
): Item => {
  const charge = session.inventory.create(supportedId);
  if (!session.inventory.add(charge, { kind: 'hand', side: 'right' })) {
    throw new Error('Cannot hold fixture charge');
  }
  session.fuses.togglePin(charge);
  const refusal = session.facePlacement.place(charge.uid, anchor);
  if (refusal) {
    throw new Error(refusal);
  }
  return charge;
};

const supportedWallAnchor = {
  kind: 'cell' as const,
  cell: [0, 2, 0] as Vec3,
  point: [0, 0.5, 0.5] as Vec3,
  normal: [-1, 0, 0] as Vec3,
};

describe('supported detonation', () => {
  it('freezes ordinary material targets before the support and its inward neighbour are breached', () => {
    const content = supportedChargeContent(6);
    const world = new World();
    fill(world, [-5, 0, -5], [5, 0, 5], FLOOR);
    fill(world, [0, 1, -3], [2, 6, 3], PLANK_WALL);
    const session = destructible(world, undefined, content);
    session.body.pos = [-1, 1, 0.5];
    const charge = mountLiveCharge(session, supportedWallAnchor);
    session.body.pos = [-10, 1, -10];
    session.sim.scheduler.advance(1.25);
    expect(session.inventory.itemByUid(charge.uid)).toBeUndefined();
    expect(world.getBlock(0, 2, 0)).toBe(0);
    expect(world.getBlock(1, 2, 0)).toBe(0);
    expect(world.getBlock(2, 2, 0)).toBe(PLANK_WALL);
    expect(world.blockDamage.get([2, 2, 0])).toBeUndefined();
  });

  it('resolves actor and player shielding before breaching the charged wall', () => {
    const content = supportedChargeContent(6);
    const world = new World();
    fill(world, [-8, 0, -8], [8, 0, 8], FLOOR);
    fill(world, [0, 1, -8], [0, 10, 8], PLANK_WALL);
    const session = destructible(world, undefined, content);
    session.body.pos = [-1, 1, 0.5];
    mountLiveCharge(session, supportedWallAnchor);
    session.body.pos = [3, 1, -4];
    const sheltered = session.actorStore.get(session.actors.add(SHAMBLER, [3, 1, 4]))!;
    const open = session.actorStore.get(session.actors.add(SHAMBLER, [-3, 1, 0.5]))!;
    const before = { ...sheltered.regions };
    const exposed = { ...open.regions };
    const { health } = session.sim.body;
    session.sim.scheduler.advance(1.25);
    expect(world.getBlock(0, 2, 0)).toBe(0);
    expect(session.sim.body.health).toBe(health);
    expect(healthLost(before, sheltered.regions)).toBe(0);
    expect(healthLost(exposed, open.regions)).toBeGreaterThan(0);
  });

  it.each([
    { cell: [1, 2, 1] as Vec3, hits: true },
    { cell: [2, 2, 0] as Vec3, hits: false },
  ])('reaches only live open-leaf geometry in a support neighbour ($hits)', ({ cell, hits }) => {
    const content = supportedChargeContent();
    const definition = content.furniture.get(supportedDoorId)!;
    content.furniture.set(supportedDoorId, {
      ...definition,
      size: [2, 4, 1],
      shape: [
        { position: [0, 0, 0], size: [0.25, 4, 1] },
        { position: [1.75, 0, 0], size: [0.25, 4, 1] },
      ],
    });
    const world = new World();
    fill(world, [-5, 0, -5], [5, 0, 5], FLOOR);
    world.setBlock(...cell, PLANK_WALL);
    const session = destructible(world, undefined, content);
    const piece = session.inventory.entities.add({
      type: supportedDoorId,
      pos: [0, 1, 0],
      size: [2, 4, 1],
      facing: 'n',
    })!;
    expect(piece).toBeDefined();
    expect(session.inventory.entities.setOpen(piece, true)).toBeUndefined();
    for (const point of [
      [0, 0, 0],
      [1, 1, 1],
    ] as Vec3[]) {
      const leaf = session.inventory.resolveFace({
        kind: 'piece',
        uid: piece.uid,
        part: 'leaf',
        box: 0,
        point,
        normal: [point[0] === 0 ? -1 : 1, 0, 0],
      });
      expect(leaf).toBeDefined();
      expect(leaf!.point[0]).toBeLessThan(1);
    }
    session.body.pos = [4, 1, 1];
    const charge = mountLiveCharge(session, {
      kind: 'cell',
      cell,
      point: [1, 0.5, 0.5],
      normal: [1, 0, 0],
    });
    session.body.pos = [10, 1, 10];
    session.sim.scheduler.advance(1.25);
    expect(session.inventory.itemByUid(charge.uid)).toBeUndefined();
    expect(world.getBlock(...cell)).toBe(0);
    expect(Boolean(piece.broken)).toBe(hits);
    expect(session.inventory.entities.byUid(piece.uid)).toBe(piece);
  });

  it.each([false, true])('consumes a charge on a live leaf and conserves its pinned sibling (open %s)', (open) => {
    const content = supportedChargeContent();
    const world = new World();
    fill(world, [-5, 0, -5], [5, 0, 5], FLOOR);
    const sounds: Readonly<SoundEmission>[] = [];
    const session = destructible(world, undefined, content, { onSound: (sound) => sounds.push(sound) });
    session.body.pos = [1, 1, -1];
    const piece = session.inventory.entities.add({
      type: supportedDoorId,
      pos: [2, 1, 0],
      size: content.furniture.get(supportedDoorId)!.size,
      facing: 'n',
    })!;
    const anchor = {
      kind: 'piece' as const,
      uid: piece.uid,
      part: 'leaf' as const,
      box: 0,
      point: [0.5, 0.5, 0] as Vec3,
      normal: [0, 0, -1] as Vec3,
    };
    const charge = mountLiveCharge(session, anchor);
    const pinned = session.inventory.create(supportedId);
    expect(session.inventory.add(pinned, { kind: 'hand', side: 'right' })).toBe(true);
    expect(session.facePlacement.place(pinned.uid, { ...anchor, point: [0.5, 0.85, 0] })).toBeUndefined();
    if (open) {
      expect(session.inventory.entities.setOpen(piece, true)).toBeUndefined();
    }
    const position = session.inventory.resolveFace(anchor)!.point;
    session.body.pos = [10, 1, 10];
    session.sim.scheduler.advance(2);
    expect(piece.broken).toBe(true);
    expect(session.inventory.itemByUid(charge.uid)).toBeUndefined();
    expect(session.inventory.itemByUid(pinned.uid)).toBe(pinned);
    expect(session.inventory.locate(pinned)?.kind).toBe('pile');
    expect(session.fuses.state(pinned)).toBe('in');
    const noise = sounds.filter(
      ({ event, emittedAsNoise }) => event === content.items.get(supportedId)!.explosive!.sound && emittedAsNoise,
    );
    expect(noise).toHaveLength(1);
    expect(Math.hypot(...noise[0]!.position.map((value, axis) => value - position[axis]!))).toBeLessThan(1e-5);
  });
});

describe('pin pulled on a placed charge', () => {
  const id = 'fixture_placed_pin';
  const content = faceChargeContent(id);
  const PlacedFuse = content.items.get(id)!.explosive!.fuseSimSeconds;
  const anchor = {
    kind: 'cell' as const,
    cell: [0, 1, 0] as Vec3,
    point: [0.5, 0.5, 0] as Vec3,
    normal: [0, 0, -1] as Vec3,
  };

  /** A session with a plank wall block at [0, 1, 0] and an inert charge placed on its north face, the player beside it. */
  const placedInert = (
    onDetonation?: (position: Vec3, radiusMetres: number) => void,
  ): { session: Runtime; charge: Item } => {
    const world = new World();
    fill(world, [-3, 0, -3], [3, 0, 3], FLOOR);
    world.setBlock(0, 1, 0, PLANK_WALL);
    const session = destructible(world, undefined, content, onDetonation ? { onDetonation } : {});
    session.body.pos = [0.5, 1, -1];
    const charge = session.inventory.create(id);
    if (!session.inventory.add(charge, { kind: 'hand', side: 'right' })) {
      throw new Error('Cannot hold fixture charge');
    }
    const refusal = session.facePlacement.place(charge.uid, anchor);
    if (refusal) {
      throw new Error(refusal);
    }
    return { session, charge };
  };

  it('arms an inert placed charge where it sits, with its full fuse burning', () => {
    const { session, charge } = placedInert();
    expect(session.placedPin.offered(charge)).toBe(true);
    expect(session.placedPin.pull(charge.uid)).toBeUndefined();
    expect(session.inventory.locate(charge)?.kind).toBe('face');
    expect(session.fuses.state(charge)).toBe('burning');
    expect(charge.fuseRemainingSimSeconds).toBe(PlacedFuse);
  });

  it('goes off at its support face once the fuse pulled in place runs out', () => {
    const detonations: Vec3[] = [];
    const { session, charge } = placedInert((position) => detonations.push(position));
    const face = session.inventory.resolveFace(anchor)!.point;
    expect(session.placedPin.pull(charge.uid)).toBeUndefined();
    session.body.pos = [-3, 1, -3];
    session.sim.scheduler.advance(PlacedFuse - 0.5);
    expect(detonations).toEqual([]);
    session.sim.scheduler.advance(1);
    expect(session.inventory.itemByUid(charge.uid)).toBeUndefined();
    expect(detonations).toHaveLength(1);
    expect(Math.hypot(...detonations[0]!.map((value, axis) => value / BLOCK - face[axis]!))).toBeLessThan(1e-5);
  });

  it('keeps the fuse pulled in place burning when the charge is recovered before any step', () => {
    const { session, charge } = placedInert();
    expect(session.placedPin.pull(charge.uid)).toBeUndefined();
    expect(session.inventory.move(charge, { kind: 'hand', side: 'right' }).ok).toBe(true);
    session.sim.scheduler.advance(0.5);
    expect(charge.fuseRemainingSimSeconds).toBeLessThan(PlacedFuse);
    session.sim.scheduler.advance(PlacedFuse);
    expect(session.inventory.itemByUid(charge.uid)).toBeUndefined();
  });

  it('keeps the remaining fuse pulled in place through a save', async () => {
    const { session, charge } = placedInert();
    expect(session.placedPin.pull(charge.uid)).toBeUndefined();
    session.sim.scheduler.advance(1);
    const remaining = charge.fuseRemainingSimSeconds!;
    expect(remaining).toBeLessThan(PlacedFuse);
    const bytes = await encodeSave(session.snapshot({ worldId: 'world', characterId: 'character' }), {
      generation: 1,
      version,
      worldOptions: { blockSize: BLOCK, startId: 'testhouse', site: 'testHouse', storeys: 1, density: 0.75 },
    });
    const saved = (
      await decodeSave(bytes, {
        version,
        contentLookup: (...query) => (query[0] === 'item' ? content.items.has(query[1]) : contentLookup(...query)),
      })
    ).snapshot;
    const resumed = destructible(new World(), saved, content);
    resumed.sim.paused = false;
    const restored = resumed.inventory.itemByUid(charge.uid)!;
    expect(resumed.inventory.locate(restored)?.kind).toBe('face');
    expect(restored.fuseRemainingSimSeconds).toBe(remaining);
    resumed.sim.scheduler.advance(remaining + 0.5);
    expect(resumed.inventory.itemByUid(charge.uid)).toBeUndefined();
  });

  it('offers no pin pull on a placed charge whose fuse already burns', () => {
    const { session, charge } = placedInert();
    expect(session.placedPin.pull(charge.uid)).toBeUndefined();
    session.sim.scheduler.advance(0.5);
    const remaining = charge.fuseRemainingSimSeconds;
    expect(session.placedPin.offered(charge)).toBe(false);
    expect(session.placedPin.pull(charge.uid)).toBeDefined();
    expect(charge.fuseRemainingSimSeconds).toBe(remaining);
  });

  it('is pocketed by the ordinary tap where it sits', () => {
    const { session, charge } = placedInert();
    expect(session.inventory.add(session.inventory.create('hiking_backpack'), { kind: 'worn' })).toBe(true);
    expect(pocketGroundItem(session.inventory, session.queue, charge)).toBeUndefined();
    session.sim.scheduler.advance(session.queue.remaining + 0.5);
    expect(session.inventory.mounted).toEqual([]);
    expect(session.inventory.carriedByUid(charge.uid)).toBe(charge);
  });
});

describe('hand grenade', () => {
  it('uses another item selection and its material kind for loose terrain and piece blows', () => {
    const id = 'fixture_shaped_charge';
    const item = registry.items.get(GRENADE)!;
    const explosive = item.explosive!;
    const wallMaterial = registry.blocks[PLANK_WALL]!.material;
    const terrainMaterial = registry.blockMaterials.get(wallMaterial)!;
    const piece = registry.furniture.get('crate')!;
    const furnitureMaterial = registry.furnitureMaterials.get(piece.material)!;
    const materialId = 'fixture_blast_material';
    const pieceId = 'fixture_blast_piece';
    const content = {
      ...registry,
      items: new Map(registry.items).set(id, {
        ...item,
        id,
        explosive: {
          ...explosive,
          fuseSimSeconds: simSeconds(0.5),
          blast: {
            ...explosive.blast,
            materialTargets: 'face-neighbours' as const,
            materialKind: 'breach',
            radiusMetres: 4,
            materialStrength: 40,
            damage: 1,
          },
          fragments: { ...explosive.fragments, count: 1 },
        },
      }),
      blockMaterials: new Map(registry.blockMaterials).set(wallMaterial, {
        ...terrainMaterial,
        minimumStrength: 1,
        durability: 1,
        breakable: true,
        resistance: { ...terrainMaterial.resistance, blast: 1, fragment: 1, breach: 0 },
      }),
      furnitureMaterials: new Map(registry.furnitureMaterials).set(materialId, {
        ...furnitureMaterial,
        id: materialId,
        resistance: { ...furnitureMaterial.resistance, blast: 1, fragment: 1, breach: 0 },
      }),
      furniture: new Map(registry.furniture).set(pieceId, {
        ...piece,
        id: pieceId,
        size: [1, 1, 1] as Vec3,
        material: materialId,
        breach: { minimumStrength: 1, durability: 1 },
      }),
    };
    const world = new World();
    fill(world, [-5, 0, -5], [5, 0, 5], FLOOR);
    world.setBlock(1, 1, 0, PLANK_WALL);
    const session = destructible(world, undefined, content);
    session.body.pos = [0, 1, 1];
    const target = session.inventory.entities.add({ type: pieceId, pos: [-3, 1, 0], size: [1, 1, 1], facing: 'n' })!;
    expect(target).toBeDefined();
    const charge = session.inventory.create(id);
    expect(session.inventory.add(charge, { kind: 'hand', side: 'right' })).toBe(true);
    expect(session.fuses.togglePin(charge)).toBe('pulled');
    expect(session.inventory.move(charge, { kind: 'pile', pos: [0, 1, 0] }).ok).toBe(true);
    session.body.pos = [10, 1, 10];
    session.sim.scheduler.advance(1.5);
    expect(session.inventory.itemByUid(charge.uid)).toBeUndefined();
    expect(world.getBlock(1, 1, 0)).toBe(0);
    expect(session.inventory.entities.byUid(target.uid)).toBeUndefined();
  });

  it('saves a burning face charge as one root and continues its fuse after recovery', async () => {
    const id = 'fixture_saved_face';
    const content = faceChargeContent(id);
    const world = new World();
    fill(world, [-3, 0, -3], [3, 0, 3], FLOOR);
    world.setBlock(0, 1, 0, PLANK_WALL);
    const original = destructible(world, undefined, content);
    original.body.pos = [0.5, 1, -1];
    const charge = original.inventory.create(id);
    expect(original.inventory.add(charge, { kind: 'hand', side: 'right' })).toBe(true);
    expect(original.fuses.togglePin(charge)).toBe('pulled');
    expect(
      original.inventory.move(charge, {
        kind: 'face',
        anchor: {
          kind: 'cell',
          cell: [0, 1, 0],
          point: [0.5, 0.5, 0],
          normal: [0, 0, -1],
        },
      }).ok,
    ).toBe(true);
    original.sim.scheduler.advance(1);
    const snapshot = original.snapshot({ worldId: 'world', characterId: 'character' });
    const options = {
      generation: 1,
      version,
      worldOptions: { blockSize: BLOCK, startId: 'testhouse', site: 'testHouse', storeys: 1, density: 0.75 },
    };
    const bytes = await encodeSave(snapshot, options);
    const saved = (
      await decodeSave(bytes, {
        version,
        contentLookup: (...query) => (query[0] === 'item' ? content.items.has(query[1]) : contentLookup(...query)),
      })
    ).snapshot;
    const resumed = destructible(new World(), saved, content);
    resumed.sim.paused = false;
    const restored = resumed.inventory.itemByUid(charge.uid)!;
    expect(restored).toBeDefined();
    expect(resumed.inventory.locate(restored)?.kind).toBe('face');
    expect(restored.fuseRemainingSimSeconds).toBe(charge.fuseRemainingSimSeconds);
    expect(resumed.inventory.move(restored, { kind: 'hand', side: 'right' }).ok).toBe(true);
    resumed.sim.scheduler.advance(0.5);
    expect(restored.fuseRemainingSimSeconds).toBeLessThan(charge.fuseRemainingSimSeconds!);
    resumed.sim.scheduler.advance(6);
    expect(resumed.inventory.itemByUid(charge.uid)).toBeUndefined();
    const duplicate = structuredClone(snapshot);
    duplicate.character.inventory.hands.right = duplicate.character.inventory.mounted[0]!.item;
    await expect(encodeSave(duplicate, options)).rejects.toThrow('Duplicate item id');
  });

  it('releases a charge on terrain replacement without changing its burning fuse, including same-block replacement', () => {
    const id = 'fixture_release_face';
    const content = faceChargeContent(id);
    for (const replacement of [0, PLANK_WALL]) {
      const world = new World();
      fill(world, [-3, 0, -3], [3, 0, 3], FLOOR);
      world.setBlock(0, 1, 0, PLANK_WALL);
      const session = destructible(world, undefined, content);
      const charge = session.inventory.create(id);
      expect(session.inventory.add(charge, { kind: 'hand', side: 'right' })).toBe(true);
      session.fuses.togglePin(charge);
      expect(
        session.inventory.move(charge, {
          kind: 'face',
          anchor: { kind: 'cell', cell: [0, 1, 0], point: [0.5, 0.5, 0], normal: [0, 0, -1] },
        }).ok,
      ).toBe(true);
      session.sim.scheduler.advance(0.25);
      const remaining = charge.fuseRemainingSimSeconds;
      expect(world.setBlock(0, 1, 0, replacement).length).toBeGreaterThan(0);
      expect(session.inventory.locate(charge)?.kind).toBe('pile');
      expect(session.inventory.mounted).toEqual([]);
      expect(charge.fuseRemainingSimSeconds).toBe(remaining);
      expect([...session.inventory.items()].filter(({ item }) => item.uid === charge.uid)).toHaveLength(1);
    }
  });

  it('leaves terrain and its charge unchanged when replacement cannot land the released charge', () => {
    const id = 'fixture_refused_face';
    const content = faceChargeContent(id);
    const world = new World();
    world.setBlock(0, 1, 0, PLANK_WALL);
    const session = destructible(world, undefined, content);
    const charge = session.inventory.create(id);
    expect(session.inventory.add(charge, { kind: 'hand', side: 'right' })).toBe(true);
    expect(
      session.inventory.move(charge, {
        kind: 'face',
        anchor: { kind: 'cell', cell: [0, 1, 0], point: [0.5, 0.5, 0], normal: [0, 0, -1] },
      }).ok,
    ).toBe(true);
    const before = session.inventory.snapshotState();
    const terrainVersion = world.version;
    expect(world.setBlock(0, 1, 0, 0)).toEqual([]);
    expect(world.getBlock(0, 1, 0)).toBe(PLANK_WALL);
    expect(world.version).toBe(terrainVersion);
    expect(session.inventory.snapshotState()).toEqual(before);
  });

  it('detonates a lit grenade after release has committed it to the pile', () => {
    const detonations: Vec3[] = [];
    const session = runtime(OPEN, undefined, registry, { onDetonation: (position) => detonations.push(position) });
    const grenade = session.inventory.create(GRENADE);
    expect(session.inventory.add(grenade, { kind: 'hand', side: 'right' })).toBe(true);
    expect(session.fuses.togglePin(grenade)).toBe('pulled');
    const target = { kind: 'pile' as const, pos: [2, 0, 0] as [number, number, number] };
    expect(session.throwCharge.place(grenade, 'right', target).landed).toBe(true);
    expect(session.inventory.locate(grenade)).toMatchObject({ kind: 'pile', pile: { pos: target.pos } });

    session.sim.scheduler.advance(FUSE + 0.5);
    expect(detonations).toEqual([[(target.pos[0] + 0.5) * BLOCK, 0.25 * BLOCK, (target.pos[2] + 0.5) * BLOCK]]);
    expect(session.inventory.itemByUid(grenade.uid)).toBeUndefined();
  });

  it('consumes a live grenade buried by a falling terrain cell before rubble can release it', () => {
    const world = new World();
    fill(world, [-2, 0, -2], [2, 0, 2], FLOOR);
    world.setBlock(0, 3, 0, FLOOR);
    const detonations: Vec3[] = [];
    const session = destructible(world, undefined, registry, { onDetonation: (at) => detonations.push(at) });
    session.body.pos = [4, 1, 4];
    const grenade = landedGrenade(session, [0, 1, 0]);
    session.sim.scheduler.advance(0.25);
    world.support.replaced(registry, [0, 3, 0], BLOCK);
    session.sim.scheduler.advance(0.25);
    expect(world.rubble.contents([0, 1, 0]).map(({ item }) => item.uid)).toContain(grenade.uid);
    const { health } = session.sim.body;
    const { version: terrainVersion } = world;
    const remaining = session.inventory.itemByUid(grenade.uid)!.fuseRemainingSimSeconds!;
    session.sim.scheduler.advance(0.25);
    expect(session.inventory.itemByUid(grenade.uid)!.fuseRemainingSimSeconds).toBeLessThan(remaining);
    expect(world.version).toBe(terrainVersion);
    session.sim.scheduler.advance(FUSE + 0.5);
    expect(detonations).toHaveLength(1);
    expect(detonations[0]!.map((value) => Math.floor(value / BLOCK))).toEqual([0, 1, 0]);
    expect(session.sim.body.health).toBe(health);
    expect(session.inventory.itemByUid(grenade.uid)).toBeUndefined();
    expect(world.rubble.release([0, 1, 0]).some(({ item }) => item.uid === grenade.uid)).toBe(false);
  });

  it.each([
    { nested: false, clearBeforeExpiry: false },
    { nested: true, clearBeforeExpiry: false },
    { nested: true, clearBeforeExpiry: true },
  ])(
    'restores burning burial and clears without resurrection or fuse reset ($nested, $clearBeforeExpiry)',
    async ({ nested, clearBeforeExpiry }) => {
      const content = {
        ...registry,
        blockMaterials: new Map(
          [...registry.blockMaterials].map(([id, material]) => [
            id,
            { ...material, rubbleClearTimeGameMinutes: gameMinutes(0.001) },
          ]),
        ),
      };
      const world = new World();
      fill(world, [-2, 0, -2], [2, 0, 2], FLOOR);
      world.setBlock(0, 3, 0, FLOOR);
      const original = destructible(world, undefined, content);
      original.body.pos = [2, 1, 0.5];
      const grenade = landedGrenade(original, [0, 1, 0]);
      if (nested) {
        const container = original.inventory.create('fanny_pack');
        expect(original.inventory.add(container, { kind: 'pile', pos: [0, 1, 0] })).toBe(true);
        expect(original.inventory.move(grenade, { kind: 'pocket', owner: container, pocket: 0 }).ok).toBe(true);
      }
      original.sim.scheduler.advance(0.25);
      world.support.replaced(content, [0, 3, 0], BLOCK);
      original.sim.scheduler.advance(0.25);
      const owned = original.inventory.itemByUid(grenade.uid)!;
      expect(owned).toBeDefined();
      const remaining = owned.fuseRemainingSimSeconds!;
      expect(original.inventory.move(owned, { kind: 'hand', side: 'right' }).ok).toBe(false);
      original.sim.scheduler.advance(0.25);
      expect(owned.fuseRemainingSimSeconds).toBeLessThan(remaining);
      const bytes = await encodeSave(original.snapshot({ worldId: 'world', characterId: 'character' }), {
        generation: 1,
        version,
        worldOptions: { blockSize: BLOCK, startId: 'testhouse', site: 'testHouse', storeys: 1, density: 0.75 },
      });
      const saved = (await decodeSave(bytes, { version, contentLookup })).snapshot;
      const detonations: Vec3[] = [];
      const resumedWorld = new World();
      const resumed = destructible(resumedWorld, saved, content, { onDetonation: (at) => detonations.push(at) });
      resumed.sim.paused = false;
      const restored = resumed.inventory.itemByUid(grenade.uid)!;
      expect(restored.fuseRemainingSimSeconds).toBe(owned.fuseRemainingSimSeconds);
      resumed.sim.scheduler.advance(0.25);
      expect(restored.fuseRemainingSimSeconds).toBeLessThan(owned.fuseRemainingSimSeconds!);
      if (!clearBeforeExpiry) {
        resumed.sim.scheduler.advance(FUSE + 0.5);
        expect(resumed.inventory.itemByUid(grenade.uid)).toBeUndefined();
        expect(detonations).toHaveLength(1);
      }
      const cell: Vec3 = [0, 1, 0];
      const review = resumed.crafting.previewTakeApartCell(cell);
      expect(review.identity).toBeDefined();
      expect(resumed.crafting.takeApartCell(cell, review.identity!)).toBeUndefined();
      const work = [resumed.inventory.hands.left, resumed.inventory.hands.right].find(
        (item) => item?.work?.kind === 'cellDisassembly',
      )!.work!;
      const clearTime = work.duration / resumed.sim.clock.ratio + 1;
      const beforeClear = restored.fuseRemainingSimSeconds!;
      resumed.sim.scheduler.advance(clearTime);
      expect(resumedWorld.getBlock(...cell)).toBe(0);
      expect(resumedWorld.rubble.contents(cell)).toEqual([]);
      if (clearBeforeExpiry) {
        const released = resumed.inventory.itemByUid(grenade.uid)!;
        expect(released).toBeDefined();
        expect(released.fuseRemainingSimSeconds).toBeCloseTo(beforeClear - clearTime, 1);
      }
      resumed.sim.scheduler.advance(FUSE + 0.5);
      expect(resumed.inventory.itemByUid(grenade.uid)).toBeUndefined();
      expect(detonations).toHaveLength(1);
    },
  );

  it('is pinned and unpinned by its primary action in hand', () => {
    const session = runtime();
    const grenade = session.inventory.create(GRENADE);
    expect(session.inventory.add(grenade, { kind: 'hand', side: dominantSide(session.inventory.character) })).toBe(
      true,
    );
    expect(selectPrimaryAction(session.inventory)).toMatchObject({ kind: 'pin', item: grenade });
    expect(session.fuses.state(grenade)).toBe('in');
    expect([session.fuses.togglePin(grenade), session.fuses.togglePin(grenade)]).toEqual(['pulled', 'in']);
  });

  it('lights only when it leaves the hand with its pin pulled, and a lit fuse cannot be stopped', () => {
    const session = runtime();
    const dud = landedGrenade(session, [1, 0, 0], false);
    const held = liveInHand(session);
    const { health } = session.sim.body;
    session.sim.scheduler.advance(FUSE + 0.5);
    expect([session.inventory.itemByUid(dud.uid), session.inventory.itemByUid(held.uid)]).toEqual([dud, held]);
    expect(session.fuses.togglePin(held)).toBe('in');
    expect(session.inventory.move(held, { kind: 'pile', pos: [1, 0, 1] }).ok).toBe(true);
    session.sim.scheduler.advance(FUSE + 0.5);
    expect([session.inventory.itemByUid(held.uid), session.sim.body.health]).toEqual([held, health]);

    expect(session.inventory.move(held, { kind: 'hand', side: 'right' }).ok).toBe(true);
    expect(session.fuses.togglePin(held)).toBe('pulled');
    expect(session.inventory.move(held, { kind: 'pile', pos: [1, 0, 1] }).ok).toBe(true);
    session.sim.scheduler.advance(0.5);
    expect(session.fuses.togglePin(held)).toBe('burning');
    session.sim.scheduler.advance(FUSE);
    expect(session.inventory.itemByUid(held.uid)).toBeUndefined();
    expect(session.sim.body.health).toBeLessThan(health);

    const stowed = liveInHand(session);
    const fannyPack = session.inventory.create('fanny_pack');
    expect(session.inventory.add(fannyPack, { kind: 'worn' })).toBe(true);
    expect(session.inventory.move(stowed, { kind: 'pocket', owner: fannyPack, pocket: 0 }).ok).toBe(true);
    session.sim.scheduler.advance(FUSE + 0.5);
    expect(session.inventory.itemByUid(stowed.uid)).toBeUndefined();
  });

  it('sheds its lever once, when release lights its fuse, and is drawn without it from then on', () => {
    const lit: Item[] = [];
    const session = runtime(OPEN, undefined, registry, { onFuseLit: (item) => lit.push(item) });
    const { piece } = registry.models.get(registry.items.get(GRENADE)!.model!)!.lever!;
    const shed = (item: Item) => itemLook(registry, item)?.hidden.includes(piece);
    const grenade = liveInHand(session);
    session.sim.scheduler.advance(FUSE / 4);
    expect([lit, shed(grenade)]).toEqual([[], false]);

    const { version: before } = session.inventory;
    expect(session.inventory.move(grenade, { kind: 'pile', pos: [1, 0, 0] }).ok).toBe(true);
    session.sim.scheduler.advance(FUSE / 4);
    expect(lit).toEqual([grenade]);
    expect(shed(grenade)).toBe(true);
    expect(session.inventory.version).toBeGreaterThan(before);
    session.sim.scheduler.advance(FUSE / 4);
    expect(lit).toEqual([grenade]);
  });

  it('is redrawn in the hand without its pin while the pin is out, and with it once the pin goes back in', async () => {
    const session = runtime();
    const model = registry.items.get(GRENADE)!.model!;
    const def = registry.models.get(model)!;
    const { piece } = def.pin!;
    const loads: Promise<void>[] = [];
    const spy = vi.spyOn(GLTFLoader.prototype, 'load').mockImplementation((path, onLoad, _onProgress, onError) => {
      loads.push(new GLTFLoader().parseAsync(Uint8Array.from(modFileBytes(path)).buffer, '').then(onLoad, onError));
    });
    const models = new ModelLibrary(
      { ...registry, models: new Map([[model, def]]) },
      (message) => {
        throw new Error(message);
      },
      { [def.file]: def.file },
      { modelLoadConcurrency: 1, modelFetchRetry: { retries: 0, backoffRealSeconds: 0 } },
    );
    spy.mockRestore();
    await Promise.all(loads);
    const held = new PlayerMeshes(BLOCK, registry.figures.get('player')!, registry.models, models);
    const pinMeshesDrawn = () => {
      held.sync({
        body: session.body,
        yaw: 0,
        stepOffset: 0,
        gaitPhase: 0,
        moving: false,
        stance: 'standing',
        dt: 0,
        inventory: session.inventory,
      });
      let drawn = 0;
      held.group.traverseVisible((child) => {
        if (child instanceof Mesh && child.geometry.userData.piece === piece) {
          drawn += 1;
        }
      });
      return drawn;
    };
    const grenade = session.inventory.create(GRENADE);
    expect(session.inventory.add(grenade, { kind: 'hand', side: 'right' })).toBe(true);
    const drawn = [pinMeshesDrawn()];
    session.fuses.togglePin(grenade);
    drawn.push(pinMeshesDrawn());
    session.fuses.togglePin(grenade);
    drawn.push(pinMeshesDrawn());
    held.dispose();
    expect(drawn[0]).toBeGreaterThan(0);
    expect(drawn.slice(1)).toEqual([0, drawn[0]]);
    session.fuses.togglePin(grenade);
    expect(session.inventory.move(grenade, { kind: 'pile', pos: [1, 0, 0] }).ok).toBe(true);
    session.sim.scheduler.advance(FUSE / 4);
    expect(itemLook(registry, grenade)!.hidden.includes(piece)).toBe(true);
  });

  it('goes off in the hand of whoever picks it up while its fuse burns', () => {
    const session = runtime();
    const grenade = landedGrenade(session, [1, 0, 0]);
    session.sim.scheduler.advance(FUSE / 2);
    expect(session.inventory.move(grenade, { kind: 'hand', side: 'right' }).ok).toBe(true);
    const { health } = session.sim.body;
    session.sim.scheduler.advance(FUSE);
    expect(session.inventory.itemByUid(grenade.uid)).toBeUndefined();
    expect(session.sim.body.health).toBeLessThan(health);
  });

  it('goes off where it landed once its fuse runs out, hurting the player beside it', () => {
    const session = runtime();
    const grenade = landedGrenade(session, [1, 0, 0]);
    const { health } = session.sim.body;
    session.sim.scheduler.advance(FUSE - 0.5);
    expect([session.inventory.itemByUid(grenade.uid), session.sim.body.health]).toEqual([grenade, health]);
    session.sim.scheduler.advance(1);
    expect(session.inventory.itemByUid(grenade.uid)).toBeUndefined();
    expect(session.sim.body.health).toBeLessThan(health);
  });

  it('goes off with the player carrying the piece it is in, not where the piece was lifted', () => {
    const detonations: Vec3[] = [];
    let walking = false;
    const session = runtime(OPEN, undefined, registry, {
      onDetonation: (position) => detonations.push(position),
      intent: () => (walking ? { ...IDLE, forward: 1 } : IDLE),
    });
    const crate = registry.furniture.get('crate')!;
    const site: Vec3 = [2, 0, 0];
    const piece = session.inventory.furnish({ type: crate.id, pos: site, size: crate.size, facing: 'n' })!;
    expect(session.search(piece)).toBeUndefined();
    session.sim.scheduler.advance(30);
    expect(piece.searched).toBe(true);
    const grenade = liveInHand(session);
    expect(session.inventory.move(grenade, { kind: 'furniture', entity: piece, pocket: 0 }).ok).toBe(true);
    expect(session.liftFurniture(piece.uid)).toBeUndefined();

    walking = true;
    session.sim.scheduler.advance(FUSE / 2);
    walking = false;
    session.sim.scheduler.advance(0.5);
    const [x, , z] = session.body.pos;
    session.sim.scheduler.advance(FUSE);

    expect(session.inventory.itemByUid(grenade.uid)).toBeUndefined();
    expect(detonations).toHaveLength(1);
    const [at] = detonations;
    expect(Math.hypot(x - (site[0] + 0.5), z - (site[2] + 0.5))).toBeGreaterThan(crate.size[0] * 2);
    expect([at![0] / BLOCK, at![2] / BLOCK]).toEqual([expect.closeTo(x, 3), expect.closeTo(z, 3)]);
  });

  it('spares the player behind a wall from its blast and fragments', () => {
    const session = runtime(WALL_AT_X2);
    const grenade = landedGrenade(session, [3, 0, 0]);
    const { health } = session.sim.body;
    session.sim.scheduler.advance(FUSE + 0.5);
    expect(session.inventory.itemByUid(grenade.uid)).toBeUndefined();
    expect(session.sim.body.health).toBe(health);
  });

  it('keeps a pulled pin and a burning fuse through a save, so the loaded grenades still go off', async () => {
    const original = runtime();
    const grenade = landedGrenade(original, [1, 0, 0]);
    const held = liveInHand(original);
    original.sim.scheduler.advance(FUSE / 2);
    const bytes = await encodeSave(original.snapshot({ worldId: 'world', characterId: 'character' }), {
      generation: 1,
      version,
      worldOptions: { blockSize: BLOCK, startId: 'testhouse', site: 'testHouse', storeys: 1, density: 0.75 },
    });
    const resumed = runtime(OPEN, (await decodeSave(bytes, { version, contentLookup })).snapshot);
    const remaining = resumed.inventory.itemByUid(grenade.uid)?.fuseRemainingSimSeconds;
    expect(remaining).toBe(grenade.fuseRemainingSimSeconds);
    const resumedHeld = resumed.inventory.itemByUid(held.uid)!;
    expect(resumed.fuses.state(resumedHeld)).toBe('pulled');
    const { health } = resumed.sim.body;
    resumed.sim.scheduler.advance(remaining! + 0.5);
    expect(resumed.inventory.itemByUid(grenade.uid)).toBeUndefined();
    expect(resumed.sim.body.health).toBeLessThan(health);
    expect(resumed.inventory.move(resumedHeld, { kind: 'pile', pos: [1, 0, 1] }).ok).toBe(true);
    resumed.sim.scheduler.advance(FUSE + 0.5);
    expect(resumed.inventory.itemByUid(held.uid)).toBeUndefined();
  });

  it('shares a blast among visible solid cells and leaves cells behind a face shielded', () => {
    const cells = [
      ...blastCells({
        origin: [0.5, 1, 0.5],
        blast: {
          materialTargets: 'radial',
          materialKind: 'blast',
          damageKind: 'blunt',
          radiusMetres: 6,
          damage: 20,
          materialStrength: 20,
          strikeSoundLimit: 1,
          impulse: 1,
        },
        blockSize: 1,
        isSolid: WALL_AT_X2,
      }),
    ];
    expect(cells.length).toBeGreaterThan(0);
    expect(cells.every(({ cell }) => cell[0] <= 2)).toBe(true);
    expect(cells.some(({ cell }) => cell[0] === 2)).toBe(true);
    expect(cells.every(({ share }) => share > 0 && share <= 1)).toBe(true);
  });

  it('reaches floor cells in sight along the floor surface', () => {
    const cells = [
      ...blastCells({
        origin: [0.5, 1.25, 0.5],
        blast: {
          materialTargets: 'radial',
          materialKind: 'blast',
          damageKind: 'blunt',
          radiusMetres: 6,
          damage: 20,
          materialStrength: 20,
          strikeSoundLimit: 1,
          impulse: 1,
        },
        blockSize: 1,
        isSolid: (_x, y) => y === 0,
      }),
    ];
    expect(cells.length).toBeGreaterThan(1);
    expect(cells.every(({ share }) => share > 0)).toBe(true);
  });

  it('keeps mirrored walls equally shielded while terrain strikes resolve', () => {
    const world = new World();
    for (const x of [-4, -2, 2, 4]) {
      world.setBlock(x, 0, 0, FLOOR);
      world.setBlock(x, 1, 0, PLANK_WALL);
    }
    world.setBlock(0, 0, 0, FLOOR);
    const session = destructible(world);
    landedGrenade(session, [0, 1, 0]);
    session.sim.scheduler.advance(FUSE + 0.5);
    const damage = (x: number) => world.blockDamage.get([x, 1, 0])?.damage ?? 0;
    expect(damage(-4)).toBe(damage(4));
    expect(damage(-2)).toBe(damage(2));
    expect(world.getBlock(-4, 1, 0)).toBe(world.getBlock(4, 1, 0));
    expect(world.getBlock(-2, 1, 0)).toBe(world.getBlock(2, 1, 0));
  });

  it('marks most of the open floor within its radius when it goes off lying on it', () => {
    const { radiusMetres } = registry.items.get(GRENADE)!.explosive!.blast;
    const reach = Math.ceil(radiusMetres / BLOCK) + 1;
    const world = new World();
    fill(world, [-reach, 0, -reach], [reach, 0, reach], FLOOR);
    const session = destructible(world);
    session.body.pos = [0.5, 1, reach + 4];
    landedGrenade(session, [0, 1, 0]);
    session.sim.scheduler.advance(FUSE + 0.5);
    const side = 2 * reach + 1;
    const inRadius = Array.from(
      { length: side ** 2 },
      (_, i): Vec3 => [(i % side) - reach, 0, Math.floor(i / side) - reach],
    ).filter(([x, , z]) => Math.hypot(x, 0.75, z) * BLOCK < radiusMetres);
    const marked = inRadius.filter(
      ([x, y, z]) => world.getBlock(x, y, z) !== FLOOR || world.blockDamage.get([x, y, z]) !== undefined,
    );
    expect(marked.length).toBeGreaterThan(inRadius.length / 2);
  });

  it('spares the player and a shambler behind mirrored walls that its blast breaks', () => {
    const world = new World();
    fill(world, [-8, 0, -8], [8, 0, 8], FLOOR);
    for (const x of [-2, 2]) {
      fill(world, [x, 1, -8], [x, 10, 8], PLANK_WALL);
    }
    const session = destructible(world);
    session.body.pos = [4, 1, 0.5];
    landedGrenade(session, [0, 1, 0]);
    session.sim.scheduler.advance(FUSE - 0.5);
    const shambler = session.actorStore.get(session.actors.add(SHAMBLER, [-3, 1, 0.5]))!;
    const before = { ...shambler.regions };
    const { health } = session.sim.body;
    session.sim.scheduler.advance(1);
    const broken = (x: number) =>
      Array.from({ length: 10 }, (_, y) => world.getBlock(x, y + 1, 0)).some((block) => block === 0);
    expect([broken(-2), broken(2)]).toEqual([true, true]);
    expect(session.sim.body.health).toBe(health);
    expect(healthLost(before, shambler.regions)).toBe(0);
  });

  it('hurts a nearer shambler more, and none beyond the blast radius', () => {
    const session = runtime();
    const origin: Vec3 = [0, 1, 0];
    const near = session.actorStore.get(session.actors.add(SHAMBLER, [2, 0, 0]))!;
    const far = session.actorStore.get(session.actors.add(SHAMBLER, [-6, 0, 0]))!;
    const beyond = session.actorStore.get(session.actors.add(SHAMBLER, [0, 0, 14]))!;
    const before = [near, far, beyond].map(({ regions }) => ({ ...regions }));
    session.actors.detonate(
      detonation(origin, {
        materialTargets: 'radial',
        materialKind: 'blast',
        damageKind: 'blunt',
        radiusMetres: 6,
        damage: 20,
        materialStrength: 20,
        strikeSoundLimit: 1,
        impulse: 1,
      }),
    );
    const [nearLoss, farLoss, beyondLoss] = [near, far, beyond].map(({ regions }, i) =>
      healthLost(before[i]!, regions),
    );
    expect(farLoss).toBeGreaterThan(0);
    expect(nearLoss).toBeGreaterThan(farLoss!);
    expect(beyondLoss).toBe(0);
  });

  it('stops blast and fragments at a wall, while a shambler as close on the open side is hit', () => {
    const session = runtime(WALL_AT_X2);
    const sheltered = session.actorStore.get(session.actors.add(SHAMBLER, [6, 0, 0.5]))!;
    const open = session.actorStore.get(session.actors.add(SHAMBLER, [-5, 0, 0.5]))!;
    const before = [sheltered, open].map(({ regions }) => ({ ...regions }));
    session.actors.detonate(
      detonation(
        [0.5, 1, 0.5],
        {
          materialTargets: 'radial',
          materialKind: 'blast',
          damageKind: 'blunt',
          radiusMetres: 6,
          damage: 20,
          materialStrength: 20,
          strikeSoundLimit: 1,
          impulse: 1,
        },
        400,
      ),
    );
    expect(healthLost(before[0]!, sheltered.regions)).toBe(0);
    expect(healthLost(before[1]!, open.regions)).toBeGreaterThan(0);
  });

  it("tears every limb off a shambler before a lethal blast drops it, each leaving its cut point's item", () => {
    const session = runtime();
    const { body } = actorFigure(stackActorFigureFiles(registry), SHAMBLER, SHAMBLER.figureSeeds![0]!);
    const parts = body.severableParts!;
    const renamed = parts.leftArm![0]!;
    const unlisted = parts.rightLeg![0]!;
    const { [unlisted]: _unlisted, ...listed } = SHAMBLER.severedItems!;
    const rags = SHAMBLER.severedItems![renamed]!.map(({ without }) => ({ without, item: 'rag' }));
    const type = { ...SHAMBLER, id: PARTS_FIXTURE, severedItems: { ...listed, [renamed]: rags } };
    const id = session.actors.add(type, [1, 0, 0]);
    const actor = session.actorStore.get(id)!;
    session.actors.detonate(
      detonation([0, 1, 0], {
        materialTargets: 'radial',
        materialKind: 'blast',
        damageKind: 'blunt',
        radiusMetres: 6,
        damage: 1000,
        materialStrength: 1000,
        strikeSoundLimit: 1,
        impulse: 1,
      }),
    );
    expect(session.actorStore.get(id)).toBeUndefined();
    expect(actor.severed).toEqual(expect.arrayContaining([renamed, unlisted]));
    const dropped = [...session.inventory.piles.values()].flatMap(({ items }) => items.map(({ item }) => item.type));
    const bones = bodySkeleton(body);
    const left = actor.severed.flatMap(
      (part, at) => severedItem(type.severedItems, bones, actor.severed.slice(0, at + 1), part) ?? [],
    );
    expect(left).toContain('rag');
    expect(left.filter((item) => !dropped.includes(item))).toEqual([]);
    for (const { item } of SHAMBLER.severedItems![unlisted]!) {
      expect(dropped).not.toContain(item);
    }
  });
});
