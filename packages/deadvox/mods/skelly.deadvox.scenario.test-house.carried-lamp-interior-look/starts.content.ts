import { day } from '../../../../tools/content/lib/start-kit.ts';
import { carriedLampStart } from '../../../../tools/content/lib/test-house.ts';

// Noon outside, so the back room is dark only because the partition walls off the doorway.
export default {
  starts: [
    carriedLampStart('carriedlampinterior', 'testHouseCarriedLampInterior', day.noonGameTimeOfDay, [-18, 42, 40]),
  ],
};
