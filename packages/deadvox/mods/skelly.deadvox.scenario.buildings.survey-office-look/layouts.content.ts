// The laboratory survey office alone with its surveyors, so one start sets up the whole check: the office is judged
// with its occupant, which the work sites street leaves unoccupied. The chances stand in for the marker's toss. The
// outfit mixes make the kit certain on one surveyor and absent on another; the rest show the shipped pocket drops.
import * as laboratory from '../skelly.deadvox.work-sites/laboratory.ts';

const office = laboratory.sites.map((entry) => entry.assembly).find((entry) => entry.id === 'laboratory_survey_office');
if (office === undefined) {
  throw new Error('no laboratory_survey_office');
}
const ground = 21;
// Sizes are in blocks, two to the metre.
const width = Math.ceil(office.size[0] / 2);
const depth = Math.ceil(office.size[2] / 2);
// The road runs along the front, as on the work sites street, and the walkers stand along it past the office.
const road = -5;
const walkers = 4;
const east = width + 8 + 2 * walkers;
const surveyor = (position: number[], outfitMix?: string) => ({
  type: 'surveyor_shambler',
  position,
  chance: 1,
  ...(outfitMix === undefined ? {} : { outfitMix }),
});

export default {
  layouts: [
    {
      id: 'surveyOfficeLook',
      demo: true,
      authoredMarkers: false,
      lootContext: { usage: [], tier: 'Tier1' },
      bounds: { x0: -12, z0: -16, x1: east + 12, z1: depth + 12 },
      ground,
      terrain: [],
      tracks: [
        {
          points: [
            [-8, road],
            [east + 8, road],
          ],
          width: 6,
          surface: 'asphalt',
        },
      ],
      buildings: [{ template: office.id, position: [0, ground, 0], rotation: 0 }],
      player: { position: [width / 2, ground + 0.5, road], bearing: 180 },
      actors: [
        // Where the plan's marker stands.
        surveyor([2.5, ground + 0.5, 3.5]),
        ...Array.from({ length: walkers }, (_, i) =>
          surveyor([width + 8 + 2 * i, ground + 0.5, road], ['fixture_surveyor_kitted', 'fixture_surveyor_bare'][i]),
        ),
      ],
      woodlands: [],
    },
  ],
};
