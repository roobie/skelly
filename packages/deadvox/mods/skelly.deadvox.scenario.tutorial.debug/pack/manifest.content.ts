import { packManifest } from '../../../../../tools/content/lib/pack-manifest.ts';

export default packManifest({
  id: 'skelly.deadvox.scenario.tutorial.debug',
  tier: 'scenario',
  optIn: true,
  debugOnly: true,
  content: ['catalogue'],
  dependencies: ['skelly.deadvox.scenario.tutorial'],
});
