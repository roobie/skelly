import type { Vec3 } from '../../../../tools/content/lib/map-types.ts';
import persistent from '../../../../tools/content/lib/persistent-attempt-policy.json' with { type: 'json' };
import { fixture, fixtureBase, notSiteDefault } from '../../../../tools/content/lib/start-kit.ts';

const site = 'turret_look';
const lootContext = { usage: ['Residential'], tier: 'Tier1' };

// A yard in blocks, -Z north, open to the south: a window and a gap in the fence face the group.
const size: Vec3 = [25, 7, 14];
const palette: Record<string, unknown> = {
  '=': 'concrete',
  '.': 'air',
  P: { furniture: 'fence_panel' },
  K: { furniture: 'clear_hinged_window', fixed: true },
  T: { furniture: 'laser_turret' },
  B: { furniture: 'main_breaker', fixed: true },
  F: { furniture: 'fuel_generator', fixed: true },
  N: { furniture: 'siren', fixed: true },
};

const layers = Array.from({ length: size[1] }, (_, y) =>
  Array.from({ length: size[2] }, () => Array.from({ length: size[0] }, (): string => (y === 0 ? '=' : '.'))),
);
/** Fills a box of blocks with `char`. */
const fill = (char: string, [x, y, z]: Vec3, [width, height, depth]: Vec3) => {
  for (let dy = 0; dy < height; dy++) {
    for (let dz = 0; dz < depth; dz++) {
      for (let dx = 0; dx < width; dx++) {
        layers[y + dy]![z + dz]![x + dx] = char;
      }
    }
  }
};
fill('=', [0, 1, 1], [1, 4, 13]);
fill('=', [24, 1, 1], [1, 4, 13]);
// The north side: the window's wall, then two panels with the gap between them.
fill('=', [1, 1, 1], [8, 6, 1]);
// The big window: a frame stops the whole block it stands in, so a house casement leaves one block to see through.
// On a sill, so a broken pane is no doorway.
fill('K', [3, 2, 1], [4, 5, 1]);
fill('P', [9, 1, 1], [4, 4, 1]);
fill('P', [17, 1, 1], [4, 4, 1]);
fill('=', [21, 1, 1], [3, 4, 1]);

const turret: Vec3 = [2, 4, 2];
const gapTurret: Vec3 = [14, 1, 6];
// Against the sill, with the laser at its right side, not the middle of its foot, before the opening.
const windowTurret: Vec3 = [4, 1, 2];
fill('T', gapTurret, turret);
fill('T', windowTurret, turret);
fill('B', [1, 1, 12], [1, 2, 1]);
const generators: Vec3[] = [
  [3, 1, 12],
  [6, 1, 12],
  [9, 1, 12],
];
for (const at of generators) {
  fill('F', at, [2, 2, 2]);
}
fill('N', [20, 1, 12], [1, 3, 1]);

const origin: Vec3 = [-6, 21, -6];
/** A block of the yard as a world block. */
const block = (x: number, y: number, z: number): Vec3 => [origin[0] * 2 + x, origin[1] * 2 + y, origin[2] * 2 + z];

export default {
  // Kept in the look start until the emitter has a loot row (#2320) and a production world can yield a turret.
  recipes: [
    {
      id: 'repair_laser_turret',
      category: 'repair_electrical',
      kind: 'repair',
      tags: ['electrical', 'metal'],
      searchTerms: ['turret', 'laser'],
      result: { item: 'scrap_steel', count: 1 },
      timeGameMinutes: 15,
      skillUnlock: { skill: 'mechanics', level: 1 },
      skills: { mechanics: 1 },
      qualities: { screwing: 1 },
      components: [[{ item: 'circuit_board', count: 1 }], [{ item: 'copper_wire', count: 1 }]],
      repair: { entity: 'laser_turret', skill: 'mechanics', amount: 20, perSkill: 10 },
    },
  ],
  templates: [
    {
      id: 'turret_look_yard',
      size,
      lootContext,
      palette,
      layers: layers.map((layer) => layer.map((row) => row.join(''))),
    },
    {
      // Built apart, so no wiring reaches it: it takes a cable.
      id: 'turret_look_loose',
      size: [2, 5, 2],
      lootContext,
      palette: { '=': 'concrete', '.': 'air', T: { furniture: 'laser_turret', wear: 0.5 } },
      layers: [['==', '=='], ...Array.from({ length: 4 }, () => ['TT', 'TT'])],
    },
  ],
  layouts: [
    {
      id: site,
      bounds: { x0: -32, z0: -64, x1: 32, z1: 32 },
      ground: 21,
      terrain: [],
      woodlands: [],
      tracks: [],
      actors: [],
      lootContext,
      buildings: [
        { template: 'turret_look_yard', grid: 'turret_look', position: origin, rotation: 0 },
        { template: 'turret_look_loose', position: [2, 21, 1.5], rotation: 0, wired: false },
      ],
      // Beyond the reach of their sight: they stand until the siren calls them.
      hordes: [{ id: 'turret_look_group', position: [0, 21.5, -52], members: [6, 6] }],
      player: { position: [0, 21.5, -1], bearing: 0 },
      attemptPolicy: persistent,
    },
  ],
  starts: [
    notSiteDefault(
      fixture({
        id: site,
        site,
        startTimeGameTimeOfDay: '18:15',
        // A cable and a repair's tool and parts, by the loose turret.
        kit: [
          ...fixtureBase.kit,
          ...(['power_cable', 'screwdriver', 'circuit_board', 'copper_wire'] as const).map((item) => ({
            id: `turret_${item}`,
            item,
            destination: { kind: 'pile' as const, pos: block(19, 1, 15) },
          })),
        ],
        switches: [
          ...generators.map((at) => ({ furniture: 'fuel_generator', at: block(...at), enabled: true })),
          ...[gapTurret, windowTurret].map((at) => ({ furniture: 'laser_turret', at: block(...at), enabled: true })),
        ],
      }),
    ),
  ],
};
