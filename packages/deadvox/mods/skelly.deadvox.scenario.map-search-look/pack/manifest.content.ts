import { packManifest } from '../../../../../tools/content/lib/pack-manifest.ts';
import { dependencies } from '../../../../../tools/content/lib/start-kit.ts';

// Its own pack because a start mod supplies exactly one start row.
export default packManifest({
  id: 'skelly.deadvox.scenario.map-search-look',
  tier: 'scenario',
  optIn: true,
  content: ['layouts', 'starts', 'templates'],
  dependencies: dependencies([
    'skelly.deadvox',
    'skelly.manufactured-blocks',
    'skelly.medicine',
    'skelly.packaged-foods',
    'skelly.structures',
  ]),
});
