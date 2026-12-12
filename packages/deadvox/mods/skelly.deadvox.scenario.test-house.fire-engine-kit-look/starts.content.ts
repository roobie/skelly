import { day, fixture } from '../../../../tools/content/lib/start-kit.ts';

export default {
  starts: [
    fixture({
      id: 'fireenginekitlook',
      site: 'testHouseFireEngineKitLook',
      startTimeGameTimeOfDay: day.noonGameTimeOfDay,
    }),
  ],
};
