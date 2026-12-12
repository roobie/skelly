import { day } from '../../../../tools/content/lib/start-kit.ts';
import { carriedLampStart } from '../../../../tools/content/lib/test-house.ts';

// The tester stands in the sunlit doorway facing into the room, where the camera's daylight adaptation is strong.
export default {
  starts: [carriedLampStart('carriedlampdoorway', 'testHouseCarriedLampDoorway', day.noonGameTimeOfDay, [-21, 42, 32])],
};
