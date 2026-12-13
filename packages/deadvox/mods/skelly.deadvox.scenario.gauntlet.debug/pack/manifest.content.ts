import { packManifest } from '../../../../../tools/content/lib/pack-manifest.ts';

export default packManifest({
  id: 'skelly.deadvox.scenario.gauntlet.debug',
  tier: 'scenario',
  optIn: true,
  debugOnly: true,
  content: ['catalogue'],
  dependencies: ['skelly.deadvox.scenario.gauntlet.city', 'skelly.deadvox.scenario.gauntlet.start'],
});
