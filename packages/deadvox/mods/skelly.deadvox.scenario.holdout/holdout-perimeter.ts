// Placement only: holdout-perimeter.libsonnet owns the panels, posts and road ports.
type Point = [number, number];
type Side = 'n' | 's' | 'w' | 'e';
type Part = 'gate' | 'perimeter';
interface Opening {
  id: string;
  side: Exclude<Side, 'w'>;
  slot: number;
  part: Part;
  template: string;
  depth: number;
}
const panelDepth = 0.5;
// biome-ignore lint/complexity/useMaxParams: an opening reads as the Jsonnet owner's `gateAt`, id, side, slot, part and gate.
export const gateAt = (
  id: string,
  side: Opening['side'],
  slot: number,
  part: Part = 'gate',
  template = 'perimeter_gate',
): Opening => ({ id, side, slot, part, template, depth: 2 });
export const doorwayAt = (id: string, side: Opening['side'], slot: number): Opening => ({
  id,
  side,
  slot,
  part: 'perimeter',
  template: 'concrete_wall_doorway',
  depth: panelDepth,
});

const names = { n: 'north', s: 'south', w: 'west', e: 'east' };
const chainLink = { panel: 'chain_link_fence_panel', corner: 'chain_link_fence_corner' };
const woodFence = { panel: 'wood_fence_panel', corner: 'wood_fence_corner' };
export const chainLinkRing = (prefix: string, at: Point, size: Point, openings: Opening[]) =>
  ring(prefix, chainLink, at, size, openings);
export const woodFenceRing = (prefix: string, at: Point, size: Point, openings: Opening[]) =>
  ring(prefix, woodFence, at, size, openings);

// biome-ignore lint/complexity/useMaxParams: the two public rings differ only in their barrier, ahead of the shared placement.
function ring(prefix: string, barrier: typeof chainLink, [x, z]: Point, [width, depth]: Point, openings: Opening[]) {
  const east = x + width;
  const south = z + depth;
  if (![width, depth].every((length) => length >= 16 && length % 8 === 0)) {
    throw new Error('Invalid ring span');
  }
  const slots = (side: Side) => (side === 'n' || side === 's' ? width : depth) / 8 - 1;
  const at = (side: Side, slot: number, thickness: number): Point => {
    const offset = slot * 8 - 4;
    switch (side) {
      case 'n':
        return [x + offset, z];
      case 's':
        return [x + offset, south - thickness];
      case 'w':
        return [x, z + offset];
      default:
        return [east - thickness, z + offset];
    }
  };
  const corner = (name: string, point: Point, rotation: number) => ({
    id: `${prefix}corner_${name}`,
    template: barrier.corner,
    at: point,
    rotation,
    part: 'perimeter',
  });
  // Starts use the first gate, so retain authored opening order rather than side order.
  const opened = new Set<string>();
  const children = openings.map(({ id, side, slot, part, template, depth: thickness }) => {
    const key = `${side}_${slot}`;
    if (!Number.isInteger(slot) || slot < 1 || slot > slots(side) || opened.has(key)) {
      throw new Error(`Invalid opening ${id}`);
    }
    opened.add(key);
    return { id, template, part, at: at(side, slot, thickness), rotation: { n: 0, s: 180, e: 90 }[side] };
  });
  const perimeter = [
    corner('nw', [x, z], 0),
    corner('ne', [east - 4, z], 90),
    corner('se', [east - 4, south - 4], 180),
    corner('sw', [x, south - 4], 270),
  ];
  for (const side of ['n', 's', 'w', 'e'] as const) {
    for (let slot = 1; slot <= slots(side); slot++) {
      if (!opened.has(`${side}_${slot}`)) {
        perimeter.push({
          id: `${prefix}${names[side]}_${slot}`,
          template: barrier.panel,
          part: 'perimeter',
          at: at(side, slot, panelDepth),
          rotation: side === 'n' || side === 's' ? 0 : 90,
        });
      }
    }
  }
  return [...children, ...perimeter];
}
