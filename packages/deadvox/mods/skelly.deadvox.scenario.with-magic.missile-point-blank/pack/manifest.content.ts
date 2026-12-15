import { packManifest } from '../../../../../tools/content/lib/pack-manifest.ts';
import { missileDependencies } from '../../skelly.deadvox.scenario.with-magic/missile-dependencies.ts';

// Its own pack because a start mod supplies exactly one start row.
export default packManifest({
  id: 'skelly.deadvox.scenario.with-magic.missile-point-blank',
  tier: 'scenario',
  optIn: true,
  content: ['missile-look'],
  dependencies: missileDependencies,
});
