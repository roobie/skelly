import { packManifest } from '../../../../../tools/content/lib/pack-manifest.ts';
import { dependencies } from '../../../../../tools/content/lib/start-kit.ts';

export default packManifest({
  id: 'skelly.deadvox.scenario.holdout.tower-encounter',
  tier: 'scenario',
  optIn: true,
  debugOnly: true,
  content: ['encounter'],
  dependencies: dependencies(['skelly.deadvox.scenario.holdout', 'skelly.electric-power', 'skelly.firearms']),
});
