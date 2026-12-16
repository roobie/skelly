import { sorted, sortedSet } from '../../../tools/content/lib/order.ts';
import built from '../../skelly-assets/built/manifest.json' with { type: 'json' };

const objects: Record<string, string> = { brass_case: 'brass_case_9mm' };
const blockSurfaces = new Map([
  ['masonry', 'concrete'],
  ['reinforced_concrete', 'concrete'],
  ['metal', 'metal'],
  ['timber', 'wood'],
  ['soil', 'dirt'],
]);
const furnitureSurfaces = new Map([
  ['wood', 'wood'],
  ['steel', 'metal'],
]);

function take(family: string, surface: string) {
  const object = objects[family];
  const rows = built.sounds.filter((row) => row.object === object && row.surface === surface);
  if (rows.length !== 1 || rows[0] === undefined) {
    throw new Error(`the release holds no single take of ${object} on ${surface}`);
  }
  return rows[0];
}

export const families = sorted(Object.keys(objects));
const surfaces = sortedSet([...blockSurfaces.values(), ...furnitureSurfaces.values()]);
export const takes = families.flatMap((family) => surfaces.map((surface) => take(family, surface)));
export const on = (surface: string) => Object.fromEntries(families.map((family) => [family, take(family, surface).id]));

// An unmapped material keeps the receiver's any-item drop.
function drops(surface: string | undefined) {
  return surface === undefined ? {} : on(surface);
}
export const forBlock = (material: string) => drops(blockSurfaces.get(material));
export const forFurniture = (material: string) => drops(furnitureSurfaces.get(material));
