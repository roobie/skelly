import { packManifest } from '../../../../../tools/content/lib/pack-manifest.ts';
import { dependencies } from '../../../../../tools/content/lib/start-kit.ts';

// Its own pack because a start mod supplies exactly one start row; the joist run builds on the test-house lot.
export default packManifest({
  id: 'skelly.deadvox.scenario.test-house.torch-cut-look',
  tier: 'scenario',
  optIn: true,
  content: ['layouts', 'starts'],
  dependencies: dependencies([
    'skelly.building-blocks',
    'skelly.deadvox.scenario.test-house',
    'skelly.flame-tools',
    'skelly.fuel',
    'skelly.manufactured-blocks',
    'skelly.natural-world',
  ]),
});
