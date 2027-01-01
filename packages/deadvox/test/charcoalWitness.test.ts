// A novice reaches charcoal from what stands and lies in the world: nothing from loot, a kit or a saw.

import { maxRecoveryOutputs, pieceRecoveryWork } from '@skelly/engine/internal/core/disassembly.ts';
import type { Vec3 } from '@skelly/engine/world';
import { expect, it } from 'vitest';
import { FLOOR, registry, witnessSite } from './fixtures/witnessSite.ts';

/** Cells of the clay ground ahead to dig, and of soil beside them to break with bare hands. */
const BANKS: Vec3[] = [
  [8, FLOOR, 8],
  [8, FLOOR, 7],
  [9, FLOOR, 7],
];
const SOIL: Vec3[] = [
  [7, FLOOR, 6],
  [7, FLOOR, 5],
  [8, FLOOR, 5],
  [8, FLOOR, 6],
];

it('takes a novice from sticks and logs through clay and a kiln to burning charcoal', () => {
  const made = witnessSite({ soil: SOIL });
  const { crafting, entities, all, count } = made;
  const logs = made.stand('log_pile', [2, FLOOR + 1, 4]);
  const stove = made.stand('wood_stove', [12, FLOOR + 1, 4]);

  made.finish(crafting.takeApartEntity(logs.uid));
  made.finish(crafting.start('make_fire_drill'));
  const drill = all('fire_drill')[0]!;
  made.putDown(drill);
  for (const cell of BANKS) {
    made.finish(crafting.takeApartCell(cell, crafting.previewDigCell(cell).identity!));
  }
  made.crouch();
  for (const cell of SOIL) {
    made.punch(cell);
  }
  expect(count('rubble_stone')).toBeGreaterThan(0);
  made.finish(crafting.place('build_charcoal_kiln', { kind: 'entity', pos: [3, FLOOR + 1, 7], facing: 'n' }));
  const kiln = [...entities.all].find((entity) => entity.type === 'charcoal_kiln')!;

  made.load(kiln, 'log', 2);
  made.take(drill);
  expect(
    made.router.applyScreenCommand({ kind: 'furniture.process', entityUid: kiln.uid, fire: true }),
  ).toBeUndefined();
  made.leaveFiring('kiln_charcoal_logs');
  expect(count('charcoal')).toBeGreaterThan(0);

  made.load(stove, 'charcoal', 1);
  expect(made.router.applyScreenCommand({ kind: 'furniture.fire', entityUid: stove.uid, lit: true })).toBeUndefined();
  expect(stove.fire?.lit).toBe(true);
});

it('gives back no clay when a used kiln is taken apart', () => {
  const made = witnessSite({ soil: SOIL });
  const { crafting, count } = made;
  const kiln = made.stand('charcoal_kiln', [3, FLOOR + 1, 7]);
  made.stand('log_pile', [2, FLOOR + 1, 4]);
  made.finish(crafting.takeApartEntity([...made.entities.all].find((entity) => entity.type === 'log_pile')!.uid));
  made.load(kiln, 'log', 2);
  const lighter = made.inventory.create('lighter');
  expect(made.inventory.add(lighter, { kind: 'hand', side: 'right' })).toBe(true);
  expect(
    made.router.applyScreenCommand({ kind: 'furniture.process', entityUid: kiln.uid, fire: true }),
  ).toBeUndefined();
  made.leaveFiring('kiln_charcoal_logs');
  expect(count('charcoal')).toBeGreaterThan(0);
  for (const item of made.all('charcoal')) {
    made.putDown(item);
  }
  made.putDown(lighter);

  made.finish(crafting.takeApartEntity(kiln.uid));

  expect(made.entities.byUid(kiln.uid)).toBeUndefined();
  expect(count('clay')).toBe(0);
  // Nor to the most skilled hands, whose shares a novice's rounding would hide.
  const work = pieceRecoveryWork(registry, 'charcoal_kiln')!;
  expect(maxRecoveryOutputs(registry, work).map(({ item }) => item)).not.toContain('clay');
});
