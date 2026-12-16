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

  // The fixture socket's pick box runs from 1 to 1.2 out of the back face and 0.9 to 1.1 across; its drawn plate is
  // narrower and shallower than that.
  const drawn = (definition: ReturnType<typeof fixture>['definition']) => {
    const [socket] = definition.power.sockets as Record<string, unknown>[];
    socket!.shape = [{ position: [0.92, 1.92, 1], size: [0.16, 0.16, 0.05] }];
  };

  it('refuses a drawn socket buried by casing that stops short of its pick box', () => {
    const { definition, issues } = fixture();
    drawn(definition);
    definition.shape = [{ position: [0, 0, 0], size: [2, 4, 1.1] }];
    expect(issues().map((issue) => issue.path)).toEqual(['furniture[0].power.sockets[0]']);
  });

  it('refuses a socket whose drawn plate shows but whose pick box lies inside the casing', () => {
    const { definition, issues } = fixture();
    drawn(definition);
    (definition.power.sockets as { position: number[] }[])[0]!.position = [0.5, 1.5, 0.3];
    expect(issues().map((issue) => issue.path)).toEqual(['furniture[0].power.sockets[0]']);
  });

  it('admits a drawn socket beside casing that grazes only its pick box margin', () => {
    const { definition, issues } = fixture();
    drawn(definition);
    definition.shape = [
      { position: [0, 0, 0], size: [2, 4, 1] },
      { position: [1.09, 0, 1], size: [0.91, 4, 1] },
    ];
    expect(issues()).toEqual([]);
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

  it('turns a socket with its piece by its facing', () => {
    // The socket's pick centre sits 0.3 left of and 0.1 behind the footprint centre (1, 1) when facing north. Each
    // quarter turn clockwise seen from above carries the north-facing front to the east, so an offset (x, z) becomes
    // (-z, x). The footprint is square, so the centre stays put.
    const expected = { n: [-0.3, 0.1], e: [-0.1, -0.3], s: [0.3, -0.1], w: [0.1, 0.3] } as const;
    const { definition: offCentre, built: builtOffCentre } = fixture();
    (offCentre.power.sockets as { position: number[] }[])[0]!.position = [0.2, 1.5, 0.6];
    const piece = builtOffCentre().registry.furniture.get(offCentre.id as string)!;
    for (const [facing, [x, z]] of Object.entries(expected) as [keyof typeof expected, readonly number[]][]) {
      const [point] = socketPoints({ facing, pos: [0, 0, 0] }, piece);
      expect(point![0]).toBeCloseTo(1 + x!);
      expect(point![1]).toBeCloseTo(2);
      expect(point![2]).toBeCloseTo(1 + z!);
    }
  });
});
