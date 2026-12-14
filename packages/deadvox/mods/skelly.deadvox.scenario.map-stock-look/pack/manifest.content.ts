import { packManifest } from '../../../../../tools/content/lib/pack-manifest.ts';
import { dependencies } from '../../../../../tools/content/lib/start-kit.ts';

// Its own pack because a start mod supplies exactly one start row.
export default packManifest({
  id: 'skelly.deadvox.scenario.map-stock-look',
  tier: 'scenario',
  optIn: true,
  content: ['layouts', 'loot', 'starts', 'templates'],
  dependencies: dependencies([
    'skelly.light-sources',
    'skelly.manufactured-blocks',
    'skelly.packaged-foods',
    'skelly.structures',
  ]),
});
