import { buildRegistry } from '@skelly/engine/content';
import { socketBoxes, socketPoints } from '@skelly/engine/world';
import { describe, expect, it } from 'vitest';
import inventoryContent from '../../mods/skelly.inventory/inventory.json' with { type: 'json' };
import content from '../mods/skelly.deadvox.scenario.test-house.plant-instruments-look/instruments.json' with {
  type: 'json',
};
import { FIXTURE_BLOW_SOUND, FIXTURE_MATERIAL, fixtureSources } from './economyFixtures.ts';

/**
 * The instrument fixture piece (two cells wide, four high, two deep) with a casing across its back cell and one socket
 * standing proud of that casing's front face, so its outward face is bare.
 */
const fixture = () => {
  const definition = structuredClone(content.furniture[0]!) as unknown as Record<string, unknown> & {
    power: Record<string, unknown>;
    shape?: unknown;
    solidFill?: number | undefined;
  };
  definition.shape = [{ position: [0, 0, 0], size: [2, 4, 1] }];
  definition.solidFill = 0.5;
  definition.power.sockets = [{ position: [0.5, 1.5, 0.6], pickSize: [0.2, 0.2, 0.2] }];
  const built = () =>
    buildRegistry(
      fixtureSources([
        {
          source: 'socket-fixture',
          data: {
            ...content,
            ...inventoryContent,
            furniture: [
              {
                ...definition,
                material: FIXTURE_MATERIAL,
                moveSounds: { lift: FIXTURE_BLOW_SOUND, drag: FIXTURE_BLOW_SOUND },
              },
            ],
          },
        },
      ]),
    );
  return { definition, built, issues: () => built().issues };
};

describe('power socket content admission', () => {
  it('admits a socket standing proud of its casing', () => {
    expect(fixture().issues()).toEqual([]);
  });

  it.each([
    ['lies outside the piece', 'furniture[0]'],
    ['sits on a piece with no shape', 'furniture[0]'],
    ['has its outward face covered by casing', 'furniture[0].power.sockets[0]'],
  ] as const)('refuses a socket that %s', (invalid, path) => {
    const { definition, issues } = fixture();
    const sockets = definition.power.sockets as { position: number[] }[];
    switch (invalid) {
      case 'lies outside the piece':
        sockets[0]!.position = [3, 1.5, 0.6];
        break;
      case 'sits on a piece with no shape':
        definition.shape = undefined;
        definition.solidFill = undefined;
        break;
      case 'has its outward face covered by casing':
        definition.shape = [{ position: [0, 0, 0], size: [2, 4, 1.5] }];
        break;
      default:
        throw new Error('unknown fixture mutation');
    }
    expect(issues().map((issue) => issue.path)).toEqual([path]);
  });
});

describe('socket world geometry', () => {
  const { definition, built } = fixture();
  const furniture = built().registry.furniture.get(definition.id as string)!;

  it('puts the point of each socket at the centre of its pick box, wherever the piece stands', () => {
    for (const facing of ['n', 'e', 's', 'w'] as const) {
      const piece = { facing, pos: [4, 1, 7] as [number, number, number] };
      const [box] = socketBoxes(piece, furniture);
      const [point] = socketPoints(piece, furniture);
      expect(point).toEqual(box!.min.map((low, axis) => (low + box!.max[axis]!) / 2));
    }
  });

  it('turns a socket with its piece, keeping its distance from the piece centre', () => {
    const origin = [0, 0, 0] as [number, number, number];
    const distance = (facing: 'n' | 'e' | 's' | 'w') => {
      const [point] = socketPoints({ facing, pos: origin }, furniture);
      // The footprint is square, so the piece centre is the same for every facing.
      return Math.hypot(point![0] - 1, point![2] - 1);
    };
    const [north, ...turned] = (['n', 'e', 's', 'w'] as const).map(distance);
    for (const value of turned) {
      expect(value).toBeCloseTo(north!);
    }
  });
});
