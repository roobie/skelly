import { packManifest } from '../../../../../tools/content/lib/pack-manifest.ts';

export default packManifest({
  id: 'skelly.deadvox.scenario.test-house.lamp-cube-many',
  tier: 'scenario',
  optIn: true,
  content: ['layouts', 'starts'],
  dependencies: ['skelly.deadvox.scenario.test-house.lamp-cube-one'],
});
