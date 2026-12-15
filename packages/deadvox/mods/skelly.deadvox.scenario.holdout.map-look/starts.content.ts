import { look, notSiteDefault } from '../../../../tools/content/lib/start-kit.ts';
import type { WORLD_REGION_METRES } from '../../../engine/src/core/worldRegion.ts';
import holdout from '../skelly.deadvox.scenario.holdout/holdout.json' with { type: 'json' };

// A sheet spans one world region. Content cannot run engine code, so check the size against its literal type.
const regionMetres: typeof WORLD_REGION_METRES = 512;
const sheets = (lo: number, hi: number) => {
  const first = Math.floor(lo / regionMetres);
  const last = Math.floor((hi - 1) / regionMetres);
  return Array.from({ length: last - first + 1 }, (_, index) => first + index);
};
// Row ids take no minus sign, so a sheet's indices are spelled with m and p.
const signed = (n: number) => (n < 0 ? `m${-n}` : `p${n}`);
const { bounds } = holdout.scenarios[0]!;
const start = look(holdout.starts[0]!);
const pocket = { kind: 'pocket', parent: 'debug_start_kit', pocket: 0 } as const;

// Keep the start's own sheet and add the rest so the whole map can be read at once.
const maps = sheets(bounds.x0, bounds.x1).flatMap((x) =>
  sheets(bounds.z0, bounds.z1)
    .filter((z) => !start.kit.some(({ paperMap }) => paperMap?.x === x && paperMap.z === z))
    .map((z) => ({
      id: `map_x${signed(x)}_z${signed(z)}`,
      item: 'regional_map',
      destination: pocket,
      paperMap: { x, z },
    })),
);

export default { starts: [notSiteDefault({ ...start, id: 'holdoutmaplook', kit: [...start.kit, ...maps] })] };
