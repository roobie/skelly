import { day, fixture, notSiteDefault } from '../../../../tools/content/lib/start-kit.ts';
import plant from '../../../mods/skelly.electric-power/thermal-plant.json' with { type: 'json' };
import perception from '../../../mods/skelly.senses/senses.json' with { type: 'json' };
import enemies from '../skelly.deadvox.actors/enemies.json' with { type: 'json' };
import site from '../skelly.deadvox.scenario.holdout/holdout.json' with { type: 'json' };
import restoration from '../skelly.deadvox.scenario.holdout.restoration/restoration.json' with { type: 'json' };

// Holdout's landforms are sized to its land, so a look that shrinks its bounds hides the relief.
const { relief: _relief, ...holdout } = site.scenarios[0]!;
const roster = holdout.waves.roster.filter((row) => row.unlockGameHours === 0);
const { hum } = plant.powerDevices.find((device) => device.id === 'turbo_generator')!;
const { wall } = perception.senses.find((sense) => sense.capability === 'player')!;
// The module stands inside the plant's walls. Use the walled reach of the worst-hearing first-wave kind,
// as `packages/engine/src/core/agentPerception.ts`, `soundTier`, ranks it.
const reaches = roster.map(({ actor }) => {
  const { agent } = enemies.actors.find((row) => row.id === actor)!;
  return hum.radiusMetres * agent.hearing * wall.hearingRangeScale * agent.hearingModel.farMultiplier;
});
const reach = Math.min(...reaches);
// A square whose diagonal is that reach holds the plant and every edge anchor, so any release point hears the hum.
const half = Math.floor(reach / Math.SQRT2) / 2;
// Holdout keeps its side anchors apart with a margin wider than this square, so the look uses an unsided anchor.
const { side: _side, ...anchor } = holdout.anchors.find((row) => row.id === 'north_side')!;
const powerPlant = restoration.scenarios[0]!.asks.find((ask) => ask.id === 'power_plant')!;
const siteId = 'holdout_hum';

export default {
  scenarios: [
    {
      ...holdout,
      id: siteId,
      bounds: { x0: -half, z0: -half, x1: half, z1: half },
      start: { ask: powerPlant.id },
      asks: [{ kind: 'place', id: powerPlant.id, template: powerPlant.template }],
      guarantee: {},
      population: { ...holdout.population, roaming: [] },
      // Half the square's side from the door: always resolvable, since a square's farthest corner from any point in it
      // is farther, and far enough that the wave walks in rather than appearing at the door.
      anchors: [{ ...anchor, id: 'within_hum', minDistance: half, spawnMarginMetres: 2 }],
      // Spend the whole threat so the group is big enough for its path to be the readout.
      waves: {
        ...holdout.waves,
        edges: ['within_hum'],
        roster,
        horizonGameHours: 1,
        slotGameHours: 1,
        threat: [{ atGameHours: 0, threat: 8 }],
        beats: [
          {
            id: 'hum',
            firstSlot: 0,
            gaps: [{ slots: 1, weight: 1 }],
            share: [1, 1],
            within: { fromGameHours: 0.05, toGameHours: 0.1 },
          },
        ],
      },
    },
  ],
  starts: [
    notSiteDefault(
      fixture({
        id: 'holdouthumlook',
        site: siteId,
        startTimeGameTimeOfDay: day.noonGameTimeOfDay,
      }),
    ),
  ],
};
