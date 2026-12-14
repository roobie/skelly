// The laboratory survey office alone with its surveyor, who stands in for the marker's coin toss so the one check is
// always set up. The work-sites look leaves its sites empty, so the occupant and the stock are judged here.
import * as laboratory from '../skelly.deadvox.work-sites/laboratory.ts';

const office = laboratory.sites.map((entry) => entry.assembly).find((entry) => entry.id === 'laboratory_survey_office');
if (office === undefined) {
  throw new Error('no laboratory_survey_office');
}
const ground = 21;
// Sizes are in blocks, two to the metre.
const width = Math.ceil(office.size[0] / 2);
const depth = Math.ceil(office.size[2] / 2);
// The road runs along the front, as on the work sites street.
const road = -5;

export default {
  layouts: [
    {
      id: 'surveyOfficeLook',
      demo: true,
      authoredMarkers: false,
      lootContext: { usage: [], tier: 'Tier1' },
      bounds: { x0: -12, z0: -16, x1: width + 12, z1: depth + 12 },
      ground,
      terrain: [],
      tracks: [
        {
          points: [
            [-8, road],
            [width + 8, road],
          ],
          width: 6,
          surface: 'asphalt',
        },
      ],
      buildings: [{ template: office.id, position: [0, ground, 0], rotation: 0 }],
      player: { position: [width / 2, ground + 0.5, road], bearing: 180 },
      // Where the plan's marker stands.
      actors: [{ type: 'surveyor_shambler', position: [2.5, ground + 0.5, 3.5], chance: 1 }],
      woodlands: [],
    },
  ],
};
