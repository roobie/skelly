import bestiary from '../skelly.bestiary/enemies-bestiary.json' with { type: 'json' };
import enemies from '../skelly.deadvox.actors/enemies.json' with { type: 'json' };

// Figures selected from the extreme genome parameters, not ranked by final mesh size.
const subjects = [
  ['runner', 6],
  ['runner', 3],
  ['brute_shambler', 5],
  ['brute_shambler', 7],
  ['brute_shambler', 4],
  ['shambler', 7],
  ['shambler', 4],
  ['shambler', 6],
  ['crawler', 6],
  ['crawler', 5],
  ['acid_zombie', 1],
  ['leaper', 7],
] as const;
const lineup = subjects.map(([figureOf, seed], index) => {
  const original = [...enemies.actors, ...bestiary.actors].find((actor) => actor.id === figureOf)!;
  const { agent, capability: _claim, ...body } = { capability: undefined, ...original };
  const still = { ...body, authoredOnly: true, id: `fit_${figureOf}_${seed}`, figureOf, figureSeeds: [seed] };
  // Keep the walk lanes separate from the inspection rows. A close approach still provokes the spitter.
  const moving = {
    ...still,
    id: `${still.id}_moving`,
    agent: {
      ...agent,
      sight: 9,
      nightSight: 9,
      hearing: 0,
      hordeArrivalRadiusMetres: 1,
      hordeSpacing: { innerMetres: 0, stepMetres: 0.1 },
    },
  };
  return { still, moving, z: (index - (subjects.length - 1) / 2) * 2 };
});
const wear = (item: string) => ({ item, condition: 1 });
const lower = { legs: wear('jeans'), feet: wear('rubber_boots') };
const actorOutfits = [
  {
    id: 'fit_layers',
    worn: {
      ...lower,
      torso: wear('jacket'),
      vest: wear('utility_vest'),
      back: wear('school_backpack'),
      head: wear('baseball_cap'),
    },
  },
  { id: 'fit_shoulders', worn: { ...lower, torso: wear('tank_top') } },
  { id: 'fit_control' },
];
const rows = actorOutfits.map(({ id }, index) => ({ x: -12 * index, outfitMix: id }));
const lane = 30;
export default {
  actors: lineup.flatMap(({ still, moving }) => [still, moving]),
  actorOutfits,
  outfitMixes: actorOutfits.map(({ id }) => ({ id, entries: [{ outfit: id, weight: 1 }] })),
  layouts: [
    {
      id: 'outfitFitLook',
      demo: true,
      lootContext: { tier: 'Tier1', usage: ['Residential'] },
      bounds: { x0: -80, x1: 80, z0: -80, z1: 100 },
      ground: 20.5,
      terrain: [],
      buildings: [],
      woodlands: [],
      tracks: [],
      player: { position: [10, 21, 0], bearing: 270 },
      actors: rows.flatMap(({ x, outfitMix }) =>
        lineup.map(({ still, z }) => ({ type: still.id, position: [x, 21, z], outfitMix })),
      ),
      population: {
        areas: rows.map(({ x, outfitMix }) => ({
          bounds: { x0: x - 1, x1: x + 1, z0: lane - 13, z1: lane + 13 },
          bottom: 20,
          top: 22,
          outfitMix,
        })),
      },
      hordes: rows.flatMap(({ x, outfitMix }) =>
        lineup.map(({ moving, z }) => ({
          id: `${outfitMix}_${moving.id}`,
          type: moving.id,
          position: [x, 21, z + lane],
          releaseTarget: [x + 36, 21, z + lane],
          members: [1, 1],
        })),
      ),
    },
  ],
};
