import type { BuildingBrief } from '../../../../tools/content/lib/map-types.ts';
import { site } from '../skelly.deadvox.work-sites/site-kit.ts';
import { door, thing, window } from '../skelly.deadvox.work-sites/things.ts';

export const surveyBrief: BuildingBrief = {
  id: 'district_maps',
  setting: 'modern_1980s',
  tags: ['late_modern', 'central_european', 'nordic'],
  eligibility: { settlementKinds: ['rural'] },
  plot: { along: 12, depth: 10 },
  storeys: [1, 1],
  styles: ['work_site_render'],
  program: {
    records: {
      purpose: 'A drawing board in the light of both windows, with the district index and map shelves behind it.',
      serves: ['storage'],
    },
  },
  references: ['Rural district land offices of the 1980s, with flat plan drawers and a paper card index.'],
  facade: 'A rendered office with a pair of windows round one corner and a pale board over the offset door.',
  cover: 'The low plan chest leaves the files in sight from the entrance.',
};

export const surveyOffice = site({
  id: 'field_survey_office',
  sign: { title: 'FIELD SURVEY', text: 'District maps and records.', width: 6, color: '#e9e4d6' },
  brief: surveyBrief.id,
  usage: ['Medical'],
  tier: 'Tier1',
  styles: surveyBrief.styles,
  entrance: [9, 3],
  storeys: [
    {
      id: 'ground',
      rooms: { records: [6, 6] },
      plan: [
        ',,,,,,,::::,',
        '##WWW###DD##',
        '#pppp...__.#',
        'Vpppp...__.#',
        'Vpppp...__.#',
        'V.________.#',
        '#.________.#',
        '#..........#',
        '#.KKK.SSSS.#',
        '############',
      ],
    },
  ],
  legend: {
    D: door(),
    W: window(),
    V: window('w'),
    p: thing('site_plan_table', 2, 's'),
    K: thing('medical_card_file', 2),
    S: thing('shelf', 4, 'n'),
  },
});
