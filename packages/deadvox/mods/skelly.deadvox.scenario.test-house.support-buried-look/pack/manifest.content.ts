import { packManifest } from '../../../../../tools/content/lib/pack-manifest.ts';

export default packManifest({
  id: 'skelly.deadvox.scenario.test-house.support-buried-look',
  tier: 'scenario',
  optIn: true,
  dependencies: ['skelly.deadvox.scenario.test-house.support-look'],
  content: ['starts'],
});
