import { day } from '../../../../tools/content/lib/start-kit.ts';
import { carriedLampStart } from '../../../../tools/content/lib/test-house.ts';

// Noon outside, so the back room is dark only because the partition walls off the doorway, and a lamp swallowed by
// the partition turns it black.
export default {
  starts: [carriedLampStart('walllamplook', 'testHouseWallLampLook', day.noonGameTimeOfDay, [-18, 42, 40])],
};
