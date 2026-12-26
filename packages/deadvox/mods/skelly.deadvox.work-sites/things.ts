// The fittings work sites share, by the mark's meaning rather than by site: each is a legend entry for `site-kit.ts`.
import type { Face, FurnitureThing } from '../../../../tools/content/lib/map-types.ts';
import type { WindowKind } from '../../../../tools/content/lib/window-slots.ts';
import type { BlockEntry, DoorEntry, LegendEntry, ThingEntry, WindowEntry } from './site-kit.ts';

type Extra = Omit<FurnitureThing, 'furniture' | 'facing'>;

export function thing(furniture: string, tall: number, facing: Face | null = null, extra: Extra = {}): ThingEntry {
  return {
    thing: { furniture, ...(facing === null ? {} : { facing }), ...extra },
    tall,
  };
}

/** A parked vehicle; its marks draw the whole room it takes. */
export const vehicle = (blueprint: string, tall: number, facing: Face, state: string): ThingEntry => ({
  thing: { vehicle: { blueprint, facing, state } },
  tall,
});

// biome-ignore lint/complexity/useMaxParams: a stocked thing reads as its catalogue row, furniture, height, loot and facing, with extras last.
export const stocked = (
  furniture: string,
  tall: number,
  loot: string,
  facing: Face | null = null,
  extra: Extra = {},
): ThingEntry => thing(furniture, tall, facing, { loot, ...extra });

export const door = (furniture = 'wood_door', face: Face = 'n', extra: DoorEntry['with'] = {}): DoorEntry => ({
  door: furniture,
  face,
  ...(Object.keys(extra).length === 0 ? {} : { with: extra }),
});

export const window = (face: Face = 'n', kind: WindowKind = 'casement', sill = 2): WindowEntry => ({
  window: kind,
  face,
  sill,
});
export const shelf = (loot: string, facing: Face = 'n'): ThingEntry => stocked('shelf', 4, loot, facing);
export const crate = (loot: string): ThingEntry => stocked('crate', 2, loot);
export const desk = (loot = 'desk', facing: Face = 'n'): ThingEntry => stocked('desk', 2, loot, facing);
// Who was here when it ended: a marker a site may or may not fill.
export const spawn = (actor: string, chance = 0.5): ThingEntry => ({ thing: { spawn: actor, chance }, tall: 1 });
export const column = (tall: number): BlockEntry => ({ block: 'columns', role: 'support', tall });
export const outdoors = <E extends LegendEntry>(entry: E): E & { yard: true } => ({ ...entry, yard: true });
export const fence: BlockEntry = { block: 'fence', role: 'trim', tall: 4, yard: true };
export const sandbags: BlockEntry = { block: 'sandbags', role: 'trim', tall: 2, yard: true };
// A waist-high wall round a drop indoors, such as a stairwell.
export const rail = (tall = 2): BlockEntry => ({ block: 'walls', role: 'shell', tall });
// A wall left at the course the bricklayers reached.
export const course = (tall: number): BlockEntry => ({ block: 'walls', role: 'shell', tall, yard: true, pad: true });
