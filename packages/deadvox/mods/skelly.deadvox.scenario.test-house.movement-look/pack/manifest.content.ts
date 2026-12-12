import { packManifest } from '../../../../../tools/content/lib/pack-manifest.ts';
import { dependencies } from '../../../../../tools/content/lib/start-kit.ts';

export default packManifest({
  id: 'skelly.deadvox.scenario.test-house.movement-look',
  tier: 'scenario',
  optIn: true,
  content: ['layouts', 'starts'],
  overrides: [
    { pack: 'skelly.body', entry: 'player:player' },
    { pack: 'skelly.deadvox.actors', entry: 'actors:runner' },
  ],
  dependencies: dependencies([
    'skelly.deadvox.scenario.test-house',
    'skelly.deadvox.actors',
    'skelly.manufactured-blocks',
    'skelly.attributes',
    'skelly.body',
  ]),
});
