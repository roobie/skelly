import { packManifest } from '../../../../../tools/content/lib/pack-manifest.ts';

export default packManifest({
  id: 'skelly.deadvox.scenario.benchmark-city',
  tier: 'scenario',
  content: ['benchmark-city'],
  dependencies: ['skelly.deadvox.buildings'],
});
