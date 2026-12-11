import { packManifest } from '../../../../../tools/content/lib/pack-manifest.ts';
import { dependencies } from '../../../../../tools/content/lib/start-kit.ts';

// Its own pack because a start mod supplies exactly one start row; the post builds on the test-house lot.
export default packManifest({
  id: 'skelly.deadvox.scenario.test-house.support-look',
  tier: 'scenario',
  optIn: true,
  content: ['layouts', 'starts'],
  dependencies: dependencies([
    'skelly.deadvox.scenario.test-house',
    'skelly.hand-tools',
    'skelly.manufactured-blocks',
    'skelly.natural-world',
  ]),
});
