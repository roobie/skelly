import { day, look, notSiteDefault } from '../../../../tools/content/lib/start-kit.ts';
import gauntlet from '../skelly.deadvox.scenario.gauntlet.start/starts.json' with { type: 'json' };

const [start] = gauntlet.starts;
if (!start) {
  throw new Error('No gauntlet start for the night fog look');
}

export default {
  starts: [
    notSiteDefault(
      look(start, {
        id: 'gauntletnightfoglook',
        startTimeGameTimeOfDay: day.midnightGameTimeOfDay,
      }),
    ),
  ],
};
