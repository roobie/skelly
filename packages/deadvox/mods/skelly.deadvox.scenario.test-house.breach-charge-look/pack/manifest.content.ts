import { packManifest } from '../../../../../tools/content/lib/pack-manifest.ts';
import { dependencies } from '../../../../../tools/content/lib/start-kit.ts';

export default packManifest({
  id: 'skelly.deadvox.scenario.test-house.breach-charge-look',
  tier: 'scenario',
  optIn: true,
  content: ['items', 'layouts', 'starts'],
  overrides: [{ pack: 'skelly.deadvox.actors', entry: 'actors:shambler' }],
  dependencies: dependencies([
    'skelly.deadvox.scenario.test-house',
    'skelly.deadvox.actors',
    'skelly.containers',
    'skelly.explosives',
    'skelly.structures',
    'skelly.manufactured-blocks',
    'skelly.natural-world',
  ]),
});
