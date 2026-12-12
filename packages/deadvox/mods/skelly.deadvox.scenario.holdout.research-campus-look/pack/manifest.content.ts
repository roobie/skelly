import { packManifest } from '../../../../../tools/content/lib/pack-manifest.ts';
import { dependencies } from '../../../../../tools/content/lib/start-kit.ts';

export default packManifest({
  id: 'skelly.deadvox.scenario.holdout.research-campus-look',
  tier: 'scenario',
  optIn: true,
  debugOnly: true,
  content: ['research-campus-look'],
  dependencies: dependencies(['skelly.deadvox.scenario.holdout']),
  overrides: [{ pack: 'skelly.deadvox.scenario.holdout', entry: 'scenarios:holdout' }],
});
