import { packManifest } from '../../../../../tools/content/lib/pack-manifest.ts';

export default packManifest({
  id: 'skelly.deadvox.scenario.test-house.finishes',
  tier: 'scenario',
  optIn: true,
  content: ['starts'],
  dependencies: ['skelly.deadvox.scenario.test-house.debug', 'skelly.wearables'],
});
