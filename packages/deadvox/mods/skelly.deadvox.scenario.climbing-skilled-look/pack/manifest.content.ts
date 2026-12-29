import { packManifest } from '../../../../../tools/content/lib/pack-manifest.ts';
import { dependencies } from '../../../../../tools/content/lib/start-kit.ts';

// Its own pack because a start mod supplies exactly one start row.
export default packManifest({
  id: 'skelly.deadvox.scenario.climbing-skilled-look',
  tier: 'scenario',
  optIn: true,
  content: ['items', 'layouts', 'starts', 'templates'],
  dependencies: dependencies([
    'skelly.containers',
    'skelly.deadvox.site-generation',
    'skelly.firearms',
    'skelly.ground-vehicles',
    'skelly.hand-tools',
    'skelly.manufactured-blocks',
    'skelly.natural-world',
  ]),
});
