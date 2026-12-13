// Briefs more than one trade answers: a lock-up store and a depot are built the same whoever stocks them, so the
// brief describes the building and each answer brings its trade's stock.
import type { BriefBase, BuildingBrief } from '../../../../tools/content/lib/map-types.ts';
import type { Site } from './site-kit.ts';

const brief: BriefBase = {
  setting: 'modern_1980s',
  tags: ['late_modern', 'central_european', 'nordic'],
  eligibility: { settlementKinds: ['rural'] },
  storeys: [1, 1],
};

export const briefs: BuildingBrief[] = [
  {
    ...brief,
    id: 'lock_up_store',
    plot: { along: 26, depth: 15 },
    styles: ['work_site_sheet', 'work_site_block', 'work_site_brick', 'work_site_timber'],
    program: {
      stores_floor: {
        purpose: 'Stock stacked either side of the way in, with the smaller goods on the shelving along the back.',
        serves: ['storage'],
      },
    },
    references: [
      "Builders' merchants', co-operative and railway lock-up stores of the 1960s to 1980s: a sheet-steel, timber or " +
        'blockwork shed, one door wide enough for a barrow, stacks on the floor and racking on the back wall.',
    ],
    facade:
      'A plain shed front: a door, on some a roller door beside it, a small window or none, nothing above but the roof line.',
    cover:
      'One room and one way in. The stacks are low, so the shelving at the back is the only thing to stand behind.',
  },
  {
    ...brief,
    id: 'works_depot',
    plot: { along: 34, depth: 26 },
    storeys: [1, 2],
    styles: ['work_site_block', 'work_site_brick', 'work_site_sheet', 'work_site_render'],
    program: {
      yard: { purpose: 'The fenced yard where loads were stacked and vehicles turned, crossed to reach either hall.' },
      stores_hall: { purpose: 'The hall stacked and racked with what the depot issued.', serves: ['storage'] },
      work_room: {
        purpose:
          'The second hall behind the same front, where work was done at the bench; on some depots the office stands over it.',
      },
    },
    references: [
      "Contractors', highway, army and municipal depots of the 1960s to 1980s in Germany, Austria and Finland: a " +
        'fenced yard with a gate on the road, and a range of halls along the back sharing one front, on some with an office ' +
        'storey over one end.',
    ],
    facade:
      'A chain-link fence with a gate gap in the middle; behind the yard a low front with two doors and windows, on some raised a storey at one end.',
    cover:
      'The fence stops no shot and slows a body; the yard is open ground overlooked from both doors, and the two halls join inside.',
  },
];

export const sites: Site[] = [];
