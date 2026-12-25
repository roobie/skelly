// The military complex's guard tower. Why it stands there and why it is shaped so: `packages/deadvox/docs/holdout.md`,
// "Large sites".
const repeat = <T>(n: number, row: T) => Array.from({ length: n }, () => row);
const windowBay = (facing: string) => ({ furniture: 'clear_casement_window', facing });
const legs = ['L......L', '........', '........', '...H....', '...H....', '........', '........', 'L......L'];
// The slot beside the hatch: half a metre of open floor, too narrow to fall through, to shoot down to the legs by.
const slot = '===..===';
const sill = ['J======J', ...repeat(6, '=......='), 'J======J'];
const glass = ['JnnnNNNJ', ...repeat(3, 'w......e'), ...repeat(3, 'W......E'), 'JsssSSSJ'];
const light = (row: string) => `${row.slice(0, 5)}FF${row.slice(7)}`;
const litCorner = (layer: string[]) => layer.map((row, z) => (z === 1 || z === 2 ? light(row) : row));

export default {
  templates: [
    {
      id: 'military_guard_tower',
      size: [8, 13, 8],
      access: { entrance: [1, 1, 4], ground: 'grade', storeys: [{ id: 'grade', floor: 1 }], stairs: [] },
      lootContext: { tier: 'Tier1', usage: ['Military'] },
      palette: {
        '.': 'air',
        '=': 'slab_deck',
        J: 'steel_joist',
        L: 'steel_leg',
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
        [...repeat(2, '========'), slot, '==TTT===', '==TTT===', ...repeat(3, '========')],
        litCorner(sill),
        litCorner(glass),
        litCorner(glass),
        litCorner(glass),
        sill,
        repeat(8, '========'),
      ],
    },
  ],
};
