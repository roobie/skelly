import persistent from '../../../../tools/content/lib/persistent-attempt-policy.json' with { type: 'json' };
import { day, fixture, notSiteDefault } from '../../../../tools/content/lib/start-kit.ts';

// The look's long-life charger and cell (`long-life-charger.jsonnet`): a charging job outlasts a slow walkthrough.
const CHARGER = 'charger_look_charger';
// The idle and switched-off chargers are the ones watched finishing, so their cells are a minute of charging short.
const NEARLY_FULL = 0.999;
const cell = (charge: number, charging?: true) => [
  { item: 'charger_look_cell', charge, placement: 'container', ...(charging && { charging }) },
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
const TWO_BANKS = '...B...K.K......';

/**
 * The plant pad's layers, with `front` the row the charger stands in and `banks` the row of breaker and load banks.
 */
const plantLayers = (front: string, { frontAbove = BLANK, frontTop = BLANK, banks = BANKS } = {}) => [
  FLOOR,
  [front, '.TTTT...........', '.TTTT...........', BLANK, banks, BLANK],
  [frontAbove, '.TTTT...........', '.TTTT...........', BLANK, banks, BLANK],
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
        A: { furniture: CHARGER, items: cell(0.4, true) },
        I: { furniture: CHARGER, items: cell(NEARLY_FULL) },
        E: { furniture: CHARGER },
        S: { furniture: CHARGER, items: cell(NEARLY_FULL, true) },
        F: { furniture: CHARGER, items: cell(1) },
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
        Y: { furniture: CHARGER, items: cell(0.4, true) },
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
      palette: { ...plant, H: { furniture: CHARGER, items: cell(0.4, true) } },
      layers: plantLayers('..H.............'),
    },
    {
      // Two banks use all the plant produces, so the charger and the lamp ask for more than it has and only the storage
      // battery carries them. Their draw is small, so the store holds for a whole walkthrough.
      id: 'charger_look_storage',
      size: [16, 5, 6],
      lootContext: { usage: ['Residential'], tier: 'Tier1' },
      palette: {
        ...plant,
        Q: { furniture: 'storage_battery', fixed: true, stored: 0.6 },
        L: { furniture: 'electric_lamp', fixed: true },
        C: { furniture: CHARGER, items: cell(0.3, true) },
      },
      layers: plantLayers('..C...Q....L....', {
        frontAbove: '......Q....L....',
        frontTop: '...........L....',
        banks: TWO_BANKS,
      }),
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
        D: { furniture: CHARGER, items: cell(0.4, true) },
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
        switches: [{ furniture: CHARGER, at: [8, 43, 0], enabled: false }],
      }),
    ),
  ],
};
