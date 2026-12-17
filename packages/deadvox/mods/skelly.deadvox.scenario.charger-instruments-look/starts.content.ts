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

// A running plant module with its gauge, its breaker and three load banks; two banks use all it produces.
const plant = {
  '.': 'air',
  '=': 'concrete',
  T: { furniture: 'turbo_generator', fixed: true },
  B: { furniture: 'main_breaker', fixed: true },
  K: { furniture: 'charger_look_load_bank', fixed: true },
};

const BLANK = '................';
const BANKS = '...B...K.K.K....';

/** The plant pad's layers, with `front` the row the charger stands in and `second` the row behind it. */
const plantLayers = (front: string, { frontAbove = BLANK, frontTop = BLANK } = {}) => [
  FLOOR,
  [front, '.TTTT...........', '.TTTT...........', BLANK, BANKS, BLANK],
  [frontAbove, '.TTTT...........', '.TTTT...........', BLANK, BANKS, BLANK],
  [frontTop, '.TTTT...........', '.TTTT...........', BLANK, BLANK, BLANK],
  [BLANK, BLANK, BLANK, BLANK, BLANK, BLANK],
];

export default {
  templates: [
    {
      // A running plant with five chargers in a row: charging, loaded but idle, empty, charging but switched off, and
      // holding a full cell.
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
        F: { furniture: 'battery_charger', items: cell(1) },
      },
      layers: [
        FLOOR,
        [
          '..A.I.E.S.F.....',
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
      // A plant asked for more than it produces and no storage to carry it: the charger is shed, its job still set.
      id: 'charger_look_overload',
      size: [16, 5, 6],
      lootContext: { usage: ['Residential'], tier: 'Tier1' },
      palette: { ...plant, H: { furniture: 'battery_charger', items: cell(0.4, true) } },
      layers: plantLayers('..H.............'),
    },
    {
      // The same asking, but a storage battery holding energy carries the whole of it, so the charger still runs.
      id: 'charger_look_storage',
      size: [16, 5, 6],
      lootContext: { usage: ['Residential'], tier: 'Tier1' },
      palette: {
        ...plant,
        Q: { furniture: 'storage_battery', fixed: true, stored: 0.6 },
        L: { furniture: 'electric_lamp', fixed: true },
        C: { furniture: 'battery_charger', items: cell(0.3, true) },
      },
      layers: plantLayers('..C...Q....L....', { frontAbove: '......Q....L....', frontTop: '...........L....' }),
    },
    {
      // A generator nobody started: the lamp is switched on and the charger holds a job, and neither has any power.
      id: 'charger_look_blackout',
      size: [8, 5, 6],
      lootContext: { usage: ['Residential'], tier: 'Tier1' },
      palette: {
        '.': 'air',
        '=': 'concrete',
        G: { furniture: 'fuel_generator', fixed: true },
        B: { furniture: 'main_breaker', fixed: true },
        L: { furniture: 'electric_lamp', fixed: true },
        D: { furniture: 'battery_charger', items: cell(0.4, true) },
      },
      layers: [
        ['========', '========', '========', '========', '========', '========'],
        ['..D...L.', '.GG.....', '.GG.....', '...B....', '........', '........'],
        ['......L.', '.GG.....', '.GG.....', '...B....', '........', '........'],
        ['......L.', '........', '........', '........', '........', '........'],
        ['........', '........', '........', '........', '........', '........'],
      ],
    },
  ],
  layouts: [
    {
      id: 'charger_instruments_look',
      bounds: { x0: -16, z0: -16, x1: 96, z1: 24 },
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
        { template: 'charger_look_blackout', position: [32, 21, 0], rotation: 0 },
        { template: 'charger_look_overload', position: [44, 21, 0], rotation: 0 },
        { template: 'charger_look_storage', position: [64, 21, 0], rotation: 0 },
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
