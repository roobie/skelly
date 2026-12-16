import { day, fixture, notSiteDefault } from '../../../../tools/content/lib/start-kit.ts';
import holdout from '../skelly.deadvox.scenario.holdout/holdout.json' with { type: 'json' };

const repeat = <T>(n: number, row: T) => Array.from({ length: n }, () => row);
const windowBay = (facing: string) => ({ furniture: 'clear_casement_window', facing });
const legs = ['J......J', '........', '........', '...H....', '...H....', '........', '........', 'J......J'];
const sill = ['J======J', ...repeat(6, '=......='), 'J======J'];
const glass = ['JnnnNNNJ', ...repeat(3, 'w......e'), ...repeat(3, 'W......E'), 'JsssSSSJ'];
const light = (row: string) => `${row.slice(0, 5)}FF${row.slice(7)}`;
const litCorner = (layer: string[]) => layer.map((row, z) => (z === 1 || z === 2 ? light(row) : row));
const tower = {
  id: 'trial_guard_tower',
  size: [8, 13, 8],
  access: { entrance: [1, 1, 4], ground: 'grade', storeys: [{ id: 'grade', floor: 1 }], stairs: [] },
  lootContext: { tier: 'Tier1', usage: ['Military'] },
  palette: {
    '.': 'air',
    '=': 'slab_deck',
    J: 'steel_joist',
    H: { furniture: 'ladder', facing: 'w' },
    T: { furniture: 'roof_hatch', facing: 'w' },
    F: { furniture: 'floodlight', facing: 'n', fixed: true },
    n: windowBay('n'),
    N: windowBay('n'),
    s: windowBay('s'),
    S: windowBay('s'),
    e: windowBay('e'),
    E: windowBay('e'),
    w: windowBay('w'),
    W: windowBay('w'),
  },
  layers: [
    repeat(8, '========'),
    ...repeat(5, legs),
    [...repeat(3, '========'), '==TTT===', '==TTT===', ...repeat(3, '========')],
    litCorner(sill),
    litCorner(sill),
    litCorner(glass),
    litCorner(glass),
    glass,
    repeat(8, '========'),
  ],
};

const site = 'holdout_towers';
const { waves: _waves, ...base } = holdout.scenarios.find(({ id }) => id === 'holdout')!;
export default {
  templates: [tower],
  scenarios: [
    {
      ...base,
      id: site,
      start: { ask: 'military_complex' },
      eventRules: [],
      asks: base.asks.map((ask) =>
        ask.id === 'military_complex' && ask.children
          ? {
              ...ask,
              children: [
                ...ask.children.filter(({ id }) => id !== 'watch_post'),
                { id: 'southeast_tower', template: tower.id, at: [85, 85], rotation: 180 },
                { id: 'north_tower', template: tower.id, at: [61, 5], rotation: 0 },
              ],
            }
          : ask,
      ),
    },
  ],
  starts: [notSiteDefault(fixture({ id: 'holdout_towers_look', site, startTimeGameTimeOfDay: day.noonGameTimeOfDay }))],
};
