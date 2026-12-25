import { BlockEntities, type BlockEntity, fenceRun, type Vec3 } from '@skelly/engine/world';
import { expect, it } from 'vitest';
import { buildFixtureRegistry, fixtureMaterials, fixtureSounds } from './economyFixtures.ts';

// The fixture material has no damaged looks, so damage alone never redraws a piece.
const piece = (id: string, size: Vec3, extra: object = {}) => ({
  id,
  name: id,
  size,
  color: '#777777',
  material: 'fence_fixture',
  breach: { minimumStrength: 1, durability: 10 },
  fence: true,
  ...extra,
});
const { registry, issues } = buildFixtureRegistry([
  {
    source: 'fence-fixture',
    data: {
      furnitureMaterials: [{ ...fixtureMaterials()[0], id: 'fence_fixture' }],
      sounds: fixtureSounds(),
      furniture: [
        piece('run_panel', [4, 4, 1]),
        piece('run_post', [1, 4, 1]),
        piece('run_gate', [2, 4, 1], { door: { methods: {}, handlingSimSeconds: 0.5 } }),
        { ...piece('run_crate', [1, 4, 1]), fence: undefined },
      ],
    },
  },
]);
const SMASH = { strength: 1000, kind: 'blunt' } as const;

const standing = (pieces: BlockEntities, type: string, pos: Vec3, facing: 'n' | 'e' = 'n'): BlockEntity => {
  const [width, height, depth] = registry.furniture.get(type)!.size;
  const size: Vec3 = facing === 'n' ? [width, height, depth] : [depth, height, width];
  return pieces.add({ type, pos, size, facing })!;
};
const uids = (...members: BlockEntity[]) => members.map(({ uid }) => uid).sort((a, b) => a - b);
const run = (pieces: BlockEntities, start: BlockEntity) => fenceRun(pieces, start).map(({ uid }) => uid);

it('builds the fence fixture without issues', () => {
  expect(issues).toEqual([]);
});

it('joins fence pieces that share a side, round a corner and down a branch', () => {
  const pieces = new BlockEntities(registry);
  const first = standing(pieces, 'run_panel', [0, 0, 0]);
  const second = standing(pieces, 'run_panel', [4, 0, 0]);
  const turned = standing(pieces, 'run_panel', [7, 0, 1], 'e');
  const branch = standing(pieces, 'run_post', [2, 0, 1]);
  const all = uids(first, second, turned, branch);

  for (const start of [first, second, turned, branch]) {
    expect(run(pieces, start)).toEqual(all);
  }
});

it('leaves apart pieces that meet at a corner point, stand on another level, leave a gap or are not fence', () => {
  const pieces = new BlockEntities(registry);
  const panel = standing(pieces, 'run_panel', [0, 0, 0]);
  const corner = standing(pieces, 'run_post', [4, 0, 1]);
  const above = standing(pieces, 'run_post', [2, 4, 0]);
  const raised = standing(pieces, 'run_post', [-1, 1, 0]);
  const beyondGap = standing(pieces, 'run_post', [2, 0, 2]);
  const crate = standing(pieces, 'run_crate', [4, 0, 0]);
  const pastCrate = standing(pieces, 'run_post', [5, 0, 0]);

  expect(run(pieces, panel)).toEqual(uids(panel));
  for (const apart of [corner, above, raised, beyondGap, pastCrate]) {
    expect(run(pieces, apart)).toEqual(uids(apart));
  }
  expect(run(pieces, crate)).toEqual([]);
});

it('conducts through a gate open or shut, and splits once the gate is smashed', () => {
  const pieces = new BlockEntities(registry);
  const left = standing(pieces, 'run_post', [0, 0, 0]);
  const gate = standing(pieces, 'run_gate', [1, 0, 0]);
  const right = standing(pieces, 'run_post', [3, 0, 0]);
  expect(run(pieces, left)).toEqual(uids(left, gate, right));

  expect(pieces.setOpen(gate, true)).toBeUndefined();
  expect(run(pieces, left)).toEqual(uids(left, gate, right));

  // An open leaf is a gap rather than a target, so shut it to smash it.
  expect(pieces.setOpen(gate, false)).toBeUndefined();
  expect(pieces.bash(gate, SMASH)).toBe('broken');
  expect(run(pieces, left)).toEqual(uids(left));
  expect(run(pieces, right)).toEqual(uids(right));
  expect(run(pieces, gate)).toEqual([]);
});

it('splits at a panel ruined while it still stands, though its look has not changed', () => {
  const pieces = new BlockEntities(registry);
  const left = standing(pieces, 'run_post', [0, 0, 0]);
  const middle = standing(pieces, 'run_panel', [1, 0, 0]);
  const right = standing(pieces, 'run_post', [5, 0, 0]);
  expect(run(pieces, left)).toEqual(uids(left, middle, right));

  // Its caller destroys a ruined piece at once; where that finds no room it stays like this.
  expect(pieces.bash(middle, SMASH)).toBe('ruined');
  expect(pieces.stands(middle)).toBe(true);
  expect(run(pieces, left)).toEqual(uids(left));
  expect(run(pieces, right)).toEqual(uids(right));
  expect(run(pieces, middle)).toEqual([]);
});

it('keeps a loop whole after one piece is carried off, and splits it after a second', () => {
  const pieces = new BlockEntities(registry);
  const north = standing(pieces, 'run_panel', [0, 0, 0]);
  const south = standing(pieces, 'run_panel', [0, 0, 5]);
  const west = standing(pieces, 'run_panel', [0, 0, 1], 'e');
  const east = standing(pieces, 'run_panel', [3, 0, 1], 'e');
  expect(run(pieces, north)).toEqual(uids(north, south, west, east));

  pieces.lift(west);
  expect(run(pieces, north)).toEqual(uids(north, south, east));
  expect(run(pieces, west)).toEqual([]);

  pieces.destroy(east);
  expect(run(pieces, north)).toEqual(uids(north));
  expect(run(pieces, south)).toEqual(uids(south));
});
