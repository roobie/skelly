import { day } from '../../../../tools/content/lib/start-kit.ts';
import holdout from '../skelly.deadvox.scenario.holdout/holdout.json' with { type: 'json' };
import { alwaysThere } from '../skelly.deadvox.scenario.holdout/holdout-looks.ts';
import mapLook from '../skelly.deadvox.scenario.holdout.map-look/starts.content.ts';

const { waves: _waves, ...land } = holdout.scenarios[0]!;
const id = 'industrial_estate';

export default {
  scenarios: [{ ...land, asks: alwaysThere(land.asks, id), eventRules: [], start: { ask: id } }],
  starts: [
    { ...mapLook.starts[0]!, id: 'holdout_industrial_estate_look', startTimeGameTimeOfDay: day.noonGameTimeOfDay },
  ],
};
