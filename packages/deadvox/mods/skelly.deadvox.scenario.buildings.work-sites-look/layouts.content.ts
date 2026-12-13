// Every work site on one walk, standing empty: a street of the sites of more than one storey, then a street of the
// rest, each small to large and opened by the buildings they are judged against. The layout follows the pack, so a
// new site appears here without an edit.
import outbuildings from '../skelly.deadvox.buildings/outbuildings.json' with { type: 'json' };
import workshops from '../skelly.deadvox.buildings/templates-workshop.json' with { type: 'json' };
import villageShop from '../skelly.deadvox.buildings/village-shop.json' with { type: 'json' };
import * as construction from '../skelly.deadvox.work-sites/construction.ts';
import * as industry from '../skelly.deadvox.work-sites/industry.ts';
import * as laboratory from '../skelly.deadvox.work-sites/laboratory.ts';
import * as medical from '../skelly.deadvox.work-sites/medical.ts';
import * as military from '../skelly.deadvox.work-sites/military.ts';
import type { Site } from '../skelly.deadvox.work-sites/site-kit.ts';
import { surveyBrief, surveyOffice } from './survey.ts';

type Size = [number, number, number];
interface Placed {
  building: Record<string, unknown>;
  size: Size;
}

function named<T extends { id: string }>(list: T[], id: string): T {
  const entry = list.find((candidate) => candidate.id === id);
  if (entry === undefined) {
    throw new Error(`no ${id}`);
  }
  return entry;
}
const sizeOf = (entry: { size: number[] }): Size => entry.size as Size;
const garage = sizeOf(named(outbuildings.mapAssemblies, 'rural_garage'));
const shop = sizeOf(named(villageShop.mapAssemblies, 'village_shop'));
const hall = sizeOf(named(workshops.templates, 'workshop_hall'));
// A placed building and the blocks it covers; the reference buildings come first on each street.
const place = (id: string, size: Size, extra: Record<string, unknown> = {}): Placed => ({
  building: { template: id, ...extra },
  size,
});
const site = (entry: Site) => place(entry.assembly.id, entry.assembly.size as Size);
const tall = (entry: Site) => (entry.assembly.access?.storeys.length ?? 0) > 1;
const smallToLarge = (entries: Placed[]) => entries.toSorted((a, b) => a.size[0] * a.size[2] - b.size[0] * b.size[2]);
const sites = [
  ...military.sites,
  ...medical.sites,
  ...laboratory.sites,
  ...construction.sites,
  ...industry.sites,
  surveyOffice,
];
const streets = [
  [place('village_shop', shop, { style: 'village_shop_render' }), ...smallToLarge(sites.filter(tall).map(site))],
  [
    place('rural_garage', garage, { style: 'rural_outbuilding' }),
    place('workshop_hall', hall, { storeys: 1 }),
    ...smallToLarge(sites.filter((entry) => !tall(entry)).map(site)),
  ],
];
const ground = 21;
const gap = 6;
// Sizes are in blocks, two to the metre.
const metres = (blocks: number) => Math.ceil(blocks / 2);
// A street's road runs 2 to 8 m in front of the fronts, so the deepest building keeps a gap to the next road.
const streetEvery = Math.max(0, ...streets.flat().map((entry) => metres(entry.size[2]))) + gap + 8;
const rows = streets.map((entries, index) => {
  const z = index * streetEvery;
  let x = 0;
  const buildings = entries.map((entry) => {
    const building = { ...entry.building, position: [x, ground, z], rotation: 0 };
    x += metres(entry.size[0]) + gap;
    return building;
  });
  return { x, buildings };
});
const east = Math.max(0, ...rows.map((row) => row.x));

export default {
  buildingBriefs: [surveyBrief],
  furniture: surveyOffice.furniture,
  mapPieces: surveyOffice.mapPieces,
  mapAssemblies: surveyOffice.mapAssemblies,
  layouts: [
    {
      id: 'workSitesLook',
      demo: true,
      // The sites stand empty, so the walk goes to judging them and not to fighting their occupants.
      authoredMarkers: false,
      lootContext: { usage: [], tier: 'Tier1' },
      bounds: { x0: -12, z0: -16, x1: east + 12, z1: rows.length * streetEvery },
      ground,
      terrain: [],
      tracks: [
        ...rows.map((_, index) => ({
          points: [
            [-8, index * streetEvery - 5],
            [east + 8, index * streetEvery - 5],
          ],
          width: 6,
          surface: 'asphalt',
        })),
        {
          points: [
            [-8, -5],
            [-8, (rows.length - 1) * streetEvery - 5],
          ],
          width: 6,
          surface: 'asphalt',
        },
      ],
      buildings: rows.flatMap((row) => row.buildings),
      // On the first street's road at the village shop, facing east along the sites of more than one storey.
      player: { position: [metres(shop[0]) + gap / 2, ground + 0.5, -5], bearing: 90 },
      actors: [],
      woodlands: [],
    },
  ],
};
