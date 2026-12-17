// The contractor's laydown: what the yard keeps back for the men on the building, set out as the trades left it.
// Tool shelves and supply crates stand along the north end, then rows of board bundles two high, sheet stacks and
// cement on pallets, each row with an aisle a person can walk. A cell is half a metre and a piece fills its whole
// footprint with its palette letter. A bundle holds no more than its stockpile takes, so the thousands of planks
// are many bundles, not one container; see `packages/mods/skelly.basic-recipes/basic-recipes-furniture.jsonnet`,
// `board_stack`, and `packages/mods/skelly.structures/structures-furniture.jsonnet`, `sheet_metal_stack`.
import { SUPPLIES_TABLE, TOOLS_TABLE } from './ids.ts';

const planksPerBundle = 32;
const sheetsPerStack = { large: 16, small: 8 };

const width = 40;
const depth = 58;
const height = 5;
const layers: string[][][] = Array.from({ length: height }, (_, y) =>
  Array.from({ length: depth }, () => Array.from({ length: width }, () => (y === 0 ? '_' : '.'))),
);

// A run of pieces along x at depth `z`, each `size` cells wide, deep and tall, from layer `layer` up.
interface Run {
  z: number;
  pitch: number;
  size: [number, number, number];
  char: string;
  layer?: number;
}
const row = ({ z, pitch, size: [w, d, tall], char, layer = 1 }: Run) => {
  for (let x = 1; x + w <= width; x += pitch) {
    for (let y = layer; y < layer + tall; y += 1) {
      for (let dz = 0; dz < d; dz += 1) {
        layers[y]!.at(z + dz)!.fill(char, x, x + w);
      }
    }
  }
};

row({ z: 0, pitch: 4, size: [2, 1, 4], char: 'S' });
row({ z: 4, pitch: 4, size: [2, 2, 2], char: 'k' });
for (const z of [9, 15, 21, 27, 33]) {
  row({ z, pitch: 4, size: [2, 4, 1], char: 'b' });
  row({ z, pitch: 4, size: [2, 4, 1], char: 'b', layer: 2 });
}
for (const z of [39, 44]) {
  row({ z, pitch: 4, size: [3, 3, 1], char: 'm' });
}
for (const z of [50, 54]) {
  row({ z, pitch: 5, size: [3, 2, 2], char: 'c' });
}

const bundle = { furniture: 'board_stack', facing: 'n', items: [{ item: 'wooden_plank', count: planksPerBundle }] };

export default {
  templates: [
    {
      id: 'construction_laydown',
      lootContext: { usage: ['Industrial'], tier: 'Tier2' },
      size: [width, height, depth],
      palette: {
        '.': 'air',
        _: 'dirt',
        S: { furniture: 'shelf', facing: 's', loot: TOOLS_TABLE },
        k: { furniture: 'crate', loot: SUPPLIES_TABLE },
        b: bundle,
        m: {
          furniture: 'sheet_metal_stack',
          items: [
            { item: 'sheet_metal', count: sheetsPerStack.large },
            { item: 'sheet_metal_small', count: sheetsPerStack.small },
          ],
        },
        c: { furniture: 'site_cement_pallet', facing: 'n' },
      },
      layers: layers.map((layer) => layer.map((cells) => cells.join(''))),
    },
  ],
};
