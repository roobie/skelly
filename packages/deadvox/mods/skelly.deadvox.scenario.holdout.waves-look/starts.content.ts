import { day, fixture, fixtureBase, notSiteDefault } from '../../../../tools/content/lib/start-kit.ts';
import site from '../skelly.deadvox.scenario.holdout/holdout.json' with { type: 'json' };

const context = { usage: ['Residential'], tier: 'Tier1' };
const holdout = site.scenarios[0]!;
// The pad has no road, so its waves arrive by the sides alone.
const anchors = holdout.anchors
  .filter((row) => row.kind === 'edge')
  .map(({ id, kind, side }) => ({
    id,
    kind,
    side,
    minDistance: 12,
    clearOf: ['building'],
    spawnMarginMetres: 10,
    woodlandDensityFloor: 0.1,
  }));
const siteId = 'holdout_waves_look';

export default {
  templates: [
    {
      // The start ask needs an entrance, and a storey needs headroom for a standing body above the dirt.
      id: 'wave_look_pad',
      size: [4, 6, 4],
      lootContext: context,
      palette: { '=': 'dirt', '.': 'air' },
      layers: [['====', '====', '====', '===='], ...Array.from({ length: 5 }, () => ['....', '....', '....', '....'])],
      access: { ground: 'ground', entrance: [2, 1, 2], storeys: [{ id: 'ground', floor: 1 }], stairs: [] },
    },
  ],
  scenarios: [
    {
      id: siteId,
      kind: 'composedSite',
      outbreakAgeGameHours: 24,
      decalLimit: 48,
      body: 'player',
      compression: 'player',
      bounds: { x0: -24, z0: -24, x1: 24, z1: 24 },
      ground: 21,
      lootContext: context,
      settlementKind: 'rural',
      woodlands: [],
      start: { ask: 'pad' },
      placement: { apronMetres: 2, attempts: 100 },
      asks: [{ kind: 'place', id: 'pad', template: 'wave_look_pad', at: [0, 0] }],
      guarantee: {},
      population: { authoredMarkers: false, roaming: [] },
      hordeCountBudget: 8,
      anchors,
      // Open every kind from the start so the look shows mixed waves without waiting through Holdout days.
      waves: {
        ...holdout.waves,
        edges: anchors.map(({ id }) => id),
        horizonGameHours: 1.5,
        slotGameHours: 0.25,
        threat: [{ atGameHours: 0, threat: 40 }],
        beats: [
          {
            id: 'look',
            firstSlot: 0,
            gaps: [{ slots: 1, weight: 1 }],
            share: [0.8, 1],
            within: { fromGameHours: 0.05, toGameHours: 0.1 },
          },
        ],
        roster: holdout.waves.roster.map((row) => ({ ...row, unlockGameHours: 0 })),
      },
    },
  ],
  starts: [
    notSiteDefault(
      fixture({
        id: siteId,
        site: siteId,
        startTimeGameTimeOfDay: day.noonGameTimeOfDay,
        kit: [
          ...fixtureBase.kit,
          { id: 'shotgun', item: 'pump_shotgun', condition: 1, destination: { kind: 'hand', role: 'dominant' } },
          {
            id: 'buckshot',
            item: 'shell_12_gauge_00_buck',
            count: 40,
            destination: { kind: 'pocket', parent: 'jeans', pocket: 0 },
          },
        ],
      }),
    ),
  ],
};
