import { furnitureBounds } from '@skelly/engine/internal/core/skySnapshot.ts';
import { BlockEntities, type Vec3 } from '@skelly/engine/world';
import { expect, it } from 'vitest';
import { buildFixtureRegistry, fixtureMaterials, fixtureSounds } from './economyFixtures.ts';

const piece = (id: string, extra: object = {}) => ({
  id,
  name: id,
  size: [2, 2, 1],
  color: '#777777',
  material: 'bars_fixture',
  breach: { minimumStrength: 1, durability: 10 },
  ...extra,
});
const door = { methods: {}, handlingSimSeconds: 0.5 };
const gate = { seeThrough: true, door, shape: [{ position: [0, 0, 0], size: [2, 2, 0.1] }] };
const { registry } = buildFixtureRegistry([
  {
    source: 'bars-fixture',
    data: {
      furnitureMaterials: [{ ...fixtureMaterials()[0], id: 'bars_fixture' }],
      sounds: fixtureSounds(),
      furniture: [piece('bars', { seeThrough: true }), piece('bar_gate', gate), piece('slab')],
    },
  },
]);

it('stops a body at a see-through piece but neither sight nor light', () => {
  const pieces = new BlockEntities(registry);
  const stand = (type: string, x: number) => {
    const pos: Vec3 = [x, 0, 0];
    return pieces.add({ type, pos, size: [2, 2, 1], facing: 'n' })!;
  };
  const added = [stand('bars', 0), stand('bar_gate', 4), stand('slab', 8)];

  const stops = added.map(({ pos }) => [
    pieces.isSolid(...pos),
    pieces.obstructs(...pos, 'sight'),
    pieces.obstructs(...pos, 'light'),
  ]);

  expect(stops).toEqual([
    [true, false, false],
    [true, false, false],
    [true, true, true],
  ]);
  // Sky light reads its own boxes, so only the slab may shade it.
  expect(furnitureBounds(pieces).map(({ min }) => min)).toEqual([added[2]!.pos]);
});

it('reports a see-through door with nothing to draw it by', () => {
  const { issues } = buildFixtureRegistry([
    {
      source: 'blank-gate-fixture',
      data: {
        furnitureMaterials: [{ ...fixtureMaterials()[0], id: 'bars_fixture' }],
        sounds: fixtureSounds(),
        furniture: [piece('blank_gate', { seeThrough: true, door })],
      },
    },
  ]);

  expect(issues.map(({ message }) => message)).toContain('a see-through door draws only its shape or door detail');
});
