import persistent from '../../../../tools/content/lib/persistent-attempt-policy.json' with { type: 'json' };
import { common, day, notSiteDefault } from '../../../../tools/content/lib/start-kit.ts';
import power from '../../../mods/skelly.electric-power/electric-power-furniture.json' with { type: 'json' };

const site = 'refuel_look';
const lootContext = { usage: ['Residential'], tier: 'Tier1' };
const generator = power.furniture.find(({ id }) => id === 'fuel_generator')!;
// Under a minute's fuel, so it runs dry while the player watches.
const nearlyDry = {
  ...generator,
  id: 'refuel_look_nearly_dry_generator',
  power: { ...generator.power, fuelLitres: 0.1 },
};

/** A vehicle parked broadside, its tank holding the little `litres` of its own fuel. */
const parked = (blueprint: string, x: number, liquid: string, litres: number) => ({
  blueprint,
  placementKey: `${site}.${blueprint}`,
  position: [x, 21.5, 2.5],
  liquids: { fuel_tank: { liquid, volumeMicrolitres: litres * 1_000_000 } },
});

/** A generator and the lamp it feeds, each station on a grid of its own. */
const station = (id: string, furniture: string) => ({
  id,
  size: [4, 4, 2],
  lootContext,
  palette: {
    '=': 'concrete',
    '.': 'air',
    G: { furniture, fixed: true },
    L: { furniture: 'electric_lamp', fixed: true },
  },
  layers: [
    ['====', '===='],
    ['GG.L', 'GG..'],
    ['GG.L', 'GG..'],
    ['...L', '....'],
  ],
});

export default {
  furniture: [nearlyDry],
  templates: [
    station('refuel_look_station', 'fuel_generator'),
    station('refuel_look_nearly_dry_station', nearlyDry.id),
  ],
  layouts: [
    {
      id: site,
      demo: true,
      bounds: { x0: -32, z0: -32, x1: 32, z1: 32 },
      ground: 21,
      terrain: [],
      woodlands: [],
      tracks: [],
      actors: [],
      // Behind the player, so neither hides a generator; each turned so its cap is on the player's side.
      vehicles: [
        { ...parked('classic_4x4', -4.5, 'gasoline', 4), facing: 's' },
        { ...parked('hoist', 4.5, 'diesel', 5), facing: 'n' },
      ],
      lootContext,
      buildings: [
        { template: 'refuel_look_station', grid: 'refuel_look_off', position: [-5, 21, -5], rotation: 0 },
        { template: 'refuel_look_station', grid: 'refuel_look_running', position: [-1, 21, -5], rotation: 0 },
        { template: 'refuel_look_nearly_dry_station', grid: 'refuel_look_dry', position: [3, 21, -5], rotation: 0 },
      ],
      player: { position: [0, 21.5, -2], bearing: 0 },
      attemptPolicy: persistent,
    },
  ],
  starts: [
    // Not a `fixture`, so the pour is judged with debug off.
    notSiteDefault({
      ...common,
      id: site,
      site,
      startTimeGameTimeOfDay: day.noonGameTimeOfDay,
      switches: [
        { furniture: 'fuel_generator', at: [-2, 43, -10], enabled: true },
        { furniture: nearlyDry.id, at: [6, 43, -10], enabled: true },
      ],
      kit: [
        ...common.kit,
        { id: 'gasoline_can', item: 'jerry_can', destination: { kind: 'hand', role: 'dominant' } },
        { id: 'diesel_can', item: 'diesel_can', destination: { kind: 'hand', role: 'off' } },
        { id: 'empty_can', item: 'jerry_can', fill: 0, destination: { kind: 'pile', pos: [0, 43, -6] } },
      ],
    }),
  ],
};
