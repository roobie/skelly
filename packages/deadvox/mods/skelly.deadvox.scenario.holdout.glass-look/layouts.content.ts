import house from '../skelly.deadvox.scenario.test-house/layouts-test-house.json' with { type: 'json' };

const base = house.layouts[0]!;
const yard = {
  demo: true,
  attemptPolicy: base.attemptPolicy,
  lootContext: base.lootContext,
  bounds: base.bounds,
  ground: 20.5,
  terrain: [],
  tracks: [],
  woodlands: [],
  actors: [],
};
const fixed = (...items: string[]) => ({
  groundLoot: { kind: 'fixed', items: items.map((item) => ({ item, count: 1 })) },
});
const shards = 'glass_shards';
const palette = { '.': 'air', f: 'plank_floor', g: fixed(shards) };
const template = (id: string, layers: string[][], extra: Record<string, unknown> = {}) => ({
  id,
  lootContext: yard.lootContext,
  size: [layers[0]![0]!.length, layers.length, layers[0]!.length],
  palette: { ...palette, ...extra },
  layers,
});
const rows = (count: number, row: string) => Array.from({ length: count }, () => row);
const partition = 'pWWWWp..........';
const room = [partition, ...rows(9, '................')];
const trial = template(
  'glass_footing',
  [rows(10, 'ffffffffffffffff'), room.with(4, '...g...m...c....').with(7, '.....b....s.....'), room, room, room, room],
  {
    p: 'plank_wall',
    W: { furniture: 'clear_hinged_window', facing: 'n', fixed: true },
    m: fixed('rag', 'jeans', shards, 'bandage'),
    c: fixed('rag', 'jeans', 'bandage'),
    b: fixed('rubber_boots'),
    s: fixed(shards),
  },
);
const lane = (glass: boolean) =>
  template(glass ? 'glass_route' : 'clear_route', [
    rows(12, 'ffffffffffff'),
    ['............', ...rows(10, glass ? '.....gg.....' : '............'), '............'],
    ...Array.from({ length: 4 }, () => rows(12, '............')),
  ]);
// Both starts keep the observer beyond sight and the listeners beyond the releasing group's initial cry.
const crowd = (glass: boolean) => ({
  ...yard,
  id: glass ? 'glassCrowd' : 'glassControl',
  buildings: [{ template: lane(glass).id, position: [-3, 20.5, -3], rotation: 0 }],
  player: { position: [0, 21, 32], bearing: 0 },
  hordes: [
    { id: 'crossing', position: [-8, 21, 0], members: [3, 3], releaseTarget: [8, 21, 0] },
    { id: 'listeners', position: [4, 21, -10], members: [2, 2] },
  ],
  actors: [
    { type: 'shambler', position: [1, 21, -9] },
    { type: 'shambler', position: [-1, 21, -10] },
  ],
});
export default {
  templates: [trial, lane(true), lane(false)],
  layouts: [
    {
      ...yard,
      id: 'glassFooting',
      buildings: [{ template: trial.id, position: [-4, 20.5, -4], rotation: 0 }],
      player: { position: [0, 21, 0.5], bearing: 0 },
    },
    crowd(true),
    crowd(false),
  ],
};
