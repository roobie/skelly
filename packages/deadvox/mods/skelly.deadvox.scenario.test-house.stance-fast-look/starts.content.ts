import wearables from '../../../../packages/mods/skelly.wearables/wearables-items.json' with { type: 'json' };
import { notSiteDefault } from '../../../../tools/content/lib/start-kit.ts';
import startDocument from '../skelly.deadvox.scenario.test-house.stance-look/starts.content.ts';

const [start] = startDocument.starts;

const hoodie = wearables.items.find((row) => row.id === 'hoodie');
if (!hoodie) {
  throw new Error('Missing hoodie');
}

const timingHoodie = {
  ...hoodie,
  id: 'stance_timing_hoodie',
  name: 'Timing hoodie',
  modifiers: [{ effect: 'movement.stanceChangeSimSeconds', multiply: 0.2, while: 'worn' }],
};

export default {
  items: [timingHoodie],
  starts: [
    {
      ...notSiteDefault(start),
      id: 'stancefastlook',
      kit: start.kit.map((row) => (row.id === 'hoodie' ? { ...row, item: timingHoodie.id } : row)),
    },
  ],
};
