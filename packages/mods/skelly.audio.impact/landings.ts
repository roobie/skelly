// What a small object sounds like when it lands on a receiving surface, from the released impact takes. A receiver
// adds the entries for the released surface it sounds like to its drop table; the surface picks the take and the
// landing item's sound family picks the object.
import built from '../../skelly-assets/built/manifest.json' with { type: 'json' };

export interface Take {
  id: string;
  object: string;
  surface: string;
  variants: { path: string }[];
}

// Sound family -> the released object whose takes it plays.
const objects: Record<string, string> = { brass_case: 'brass_case_9mm' };
// Block material -> the released surface it sounds like; a material left out keeps the any-item drop.
const blockSurfaces: Record<string, string> = {
  masonry: 'concrete',
  reinforced_concrete: 'concrete',
  metal: 'metal',
  timber: 'wood',
  soil: 'dirt',
};
// Furniture material -> the released surface it sounds like.
const furnitureSurfaces: Record<string, string> = { wood: 'wood', steel: 'metal' };

const sounds: Take[] = built.sounds;

function take(object: string, surface: string): Take {
  const rows = sounds.filter((row) => row.object === object && row.surface === surface);
  if (rows.length !== 1) throw new Error(`the release holds no single take of ${object} on ${surface}`);
  return rows[0];
}

export const families: string[] = Object.keys(objects).sort();
// Drop entries for a receiver that sounds like the released `surface`.
export const on = (surface: string): Record<string, string> =>
  Object.fromEntries(families.map((family) => [family, take(objects[family], surface).id]));
export const forBlock = (material: string): Record<string, string> =>
  Object.hasOwn(blockSurfaces, material) ? on(blockSurfaces[material]) : {};
export const forFurniture = (material: string): Record<string, string> =>
  Object.hasOwn(furnitureSurfaces, material) ? on(furnitureSurfaces[material]) : {};
// Every take a receiver can name. A function, so importing the module checks no take until a caller asks, as the
// Jsonnet field is evaluated only when read.
export const takes = (): Take[] => {
  const surfaces = [...new Set([...Object.values(blockSurfaces), ...Object.values(furnitureSurfaces)])].sort();
  return families.flatMap((family) => surfaces.map((surface) => take(objects[family], surface)));
};
