// The real guard tower under a horde: what stands on its legs, how the cab comes down and what a horde goes for.
// Why it is built so: `packages/deadvox/docs/holdout.md`, "Large sites".
import { boxIntersectsBody } from '@skelly/engine/internal/core/blockEntities.ts';
import { CanonicalTerrain } from '@skelly/engine/internal/core/canonicalTerrain.ts';
import { chunkLegs } from '@skelly/engine/internal/core/siegeLegs.ts';
import type { ColumnSource } from '@skelly/engine/internal/core/site.ts';
import type { BlockBox } from '@skelly/engine/internal/core/structure.ts';
import { cellsOf, placedBlockAt, placedCell, placedPieces, type Turn } from '@skelly/engine/internal/core/templates.ts';
import { PILE_GRID } from '@skelly/engine/inventory';
import { createSession, IDLE } from '@skelly/engine/session';
import { Chunk, createTerrainEvaluator, type TerrainPlan, type Vec3, World } from '@skelly/engine/world';
import { expect, it } from 'vitest';
import { stackActorFigureFiles } from './baseContentFiles.ts';
import { furnishedTower, isLeg, registry, scale, tower, towerCells } from './fixtures/furnishedTower.ts';

const blockAt = (cell: Vec3, turn: Turn = 0) => placedBlockAt({ template: tower, origin: [0, 0, 0], turn }, cell);
const solidAt = (cell: Vec3, turn: Turn = 0) => registry.blocks[blockAt(cell, turn) ?? 0]?.solid === true;
/** The template's solid cells, as authored. */
const solidCells = [...cellsOf(tower.size)].filter((cell) => solidAt(cell));
/** The lowest cell of each leg, as authored: a blow that breaks a leg takes one cell of it. */
const feet = solidCells.filter((cell) => isLeg(blockAt(cell)) && !isLeg(blockAt([cell[0], cell[1] - 1, cell[2]])));
const [hatch] = placedPieces({ template: tower, origin: [0, 0, 0], turn: 0 }).filter(
  (piece) => registry.furniture.get(piece.furniture)?.door?.hatch,
);
/** The course of the cab's floor, which the hatch lies in. */
const [, deck] = hatch!.pos;

/** Away from the tower, where a player is out of the way of its fall. */
const clear: Vec3 = [-4, 1, -4];
type Standing = ReturnType<typeof furnishedTower>;
/** The tower's footprint and the ring around it. */
const around = Array.from({ length: (tower.size[0] + 2) * (tower.size[2] + 2) }, (_, at): [number, number] => [
  (at % (tower.size[0] + 2)) - 1,
  Math.floor(at / (tower.size[0] + 2)) - 1,
]);
const solidIn = ({ world }: Standing, cell: Vec3) => registry.blocks[world.getBlock(...cell)]?.solid === true;
/** Solid cells with air somewhere between them and the ground. */
const hanging = (standing: Standing): Vec3[] =>
  around.flatMap(([x, z]) => {
    const column = Array.from({ length: tower.size[1] + 2 }, (_, y): Vec3 => [x, y, z]);
    const gap = column.findIndex((cell) => !solidIn(standing, cell));
    return gap < 0 ? [] : column.slice(gap).filter((cell) => solidIn(standing, cell));
  });
/** Furniture with nothing under any of its footprint. */
const unsupported = (standing: Standing) => {
  const { entities } = standing.session.inventory;
  return [...entities.records].filter(
    ({ pos, size }) =>
      !Array.from(
        { length: size[0] * size[2] },
        (_, at): Vec3 => [pos[0] + (at % size[0]), pos[1] - 1, pos[2] + Math.floor(at / size[0])],
      ).some((under) => solidIn(standing, under) || entities.at(...under) !== undefined),
  );
};
/** The blocks of the cab still in the cells the tower put them in. */
const cabStanding = ({ world }: Standing, turn: Turn) =>
  towerCells(turn).filter(({ cell, block }) => cell[1] >= deck && world.getBlock(...cell) === block);
const breakLegs = (standing: Standing, legs: readonly Vec3[]) => {
  for (const cell of legs) {
    standing.strike(cell);
    standing.step(0.5);
  }
  standing.settle();
};
const feetIn = (turn: Turn) => feet.map((cell) => placedCell({ size: tower.size, origin: [0, 0, 0], turn }, cell));

/** The ladder and the hatch over it, the way up the tower. */
const wayUp = ({ session }: Standing) => {
  const { entities } = session.inventory;
  return [...entities.records].filter((piece) => {
    const { climbable, door } = entities.defOf(piece);
    return climbable || door?.hatch;
  });
};

it.each([
  [0, 'shut'],
  [1, 'open'],
  [2, 'shut'],
  [3, 'open'],
] as const)('brings the whole cab to the ground with its last leg, in turn %i with the hatch %s', (turn, lid) => {
  const standing = furnishedTower({ turn, spawn: clear });
  const [hatchPiece] = wayUp(standing).filter((piece) => standing.session.entities.defOf(piece).door);
  if (lid === 'open') {
    expect(standing.session.entities.setOpen(hatchPiece!, true)).toBeUndefined();
  }
  const legs = feetIn(turn);
  const cab = cabStanding(standing, turn).length;
  expect(legs).toHaveLength(4);
  breakLegs(standing, legs.slice(1));
  expect(cabStanding(standing, turn).length).toBeGreaterThan(cab / 2);
  breakLegs(standing, legs.slice(0, 1));
  expect(cabStanding(standing, turn)).toEqual([]);
  expect(wayUp(standing)).toEqual([]);
  expect(hanging(standing)).toEqual([]);
  expect(unsupported(standing)).toEqual([]);
  // The wreck lies on the ground: fallen legs that bear weight leave pillars up to where the floor was.
  expect(around.filter(([x, z]) => solidIn(standing, [x, deck, z]))).toEqual([]);
});

it('takes a window down with the wall under it, whether its sash is open or its pane gone', () => {
  const standing = furnishedTower({ spawn: clear });
  const { entities } = standing.session.inventory;
  const windows = () => [...entities.records].filter((piece) => piece.window);
  const [opened, broken] = windows();
  const inside: Vec3 = [tower.size[0] / 2, deck + 2, tower.size[2] / 2];
  expect(entities.operateWindow(opened!, 'unlatch', inside, [])).toBeUndefined();
  expect(entities.operateWindow(opened!, 'open', inside, [])).toBeUndefined();
  entities.hitWindowPane(broken!, { force: 1000, continuation: 0 });
  expect(broken!.window!.pane).toBe('missing');
  // Furniture resting on the open sill goes the way its floor's loss takes it, not left in the air. Its origin is its
  // own, since the window keeps the one it was built at.
  const [x, y, z] = opened!.pos;
  const sill: Vec3 = [x, y, z + 1];
  const resting = entities.add({
    type: 'key_box',
    pos: sill,
    size: registry.furniture.get('key_box')!.size,
    facing: opened!.facing,
  })!;
  expect(resting.size).toEqual([1, 1, 1]);
  expect(entities.windowAt(...sill)).toBe(opened);
  expect(entities.filling(...sill)).toBe(resting);
  breakLegs(standing, feetIn(0));
  expect([...entities.records]).not.toContain(resting);
  expect(windows()).toEqual([]);
  expect(unsupported(standing)).toEqual([]);
});

it('leaves nothing hanging and loses nothing when the fall lands on a crowded floor', () => {
  const standing = furnishedTower({ spawn: clear });
  const { inventory } = standing.session;
  // Bulky things, so a few of them leave a cell no room.
  const bulky = [...registry.items.values()]
    .filter(({ size, vehicle }) => !vehicle && size[0] * size[1] >= (PILE_GRID.w * PILE_GRID.h) / 4)
    .map(({ id }) => id);
  const filled: number[] = [];
  for (const [x, z] of around) {
    for (const type of bulky) {
      for (;;) {
        const item = inventory.createRolled({ type, count: 1, condition: 1 });
        if (solidIn(standing, [x, 1, z]) || !inventory.add(item, { kind: 'pile', pos: [x, 1, z] })) {
          break;
        }
        filled.push(item.uid);
      }
    }
  }
  expect(filled.length).toBeGreaterThan(around.length / 2);
  breakLegs(standing, feetIn(0));
  expect(hanging(standing)).toEqual([]);
  expect(filled.filter((uid) => !inventory.itemByUid(uid))).toEqual([]);
});

it('brings what lies on the cab floor down with it, in a pile or buried in the rubble', () => {
  const standing = furnishedTower({ turn: 1, spawn: clear });
  const { inventory } = standing.session;
  const { world } = standing;
  const laid = around.flatMap(([x, z]) => {
    const cell: Vec3 = [x, deck + 1, z];
    if (!solidIn(standing, [x, deck, z]) || solidIn(standing, cell) || inventory.entities.at(...cell)) {
      return [];
    }
    const item = inventory.createRolled({ type: 'rag', count: 1, condition: 1 });
    expect(inventory.add(item, { kind: 'pile', pos: cell })).toBeTruthy();
    return [item.uid];
  });
  expect(laid.length).toBeGreaterThan(8);
  breakLegs(standing, feetIn(1));
  expect(cabStanding(standing, 1)).toEqual([]);
  const columns = around.flatMap(([x, z]) => Array.from({ length: tower.size[1] + 2 }, (_, y): Vec3 => [x, y, z]));
  const piled = columns.filter((cell) => inventory.pileAt(cell));
  expect(
    piled.filter(([x, y, z]) => !(solidIn(standing, [x, y - 1, z]) || inventory.entities.at(x, y - 1, z))),
  ).toEqual([]);
  const found = new Set([
    ...piled.flatMap((cell) => inventory.pileAt(cell)!.items.map(({ item }) => item.uid)),
    ...columns.flatMap((cell) => world.rubble.contents(cell).map(({ item }) => item.uid)),
  ]);
  expect(laid.filter((uid) => !found.has(uid))).toEqual([]);
});

const blockId = (id: string) => registry.blockIds.get(id)!;

it('finds a leg put into ground it has already read through', () => {
  const world = new World();
  const mayHoldLeg = chunkLegs(world, registry);
  world.addChunk(new Chunk(0, 0, 0));
  world.setBlock(1, 0, 1, blockId('concrete'));
  const box: [Vec3, Vec3] = [
    [-4, 0, -4],
    [8, 8, 8],
  ];
  expect(mayHoldLeg(...box)).toBe(false);
  world.setBlock(2, 1, 2, blockId('steel_leg'));
  expect(mayHoldLeg(...box)).toBe(true);
});

/** The tower on flat ground in a session, its legs built of `legs`, with the player in the cab and a wave sent at it. */
const sentAt = (legs: string) => {
  const world = new World();
  const ground = blockId('concrete');
  const structures: BlockBox[] = solidCells.map((cell) => ({
    min: cell,
    max: [cell[0] + 1, cell[1] + 1, cell[2] + 1],
    block: isLeg(blockAt(cell)) ? blockId(legs) : blockAt(cell)!,
  }));
  const terrain: TerrainPlan = {
    seed: 7,
    scale,
    blocks: { grass: ground, dirt: ground, rock: ground, sand: ground, water: ground },
    shape: {
      minHeightMetres: 0,
      maxHeightMetres: 0,
      beachBelowMetres: 0,
      dirtDepthMetres: 1,
      featureSizeMetres: 1,
      octaves: 1,
    },
    site: {
      kind: 'weathering-pad',
      data: {
        blockSize: scale.blockSize,
        padTop: 0,
        heightPad: { x0: 0, x1: 0, z0: 0, z1: 0 },
        materialPad: { x0: 0, x1: 0, z0: 0, z1: 0 },
        concrete: ground,
        structures: [],
      },
    },
    structures,
  };
  const canonical = new CanonicalTerrain(world, createTerrainEvaluator(terrain));
  const source: ColumnSource = {
    furnitureIn: () => [],
    lootPointsIn: () => [],
    supplySourcesIn: () => [],
    actorsIn: () => [],
  };
  const session = createSession({
    registry,
    actorFigureFiles: stackActorFigureFiles(registry),
    world,
    scale,
    seed: 7,
    start: 43_200,
    spawn: [3.5, deck + 1, 1.5],
    terrainDestruction: { terrain: canonical, source },
    isSolid: (x, y, z) => registry.blocks[world.getBlock(x, y, z)]?.solid === true,
    isOpaque: (x, y, z) => registry.blocks[world.getBlock(x, y, z)]?.solid === true,
    ready: () => false,
    actorReady: () => true,
    controls: {
      active: () => true,
      intent: () => IDLE,
      yaw: () => 0,
      pitch: () => 0,
      walking: () => false,
      descending: () => false,
    },
    audio: { play: () => undefined },
    notice: () => undefined,
    onRead: () => undefined,
  });
  for (let cx = -1; cx <= 1; cx++) {
    for (let cz = -1; cz <= 1; cz++) {
      canonical.ensureColumn(cx, cz);
    }
  }
  session.actors.releaseHorde('wave', registry.actors.get('shambler')!, {
    center: [3.5, 1, -12],
    count: 5,
    target: [3.5, 1, 3.5],
  });
  const hurt = () => feet.filter((cell) => (world.blockDamage.get(cell)?.damage ?? 0) > 0);
  for (let frame = 1; frame <= 60 * 30 && hurt().length === 0; frame++) {
    session.actors.tick(1 / 60, frame / 60);
    if (frame % 30 === 0) {
      session.actors.tickBackground(0.5, frame / 60);
    }
  }
  return { hurt: hurt(), besieging: session.actors.snapshotState().hordes.some(({ siege }) => siege) };
};

it('brings a horde to the legs of the tower its prey is up in', () => {
  const { hurt, besieging } = sentAt('steel_leg');
  expect(besieging).toBe(true);
  expect(hurt).toHaveLength(1);
});

it('leaves a tower on plain joists alone', () => {
  const { hurt, besieging } = sentAt('steel_joist');
  expect(besieging).toBe(false);
  expect(hurt).toEqual([]);
});

it('counts a buried member neither in the blows on a leg nor as one still getting somewhere', () => {
  const standing = furnishedTower({ spawn: [3.5, deck + 1, 1.5] });
  const { session, world, step } = standing;
  // Three: what it takes to hurt a leg.
  session.actors.releaseHorde('wave', registry.actors.get('shambler')!, {
    center: [3.5, 1, -12],
    count: 3,
    target: [3.5, 1, 3.5],
  });
  const damage = () => feet.reduce((sum, cell) => sum + (world.blockDamage.get(cell)?.damage ?? 0), 0);
  for (let frame = 0; frame < 1200 && damage() === 0; frame++) {
    step(0.05);
  }
  expect(damage()).toBeGreaterThan(0);
  const members = [...session.actors.store.entries()].map(([, actor]) => actor);
  // A member in its cooldown, which burial freezes, and a column that it alone stands in.
  const [x, z, striker] = members
    .filter(({ attackWait, agent }) => attackWait > 0 || agent!.obstacleBashWait > 0)
    .flatMap((member) =>
      [-1, 0, 1].flatMap((dx) =>
        [-1, 0, 1].map((dz) => {
          const [mx, , mz] = member.body.pos;
          return [Math.floor(mx) + dx, Math.floor(mz) + dz, member] as const;
        }),
      ),
    )
    .find(
      ([cx, cz, member]) =>
        !solidIn(standing, [cx, 1, cz]) &&
        members.every((each) => boxIntersectsBody([cx, 1, cz], [1, 8, 1], each.body) === (each === member)),
    )!;
  // Kerbs round it wherever no other member stands, so that the fall finds it no way out.
  for (const [dx, dz] of [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
  ] as const) {
    const kerb: Vec3 = [x + dx, 1, z + dz];
    if (
      !(
        solidIn(standing, kerb) ||
        members.some((each) => each !== striker && boxIntersectsBody(kerb, [1, 1, 1], each.body))
      )
    ) {
      world.setBlock(...kerb, blockId('dirt'));
    }
  }
  world.setBlock(x, 7, z, blockId('dirt'));
  world.setBlock(x, 8, z, blockId('dirt'));
  standing.strike([x, 7, z]);
  step(0.2);
  expect(members.filter(({ body }) => body.buried)).toEqual([striker]);
  const then = damage();
  const horde = () => session.actors.snapshotState().hordes[0]!;
  for (let second = 0; second < 180 && !horde().refused; second++) {
    step(1);
  }
  expect(damage()).toBe(then);
  expect(horde().refused).toBeDefined();
  expect(horde().siege).toBeUndefined();
});

it.each(['open', 'broken'])('breaks the whole sill under the %s window, whose frame goes with it', (state) => {
  const standing = furnishedTower({ spawn: clear });
  const { world } = standing;
  const { entities } = standing.session.inventory;
  const { type, size, facing } = [...entities.records].find((piece) => piece.window)!;
  // A sill on open ground, one block of it under each column of the window.
  const sill = [...cellsOf([size[0], 1, size[2]])].map(([x, y, z]): Vec3 => [20 + x, 1 + y, 20 + z]);
  for (const cell of sill) {
    world.setBlock(...cell, blockId('concrete'));
  }
  const window = entities.add({ type, pos: [20, 2, 20], size: [...size], facing })!;
  if (state === 'open') {
    // Only the side the latch is on answers.
    for (const beside of [-3, 3]) {
      const from: Vec3 = size[0] > size[2] ? [21, 3, 20 + beside] : [20 + beside, 3, 21];
      if (entities.operateWindow(window, 'unlatch', from, []) === undefined) {
        entities.operateWindow(window, 'open', from, []);
      }
    }
    expect(window.window!.open).toBe(true);
  } else {
    entities.hitWindowPane(window, { force: 1000, continuation: 0 });
    expect(window.window!.pane).toBe('missing');
  }
  for (const cell of sill) {
    standing.strike(cell);
  }
  standing.settle();
  expect(sill.filter((cell) => solidIn(standing, cell))).toEqual([]);
  expect([...entities.records]).not.toContain(window);
});

it('lands no blow of a siege on a cell that no leg stands in any more', () => {
  const standing = furnishedTower({ spawn: clear });
  const { session, world } = standing;
  const [leg] = feetIn(0);
  const blow = { strength: 1000, kind: 'blunt' } as const;
  world.setBlock(...leg!, blockId('concrete'));
  // Asked of the seam: a member only strikes a fallen leg's cell in the half second before its horde looks again.
  // biome-ignore lint/complexity/useLiteralKeys: the literal key reaches the private member
  expect(session.actors['options'].strikeLeg!(leg!, blow, [blow])).toBeUndefined();
  expect(world.getBlock(...leg!)).toBe(blockId('concrete'));
  expect(world.blockDamage.get(leg!)).toBeUndefined();
});

const LEG = registry.blocks[blockId('steel_leg')]!;
const LEG_STEEL = registry.blockMaterials.get(LEG.material)!;

/** A leg like the tower's, but for taking `times` its damage to break in a siege. */
const legHolding = (times: number): string => {
  const id = `test_leg_holding_${times}`;
  if (!registry.blockIds.has(id)) {
    registry.blockIds.set(id, registry.blocks.length);
    registry.blocks.push({ ...LEG, id, siegeLeg: { durability: times * LEG.siegeLeg!.durability } });
  }
  return id;
};
/** A blow that gets `strength` past the leg's steel. */
const blowPast = (strength: number) =>
  ({ strength: strength / (1 - LEG_STEEL.resistance.blunt!), kind: 'blunt' }) as const;
/** A furnished tower whose legs take `times` the tower's in a siege, with the seam a besieging blow lands by. */
const legged = (times: number) => {
  const standing = furnishedTower({ spawn: clear, legs: legHolding(times) });
  const [cell] = feetIn(0);
  return {
    ...standing,
    cell: cell!,
    // Asked of the seam: a member only strikes as its own strength and cooldown let it.
    besiege: (blow: ReturnType<typeof blowPast>, others: number) =>
      // biome-ignore lint/complexity/useLiteralKeys: the literal key reaches the private member
      standing.session.actors['options'].strikeLeg!(
        cell!,
        blow,
        Array.from({ length: others + 1 }, () => blow),
      )?.outcome,
    damage: () => standing.world.blockDamage.get(cell!)?.damage ?? 0,
  };
};

it.each([1, 2])("harms a besieged leg by the striker's own share of what %i times its siege damage is", (times) => {
  const { besiege, damage } = legged(times);
  const strength = LEG_STEEL.minimumStrength;
  const takes = times * LEG.siegeLeg!.durability;
  const strike = () => besiege(blowPast(strength), 2);
  expect(strike()).toBe('damaged');
  expect(damage() / LEG_STEEL.durability).toBeCloseTo(strength / takes, 10);
  const breaking = Math.ceil(takes / strength);
  for (let blows = 2; blows < breaking; blows++) {
    expect(strike()).toBe('damaged');
  }
  // One blow to spare, for a sum that rounds just short of the leg's.
  const last = strike();
  expect(last === 'damaged' ? strike() : last).toBe('broken');
});

it('harms a leg outside a siege as much whatever it takes in one', () => {
  const harm = (times: number) => {
    const { cell, session, damage } = legged(times);
    session.strikeTerrainCell(cell, blowPast(2 * LEG_STEEL.minimumStrength), 'force');
    return damage();
  };
  expect(harm(1)).toBeGreaterThan(0);
  expect(harm(4)).toBe(harm(1));
});

it('harms a besieged leg with a crowd whose blows only together reach what its steel gives to', () => {
  const { besiege, damage } = legged(1);
  expect(besiege(blowPast(LEG_STEEL.minimumStrength / 3), 2)).toBe('damaged');
  expect(damage()).toBeGreaterThan(0);
});
