import { packManifest } from '../../../../../tools/content/lib/pack-manifest.ts';
import { dependencies } from '../../../../../tools/content/lib/start-kit.ts';

// Its own pack because a start mod supplies exactly one start row; the pen stands alone on the test-house lot.
export default packManifest({
  id: 'skelly.deadvox.scenario.holdout.holding-pen-look',
  tier: 'scenario',
  optIn: true,
  content: ['layouts', 'starts'],
  dependencies: dependencies([
    'skelly.deadvox.actors',
    'skelly.deadvox.scenario.holdout',
    'skelly.deadvox.scenario.test-house',
    'skelly.firearms',
    'skelly.manufactured-blocks',
  ]),
});
