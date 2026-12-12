// One street of signed work sites, standing empty: the shortest titles nearest the start and the longest at the far
// end, so the near signs and the street-distance ones are in view at once. A wall of maps and notices closes the street.
import * as industry from '../skelly.deadvox.work-sites/industry.ts';
import * as laboratory from '../skelly.deadvox.work-sites/laboratory.ts';
import * as medical from '../skelly.deadvox.work-sites/medical.ts';
import * as military from '../skelly.deadvox.work-sites/military.ts';
import type { Site } from '../skelly.deadvox.work-sites/site-kit.ts';
import { noticeWall } from './templates.content.ts';

type Size = [number, number, number];

const all = [...medical.sites, ...industry.sites, ...military.sites, ...laboratory.sites];
const signed = all.filter((site) => site.furniture.length > 0);
const titleOf = (site: Site): string => site.furniture[0]?.readable.title ?? '';
// Short titles first, so the start's nearest sign is a short one and the far end holds the long ones.
const street = [
  ...['medical_clinic', 'industry_fuel_store', 'military_armoury'].map((id) => {
    const site = signed.find((entry) => entry.assembly.id === id);
    if (site === undefined) {
      throw new Error(`no signed site ${id}`);
    }
    return site;
  }),
  ...signed
    .filter((site) => titleOf(site).length >= 12)
    .toSorted((a, b) => titleOf(a).length - titleOf(b).length)
    .slice(-3),
];
const ground = 21;
const gap = 4;
// Sizes are in blocks, two to the metre.
const metres = (blocks: number) => Math.ceil(blocks / 2);
let x = 0;
const buildings = street.map((site) => {
  const building = { template: site.assembly.id, position: [x, ground, 0], rotation: 0 };
  x += metres((site.assembly.size as Size)[0]) + gap;
  return building;
});
// The wall of maps and notices closes the street, its face in line with the fronts.
buildings.push({ template: noticeWall.id, position: [x, ground, 0], rotation: 0 });
x += metres((noticeWall.size as Size)[0]);

export default {
  layouts: [
    {
      id: 'signTextLook',
      demo: true,
      authoredMarkers: false,
      lootContext: { usage: [], tier: 'Tier1' },
      bounds: { x0: -12, z0: -20, x1: x + 12, z1: 40 },
      ground,
      terrain: [],
      tracks: [
        {
          points: [
            [-8, -6],
            [x + 8, -6],
          ],
          width: 6,
          surface: 'asphalt',
        },
      ],
      buildings,
      // On the road a few metres out from the first front, looking along the fronts so the nearest sign is close
      // and the rest recede down the street.
      player: { position: [2, ground + 0.5, -7], bearing: 120 },
      actors: [],
      woodlands: [],
    },
  ],
};
