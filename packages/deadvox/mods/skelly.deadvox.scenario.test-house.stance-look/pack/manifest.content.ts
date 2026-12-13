import { packManifest } from '../../../../../tools/content/lib/pack-manifest.ts';
import { dependencies } from '../../../../../tools/content/lib/start-kit.ts';

export default packManifest({
  id: 'skelly.deadvox.scenario.test-house.stance-look',
  tier: 'scenario',
  optIn: true,
  content: ['layouts', 'starts'],
  overrides: [{ pack: 'skelly.body', entry: 'player:player' }],
  dependencies: dependencies(['skelly.deadvox.scenario.test-house', 'skelly.structures', 'skelly.firearms']),
});
