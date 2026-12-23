import type { Vec3 } from '../../../../tools/content/lib/map-types.ts';
import persistent from '../../../../tools/content/lib/persistent-attempt-policy.json' with { type: 'json' };
import { day, fixture, fixtureBase, notSiteDefault } from '../../../../tools/content/lib/start-kit.ts';

const site = 'fence_look';
const lootContext = { usage: ['Residential'], tier: 'Tier1' };

// A yard walled on the west and south and fenced on the north and east, in blocks; -Z is north.
const size: Vec3 = [25, 5, 18];
const palette: Record<string, unknown> = {
  '=': 'concrete',
  '.': 'air',
  E: { furniture: 'fence_energiser', facing: 's' },
  P: { furniture: 'fence_panel' },
  // Worn enough to repair, and still live.
  W: { furniture: 'fence_panel', wear: 0.5 },
  G: { furniture: 'fence_gate', fixed: true },
  // Turned along the east side; the loose one is the spare.
  Q: { furniture: 'fence_panel', facing: 'e' },
  B: { furniture: 'main_breaker', fixed: true },
  O: { furniture: 'solar_panel', fixed: true },
  N: { furniture: 'siren', fixed: true },
};

const layers = Array.from({ length: size[1] }, (_, y) =>
  Array.from({ length: size[2] }, () => Array.from({ length: size[0] }, (): string => (y === 0 ? '=' : '.'))),
);
/** Fills a box standing `height` high on the floor with `char`. */
const stand = (char: string, [x, z]: [number, number], [width, height, depth]: Vec3) => {
  for (let y = 1; y <= height; y++) {
    for (let dz = 0; dz < depth; dz++) {
      for (let dx = 0; dx < width; dx++) {
        layers[y]![z + dz]![x + dx] = char;
      }
    }
  }
};
// The walls.
stand('=', [0, 1], [1, 4, 17]);
stand('=', [1, 17], [24, 4, 1]);
// The north side, from the energiser to the corner, with the gate in the middle.
stand('E', [1, 1], [1, 3, 1]);
for (const x of [2, 12, 16, 20]) {
  stand('P', [x, 1], [4, 4, 1]);
}
stand('W', [6, 1], [4, 4, 1]);
stand('G', [10, 1], [2, 4, 1]);
// The east side. The third panel is missing, so the one beyond it is dead.
for (const z of [1, 5, 13]) {
  stand('Q', [24, z], [1, 4, 4]);
}
stand('Q', [21, 12], [1, 4, 4]);
stand('B', [3, 16], [1, 2, 1]);
stand('O', [6, 14], [4, 1, 2]);
stand('O', [11, 14], [4, 1, 2]);
stand('N', [17, 14], [1, 3, 1]);

const origin: Vec3 = [-6, 21, -6];
/** A block of the yard as a world block. */
const block = (x: number, y: number, z: number): Vec3 => [origin[0] * 2 + x, origin[1] * 2 + y, origin[2] * 2 + z];

export default {
  templates: [
    {
      id: 'fence_look_yard',
      size,
      lootContext,
      palette,
      layers: layers.map((layer) => layer.map((row) => row.join(''))),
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
      buildings: [{ template: 'fence_look_yard', grid: 'fence_look', position: origin, rotation: 0 }],
      // Beyond the reach of their sight: they stand until the siren calls them.
      hordes: [{ id: 'fence_look_group', position: [0, 21.5, -52], members: [6, 6] }],
      player: { position: [0, 21.5, -1], bearing: 0 },
      attemptPolicy: persistent,
    },
  ],
  starts: [
    notSiteDefault(
      fixture({
        id: site,
        site,
        startTimeGameTimeOfDay: day.noonGameTimeOfDay,
        // What the fence recipes ask: the practice that knows them, their tool, and a repair's parts by the worn panel.
        skills: { mechanics: 1 },
        kit: [
          ...fixtureBase.kit,
          ...(['screwdriver', 'scrap_metal', 'copper_wire'] as const).map((item) => ({
            id: `repair_${item}`,
            item,
            destination: { kind: 'pile' as const, pos: block(8, 1, 3) },
          })),
        ],
        switches: [{ furniture: 'fence_energiser', at: block(1, 1, 1), enabled: true }],
      }),
    ),
  ],
};
