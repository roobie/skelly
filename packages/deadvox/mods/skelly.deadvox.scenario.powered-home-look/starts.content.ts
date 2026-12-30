import type { Vec3 } from '../../../../tools/content/lib/map-types.ts';
import persistent from '../../../../tools/content/lib/persistent-attempt-policy.json' with { type: 'json' };
import { day, fixture, fixtureBase, notSiteDefault } from '../../../../tools/content/lib/start-kit.ts';
import body from '../../../mods/skelly.body/body.json' with { type: 'json' };
import enemies from '../skelly.deadvox.actors/enemies.json' with { type: 'json' };

const site = 'powered_home_look';
const lootContext = { usage: ['Residential'], tier: 'Tier1' };
const shambler = enemies.actors.find(({ id }) => id === 'shambler')!;
const playerBody = body.body.find(({ id }) => id === 'player')!;

// A closed yard in blocks, -Z north: fenced along the north, where the group is, and walled on the other sides.
const size: Vec3 = [30, 7, 29];
const palette: Record<string, unknown> = {
  '=': 'concrete',
  '.': 'air',
  P: { furniture: 'fence_panel' },
  // Turned north to south, joining the energiser to the fence, so it stands among the other switches.
  Q: { furniture: 'fence_panel', facing: 'e' },
  E: { furniture: 'fence_energiser', facing: 's' },
  L: { furniture: 'floodlight', fixed: true, facing: 's' },
  N: { furniture: 'siren', fixed: true, facing: 's' },
  S: { furniture: 'site_saw_bench', facing: 's' },
  F: { furniture: 'site_furnace', facing: 's' },
  R: { furniture: 'fridge', fixed: true, facing: 's' },
  T: { furniture: 'laser_turret' },
  // Its panel, with the load gauge and the switch, faces north to the player.
  M: { furniture: 'turbo_generator', fixed: true },
};

const layers = Array.from({ length: size[1] }, (_, y) =>
  Array.from({ length: size[2] }, () => Array.from({ length: size[0] }, (): string => (y === 0 ? '=' : '.'))),
);
/** Fills a box standing on the floor with `char`. */
const stand = (char: string, [x, z]: [number, number], [width, height, depth]: Vec3) => {
  for (let y = 1; y <= height; y++) {
    for (let dz = 0; dz < depth; dz++) {
      for (let dx = 0; dx < width; dx++) {
        layers[y]![z + dz]![x + dx] = char;
      }
    }
  }
};
stand('=', [0, 1], [1, 4, 28]);
stand('=', [29, 1], [1, 4, 28]);
stand('=', [1, 28], [28, 4, 1]);
for (let x = 1; x < 29; x += 4) {
  stand('P', [x, 1], [4, 4, 1]);
}
// The row, west to east: two floodlights, the fence, the saw bench, the furnace, the fridge, the siren, the turret.
stand('L', [2, 8], [2, 4, 2]);
stand('L', [5, 8], [2, 4, 2]);
// Beside the turret, so the group it calls meets the fence inside the turret's arc.
stand('N', [24, 9], [1, 3, 1]);
stand('Q', [10, 2], [1, 4, 4]);
stand('E', [10, 6], [1, 3, 1]);
stand('S', [12, 8], [4, 2, 2]);
stand('F', [18, 7], [3, 5, 3]);
stand('R', [22, 8], [2, 4, 2]);
// Nothing stands between the turret and the fence.
stand('T', [26, 8], [2, 4, 2]);
// Far enough behind the player for its plate to be read by turning round.
stand('M', [13, 26], [4, 3, 2]);

const origin: Vec3 = [-7, 21, -6];
/** A block of the yard's floor as a world block. */
const floorBlock = (x: number, z: number): Vec3 => [origin[0] * 2 + x, origin[1] * 2 + 1, origin[2] * 2 + z];
const block = (x: number, z: number) => ({ kind: 'pile' as const, pos: floorBlock(x, z) });
/** What the two machines' jobs take, on the floor before them. */
const materials = [
  ['sticks', 'stick', 6, 13],
  ['more_sticks', 'stick', 6, 14],
  ['scrap', 'scrap_steel', 5, 19],
  ['more_scrap', 'scrap_steel', 5, 20],
] as const;

export default {
  // The group takes no notice of the player's ordinary movement, so a walk round the yard can't call it early. Other
  // noises and a carried light still draw it.
  actors: [
    {
      ...shambler,
      agent: {
        ...shambler.agent,
        sight: 0.01,
        nightSight: 0.01,
        hearingRange: { walk: 0.01, jog: 0.01, sprint: 0.01 },
      },
    },
  ],
  // A jump's grunt is a noise everyone hears, which would call the group.
  body: [{ ...playerBody, sounds: { ...playerBody.sounds, strain: 'breath_exhale' } }],
  templates: [
    {
      id: 'powered_home_look_yard',
      size,
      lootContext,
      palette,
      layers: layers.map((layer) => layer.map((row) => row.join(''))),
    },
  ],
  layouts: [
    {
      id: site,
      bounds: { x0: -32, z0: -72, x1: 32, z1: 32 },
      ground: 21,
      terrain: [],
      woodlands: [],
      tracks: [],
      actors: [],
      lootContext,
      buildings: [{ template: 'powered_home_look_yard', grid: site, position: origin, rotation: 0 }],
      // Out of sight and beyond the reach of the machines' and module's hum; the siren carries to them.
      hordes: [{ id: 'powered_home_look_group', position: [3, 21.5, -55], members: [4, 4] }],
      // Far enough back to take in the whole row.
      player: { position: [0.25, 21.5, 4.75], bearing: 0 },
      attemptPolicy: persistent,
    },
  ],
  starts: [
    notSiteDefault(
      fixture({
        id: site,
        site,
        startTimeGameTimeOfDay: day.noonGameTimeOfDay,
        kit: [
          ...fixtureBase.kit,
          ...materials.map(([id, item, count, x]) => ({ id, item, count, destination: block(x, 11) })),
        ],
        // Content switches a floodlight on and the plant module starts on; the floodlights start off here, so that
        // each tap on the row changes what is seen.
        switches: [2, 5].map((x) => ({ furniture: 'floodlight', at: floorBlock(x, 8), enabled: false })),
      }),
    ),
  ],
};
