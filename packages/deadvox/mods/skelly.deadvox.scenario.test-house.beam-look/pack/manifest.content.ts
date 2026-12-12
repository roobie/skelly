import { packManifest } from '../../../../../tools/content/lib/pack-manifest.ts';
import { dependencies } from '../../../../../tools/content/lib/start-kit.ts';

export default packManifest({
  id: 'skelly.deadvox.scenario.test-house.beam-look',
  tier: 'scenario',
  optIn: true,
  content: ['layouts', 'starts'],
  dependencies: dependencies([
    'skelly.deadvox.scenario.test-house',
    'skelly.building-blocks',
    'skelly.manufactured-blocks',
    'skelly.natural-world',
    'skelly.deadvox.scenario.debug',
  ]),
});
