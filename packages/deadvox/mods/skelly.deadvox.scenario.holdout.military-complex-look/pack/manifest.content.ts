import { packManifest } from '../../../../../tools/content/lib/pack-manifest.ts';
import { dependencies } from '../../../../../tools/content/lib/start-kit.ts';

export default packManifest({
  id: 'skelly.deadvox.scenario.holdout.military-complex-look',
  tier: 'scenario',
  optIn: true,
  debugOnly: true,
  content: ['military-complex-look'],
  dependencies: dependencies(['skelly.deadvox.scenario.holdout', 'skelly.electric-power']),
  overrides: [{ pack: 'skelly.deadvox.scenario.holdout', entry: 'scenarios:holdout' }],
});
