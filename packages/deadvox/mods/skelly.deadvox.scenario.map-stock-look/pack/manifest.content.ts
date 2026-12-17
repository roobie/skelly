import { packManifest } from '../../../../../tools/content/lib/pack-manifest.ts';
import { dependencies } from '../../../../../tools/content/lib/start-kit.ts';

// Its own pack because a start mod supplies exactly one start row.
export default packManifest({
  id: 'skelly.deadvox.scenario.map-stock-look',
  tier: 'scenario',
  optIn: true,
  content: ['bodies', 'layouts', 'loot', 'outfits', 'packaging', 'starts', 'templates'],
  dependencies: dependencies([
    'skelly.deadvox',
    'skelly.deadvox.actors',
    'skelly.firearms',
    'skelly.light-sources',
    'skelly.medicine',
    'skelly.manufactured-blocks',
    'skelly.packaged-foods',
    'skelly.structures',
  ]),
});
