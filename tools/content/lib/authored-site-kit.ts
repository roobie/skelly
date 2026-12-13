import type { Vec3 } from './map-types.ts';

export const style = 'gauntlet_authored_masonry';

interface Template {
  id: string;
  size: readonly number[];
  lootContext: object;
  palette: Record<string, string | object>;
  layers: readonly (readonly string[])[];
}

const pieceId = (id: string) => `gauntlet_${id}_body`;

// A template imported as compiled JSON has an array, not a tuple, for its size.
function sizeOf(template: Pick<Template, 'id' | 'size'>): Vec3 {
  const [x, y, z] = template.size;
  if (x === undefined || y === undefined || z === undefined) {
    throw new Error(`Missing size for ${template.id}`);
  }
  return [x, y, z];
}

function claim(mark: string, entry: string | object | undefined) {
  if (entry === undefined) {
    throw new Error(`Unknown palette mark ${mark}`);
  }
  if (typeof entry === 'object') {
    if ('groundLoot' in entry) {
      return 'A';
    }
    if ('spawn' in entry) {
      return 'R';
    }
    if ('ground' in entry && entry.ground) {
      return '.';
    }
  }
  return mark === '.' ? 'R' : 'S';
}

export function piece<T extends Template>(template: T, bays: readonly Vec3[] = []) {
  const layers = template.layers.map((layer) => layer.map((row) => row.replaceAll('c', '.')));
  const ownership = layers.map((layer, y) =>
    layer.map((row, z) =>
      [...row]
        .map((mark, x) => {
          const inBay = bays.some(
            ([bx, by, bz]) => x >= bx && x < bx + 2 && y >= by && y < by + 2 && z >= bz && z < bz + 2,
          );
          if (!inBay) {
            return claim(mark, template.palette[mark]);
          }
          if (mark !== '.') {
            throw new Error('a furnishing bay overlaps authored structure or furniture');
          }
          return '.';
        })
        .join(''),
    ),
  );
  const palette = Object.fromEntries(
    Object.entries(template.palette)
      .filter(([key]) => key !== 'c')
      .map(([key, value]) => [
        key,
        typeof value === 'string' ? { role: value === 'air' ? 'opening' : 'shell', material: value } : value,
      ]),
  );
  return {
    id: pieceId(template.id),
    size: sizeOf(template),
    style,
    lootContext: template.lootContext,
    palette,
    layers,
    ownership: { layers: ownership },
    anchors: {},
    ports: [],
  };
}

export function slot(id: string, template: Pick<Template, 'id' | 'size'>, at: Vec3, turn = 0) {
  const [x, y, z] = sizeOf(template);
  const size: Vec3 = turn % 2 === 0 ? [x, y, z] : [z, y, x];
  return { id, at, size, turn, choices: [{ ref: { kind: 'piece' as const, id: pieceId(template.id) }, weight: 1 }] };
}
