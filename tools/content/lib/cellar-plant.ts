// The building supplies style and loot context; all briefed cellars share fittings and stores.
// See `packages/deadvox/docs/building-pathway.md`, "Shared pieces".
import type { MapPiece, Slot, Vec3 } from './map-types.ts';

const open = ',,,,,';
const shelved = (back: string) => [`${open}s`, `${open}s`, `${open}t`, `${open}t`, back, back];
const upper = [`${open}.`, `${open}.`, `${open}.`, `${open}.`, '...BBB', '...BBB'];
const layers = [
  [`${open}s`, `${open}s`, `${open}t`, ',,,g,t', 'cccBBB', 'cccBBB'],
  shelved('cccBBB'),
  shelved('...BBB'),
  shelved('...BBB'),
  upper,
  upper,
  [`${open}.`, `${open}.`, ',,L,,.', `${open}.`, '......', '......'],
];

// Keep a clear route to every fitting, distinct from owned air above the fittings.
const claims = layers.map((layer) =>
  layer.map((row) => row.replace(/[^,.]/g, 'S').replaceAll(',', 'R').replaceAll('.', 'A')),
);
const stores = { furniture: 'shelf', facing: 'w', fixed: true, loot: 'cellar_storage' } as const;

interface CellarBase {
  style: string;
  lootContext: { usage: readonly string[]; tier: string };
}

export function cellarPlant<T extends CellarBase>(id: string, base: T) {
  const piece = {
    ...base,
    id,
    size: [6, 7, 6],
    palette: {
      ',': { role: 'opening', material: 'opening' },
      '.': { role: 'opening', material: 'opening' },
      B: { furniture: 'solid_fuel_boiler', fixed: true },
      c: { furniture: 'coal_bin', fixed: true },
      s: stores,
      t: stores,
      g: { furniture: 'floor_drain', fixed: true },
      L: { furniture: 'bare_bulb', fixed: true },
    },
    layers,
    ownership: { layers: claims },
    anchors: {},
    ports: [],
  } satisfies Omit<MapPiece, 'lootContext'>;
  return {
    mapPieces: [piece],
    slot: (slotId: string, at: Vec3): Slot => ({
      id: slotId,
      at,
      size: piece.size,
      turn: 0,
      choices: [{ ref: { kind: 'piece', id }, weight: 1 }],
    }),
  };
}
