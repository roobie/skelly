import { packManifest } from '../../../../../tools/content/lib/pack-manifest.ts';

// The carried-lamp looks' shared sites. It holds no start, so each look's pack can depend on it and still supply
// exactly one start row.
export default packManifest({
  id: 'skelly.deadvox.scenario.test-house.carried-lamp',
  tier: 'scenario',
  optIn: true,
  content: ['templates', 'layouts'],
  dependencies: ['skelly.building-blocks', 'skelly.deadvox.scenario.test-house'],
});
