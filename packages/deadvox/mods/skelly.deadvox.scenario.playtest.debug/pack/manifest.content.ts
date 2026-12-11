import { packManifest } from '../../../../../tools/content/lib/pack-manifest.ts';

export default packManifest({
  id: 'skelly.deadvox.scenario.playtest.debug',
  tier: 'scenario',
  optIn: true,
  debugOnly: true,
  content: ['catalogue'],
  dependencies: ['skelly.deadvox.scenario.playtest'],
});
