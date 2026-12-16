import persistent from '../../../../tools/content/lib/persistent-attempt-policy.json' with { type: 'json' };
import { day, fixture, notSiteDefault } from '../../../../tools/content/lib/start-kit.ts';

const cell = (charge: number, charging?: true) => [
  { item: 'rechargeable_aa_battery', charge, placement: 'container', ...(charging && { charging }) },
];

const FLOOR = [
  '================',
  '================',
  '================',
  '================',
  '================',
  '================',
];

export default {
  templates: [
    {
      // A running plant with four chargers in a row: charging, loaded but idle, empty, and charging but switched off.
      id: 'charger_look_pad',
      size: [16, 5, 6],
      lootContext: { usage: ['Residential'], tier: 'Tier1' },
      palette: {
        '.': 'air',
        '=': 'concrete',
        T: { furniture: 'turbo_generator', fixed: true },
        B: { furniture: 'main_breaker', fixed: true },
        A: { furniture: 'battery_charger', items: cell(0.4, true) },
        I: { furniture: 'battery_charger', items: cell(0.5) },
        E: { furniture: 'battery_charger' },
        S: { furniture: 'battery_charger', items: cell(0.7, true) },
      },
      layers: [
        FLOOR,
        [
          '..A.I.E.S.......',
          '.TTTT...........',
          '.TTTT...........',
          '................',
          '...B............',
          '................',
        ],
        [
          '................',
          '.TTTT...........',
          '.TTTT...........',
          '................',
          '...B............',
          '................',
        ],
        [
          '................',
          '.TTTT...........',
          '.TTTT...........',
          '................',
          '................',
          '................',
        ],
        [
          '................',
          '................',
          '................',
          '................',
          '................',
          '................',
        ],
      ],
    },
    {
      // No wire reaches this yard: its charger holds a job and stays dark, its flex lying slack with the plug beside.
      id: 'charger_look_yard',
      size: [8, 5, 6],
      lootContext: { usage: ['Residential'], tier: 'Tier1' },
      palette: {
        '.': 'air',
        '=': 'concrete',
        Y: { furniture: 'battery_charger', items: cell(0.4, true) },
      },
      layers: [
        ['========', '========', '========', '========', '========', '========'],
        ['..Y.....', '........', '........', '........', '........', '........'],
        ['........', '........', '........', '........', '........', '........'],
        ['........', '........', '........', '........', '........', '........'],
        ['........', '........', '........', '........', '........', '........'],
      ],
    },
    {
      // Its own grid with no generator: a storage battery holds energy and carries the charger beside it.
      id: 'charger_look_storage',
      size: [8, 5, 6],
      lootContext: { usage: ['Residential'], tier: 'Tier1' },
      palette: {
        '.': 'air',
        '=': 'concrete',
        Q: { furniture: 'storage_battery', fixed: true, stored: 0.6 },
        C: { furniture: 'battery_charger', items: cell(0.3, true) },
      },
      layers: [
        ['========', '========', '========', '========', '========', '========'],
        ['.C.Q....', '........', '........', '........', '........', '........'],
        ['...Q....', '........', '........', '........', '........', '........'],
        ['........', '........', '........', '........', '........', '........'],
        ['........', '........', '........', '........', '........', '........'],
      ],
    },
  ],
  layouts: [
    {
      id: 'charger_instruments_look',
      bounds: { x0: -16, z0: -16, x1: 48, z1: 24 },
      ground: 21,
      terrain: [],
      woodlands: [],
      tracks: [],
      actors: [],
      hordes: [],
      lootContext: { usage: ['Residential'], tier: 'Tier1' },
      buildings: [
        { template: 'charger_look_pad', position: [0, 21, 0], rotation: 0 },
        { template: 'charger_look_yard', position: [20, 21, 0], rotation: 0, wired: false },
        { template: 'charger_look_storage', position: [32, 21, 0], rotation: 0 },
      ],
      player: { position: [2.5, 21.5, -1], bearing: 180 },
      attemptPolicy: persistent,
    },
  ],
  starts: [
    notSiteDefault(
      fixture({
        id: 'charger_instruments_look',
        site: 'charger_instruments_look',
        startTimeGameTimeOfDay: day.noonGameTimeOfDay,
        // The fourth charger holds a job and is switched off, so its lamp is dark while its flex is wired in.
        switches: [{ furniture: 'battery_charger', at: [8, 43, 0], enabled: false }],
      }),
    ),
  ],
};
