import { packManifest } from '../../../../../tools/content/lib/pack-manifest.ts';
import { dependencies } from '../../../../../tools/content/lib/start-kit.ts';

// Its own pack because a start mod supplies exactly one start row; the alcove builds on the test-house lot.
export default packManifest({
  id: 'skelly.deadvox.scenario.test-house.cell-repair-look',
  tier: 'scenario',
  optIn: true,
  content: ['layouts', 'starts'],
  dependencies: dependencies([
    'skelly.building-blocks',
    'skelly.deadvox.scenario.debug',
    'skelly.deadvox.scenario.test-house',
    'skelly.manufactured-blocks',
    'skelly.masonry',
    'skelly.materials',
  ]),
});
