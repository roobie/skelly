import { fixture } from '../../../../tools/content/lib/start-kit.ts';
import { shedGenerator } from '../../../../tools/content/lib/test-house.ts';

// Night, so the lamps are the light; the start switches on the shed generator that supplies them.
export default {
  starts: [
    fixture({
      id: 'darknesslook',
      site: 'testHouseDarknessLook',
      startTimeGameTimeOfDay: '22:00',
      switches: [{ ...shedGenerator, enabled: true }],
    }),
  ],
};
