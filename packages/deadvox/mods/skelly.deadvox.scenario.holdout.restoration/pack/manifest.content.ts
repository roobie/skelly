import { packManifest } from '../../../../../tools/content/lib/pack-manifest.ts';

// The restoration looks' shared site. It holds no start, so each look's pack can depend on it and still supply
// exactly one start row.
export default packManifest({
  id: 'skelly.deadvox.scenario.holdout.restoration',
  tier: 'scenario',
  optIn: true,
  content: ['restoration'],
  dependencies: ['skelly.deadvox.scenario.holdout'],
});
