import { packManifest } from '../../../../../tools/content/lib/pack-manifest.ts';
import { dependencies } from '../../../../../tools/content/lib/start-kit.ts';
import holdout from '../../skelly.deadvox.scenario.holdout/pack/manifest.content.ts';

// The hand-drawn baseline stocks the same supplies as Holdout's stores, so the look depends on their owners as
// Holdout does.
export default packManifest({
  id: 'skelly.deadvox.scenario.holdout.stores-look',
  tier: 'scenario',
  optIn: true,
  content: ['layouts', 'starts'],
  dependencies: dependencies(['skelly.deadvox.scenario.holdout', ...holdout.dependencies]),
});
