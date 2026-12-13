import { packManifest } from '../../../../../tools/content/lib/pack-manifest.ts';
import { dependencies } from '../../../../../tools/content/lib/start-kit.ts';

export default packManifest({
  id: 'skelly.deadvox.scenario.test-house.dressed-corpses-look',
  tier: 'scenario',
  optIn: true,
  content: ['bodies', 'layouts', 'starts'],
  dependencies: dependencies(['skelly.deadvox', 'skelly.deadvox.scenario.test-house', 'skelly.deadvox.rural-sites']),
});
