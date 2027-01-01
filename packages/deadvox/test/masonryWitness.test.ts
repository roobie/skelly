// A novice lays and repairs brickwork from what stands, lies and flows in the world: nothing from loot or a kit.

import type { Vec3 } from '@skelly/engine/world';
import { expect, it } from 'vitest';
import { arrange, FEET, FLOOR, registry, witnessSite } from './fixtures/witnessSite.ts';
import { sweepGroup } from './sweeps.ts';

/** Soil to break with bare hands for the stones, beside the clay ground. */
const SOIL: Vec3[] = [
  [7, FLOOR, 6],
  [7, FLOOR, 5],
  [8, FLOOR, 5],
  [8, FLOOR, 6],
  [9, FLOOR, 5],
  [7, FLOOR, 3],
  [7, FLOOR, 4],
  [8, FLOOR, 4],
];
/** Clay ground to dig. */
const BANKS: Vec3[] = [
  [8, FLOOR, 8],
  [8, FLOOR, 7],
  [9, FLOOR, 7],
  [7, FLOOR, 7],
  [7, FLOOR, 8],
  [9, FLOOR, 8],
  [6, FLOOR, 6],
];
const POND: Vec3 = [10, FLOOR, 6];
const WALL: Vec3 = [6, FLOOR + 1, 7];
const NEW_BRICK: Vec3 = [6, FLOOR + 1, 5];

const firing = registry.recipes.get('kiln_fire_bricks')!;
const kilnDefinition = registry.furniture.get('brick_kiln')!;
const chamber = kilnDefinition.processor!.pocket;
const firebox = kilnDefinition.heatSource!.pocket!;
const [charge] = firing.components[0] as readonly { item: string; count: number }[];
/** As many pieces of a fuel as burn for the whole firing. */
const fuelFor = (fuel: string) =>
  Math.ceil(firing.timeGameMinutes / registry.items.get(fuel)!.fuel!.burnTimeGameMinutes);

// The firebox takes what lasts a batch: a drag turns no piece, and a move with no place picked may lay it flat.
it.each([
  ['log', ['dragIn']],
  ['log', ['load']],
  ['log', ['load', 'load', 'dragIn']],
  ['log', ['dragIn', 'load', 'dragIn']],
  ['charcoal', ['load']],
] as const)("fires a whole batch of bricks on a batch's fuel of %s (%j)", (fuel, ways) => {
  const made = witnessSite({ soil: [] });
  const { inventory, all, count } = made;
  const kiln = made.stand('brick_kiln', [3, FLOOR + 1, 7]);
  const pieces = fuelFor(fuel);
  const give = (type: string, amount: number) => {
    for (let given = 0; given < amount; given += 1) {
      arrange(inventory.add(inventory.create(type), { kind: 'pile', pos: FEET }), `find ${type}`);
    }
  };
  give(charge!.item, charge!.count);
  give(fuel, pieces);
  made.load(kiln, charge!.item, charge!.count, chamber);
  for (let piece = 0; piece < pieces; piece += 1) {
    made[ways[piece % ways.length]!](kiln, fuel, 1, firebox);
  }
  const lighter = inventory.create('lighter');
  arrange(inventory.add(lighter, { kind: 'hand', side: 'right' }), 'hold a lighter');
  expect(made.router.applyScreenCommand({ kind: 'furniture.fire', entityUid: kiln.uid, lit: true })).toBeUndefined();
  expect(
    made.router.applyScreenCommand({ kind: 'furniture.process', entityUid: kiln.uid, fire: true }),
  ).toBeUndefined();

  made.leaveFiring('kiln_fire_bricks');
  made.collect(kiln, 'fired_brick');

  expect(count('fired_brick')).toBeGreaterThan(0);
  expect(all(charge!.item)).toEqual([]);
});

// A walk of the whole route ticks through hours of work, so it runs with the slow tests.
sweepGroup('the whole route', () => {
  it('takes a novice from clay, stones, logs and a pond to laid and repaired brickwork', () => {
    const made = witnessSite({
      soil: SOIL,
      stamped: [
        { cell: POND, block: 'water' },
        { cell: WALL, block: 'brick' },
      ],
    });
    const { world, inventory, crafting, entities, all, count, finish } = made;
    const brick = registry.blockIds.get('brick')!;
    const logs = made.stand('log_pile', [2, FLOOR + 1, 4]);

    finish(crafting.takeApartEntity(logs.uid));
    finish(crafting.start('make_fire_drill'));
    const drill = all('fire_drill')[0]!;
    made.putDown(drill);
    for (const cell of BANKS) {
      finish(crafting.takeApartCell(cell, crafting.previewDigCell(cell).identity!));
    }
    made.crouch();
    // A wall the world was found with, damaged the way a start ships one.
    made.session.damageTerrainCell(WALL, registry.blockMaterials.get('masonry')!.durability / 2);
    for (const [index, cell] of SOIL.entries()) {
      // Bare fists hurt: the hands are rested halfway.
      if (index === SOIL.length / 2) {
        made.wait(3600);
      }
      made.punch(cell);
    }
    finish(crafting.place('build_brick_kiln', { kind: 'entity', pos: [3, FLOOR + 1, 7], facing: 'n' }));
    const kiln = [...entities.all].find((entity) => entity.type === 'brick_kiln')!;
    expect(kiln.fire?.lit).not.toBe(true);

    made.load(kiln, charge!.item, charge!.count, chamber);
    made.dragIn(kiln, 'log', fuelFor('log'), firebox);
    made.take(drill);
    expect(made.router.applyScreenCommand({ kind: 'furniture.fire', entityUid: kiln.uid, lit: true })).toBeUndefined();
    expect(
      made.router.applyScreenCommand({ kind: 'furniture.process', entityUid: kiln.uid, fire: true }),
    ).toBeUndefined();
    made.putDown(drill);

    // The jar is made over the kiln's own fire while the batch fires.
    finish(crafting.start('make_clay_jar'));
    const jar = all('clay_jar')[0]!;
    made.take(jar);
    made.aimAtWater();
    made.holdUse(3);
    const filled = jar.liquidContents?.kind === 'filled' ? jar.liquidContents.volumeMicrolitres : 0;
    expect(filled).toBeGreaterThan(0);
    expect(world.getBlock(...POND)).toBe(registry.blockIds.get('water'));

    made.putDown(jar);
    finish(crafting.start('mix_clay_mortar'));
    // Mortar draws water out of the jar and leaves the jar, and what it didn't need, behind.
    expect(all('clay_jar')).toEqual([jar]);
    expect(jar.liquidContents).toMatchObject({ kind: 'filled' });
    expect((jar.liquidContents as { volumeMicrolitres: number }).volumeMicrolitres).toBeLessThan(filled);

    made.leaveFiring('kiln_fire_bricks');
    made.collect(kiln, 'fired_brick');
    expect(count('fired_brick')).toBeGreaterThan(0);

    made.emptyHands();
    finish(crafting.place('lay_brick_masonry', { kind: 'cell', pos: NEW_BRICK }));
    expect(world.getBlock(...NEW_BRICK)).toBe(brick);

    const { damage } = world.blockDamage.get(WALL)!;
    const bricks = count('fired_brick');
    const mortar = count('clay_mortar');
    arrange(inventory.hands.left === undefined && inventory.hands.right === undefined, 'empty hands to repair');
    finish(crafting.repairCell('repair_brick', WALL, crafting.previewCellRepair('repair_brick', WALL).identity!));
    expect(world.getBlock(...WALL)).toBe(brick);
    expect(world.blockDamage.get(WALL)?.damage ?? 0).toBeLessThan(damage);
    expect(count('fired_brick')).toBeLessThan(bricks);
    expect(count('clay_mortar')).toBeLessThan(mortar);
  });
});
