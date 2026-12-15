import { notSiteDefault } from '../../../../tools/content/lib/start-kit.ts';
import { carriedLampStart } from '../../../../tools/content/lib/test-house.ts';

// Just after sunset, while the sky still lights the ground.
export default {
  starts: [notSiteDefault(carriedLampStart('carriedlampdusk', 'testHouseCarriedLampOutdoors', '19:45', [-32, 42, 29]))],
};
