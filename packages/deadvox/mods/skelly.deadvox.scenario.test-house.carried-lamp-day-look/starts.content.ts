import { day } from '../../../../tools/content/lib/start-kit.ts';
import { carriedLampStart } from '../../../../tools/content/lib/test-house.ts';

export default {
  starts: [carriedLampStart('carriedlampday', 'testHouseCarriedLampOutdoors', day.noonGameTimeOfDay, [-32, 42, 29])],
};
