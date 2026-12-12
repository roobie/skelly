import { packManifest } from '../../../../../tools/content/lib/pack-manifest.ts';
import { dependencies } from '../../../../../tools/content/lib/start-kit.ts';

// Its own pack because a start mod supplies exactly one start row; the room builds on the test-house lot.
export default packManifest({
  id: 'skelly.deadvox.scenario.test-house.placement-look',
  tier: 'scenario',
  optIn: true,
  content: ['placement', 'layouts', 'starts'],
  overrides: ['board_up_door', 'build_wood_shelf'].map((id) => ({
    pack: 'skelly.basic-recipes',
    entry: `recipes:${id}`,
  })),
  dependencies: dependencies([
    'skelly.deadvox.scenario.test-house',
    'skelly.basic-recipes',
    'skelly.manufactured-blocks',
    'skelly.materials',
    'skelly.structures',
  ]),
});
