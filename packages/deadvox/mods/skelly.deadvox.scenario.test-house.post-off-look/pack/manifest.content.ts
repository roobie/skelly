import { packManifest } from '../../../../../tools/content/lib/pack-manifest.ts';
import { dependencies } from '../../../../../tools/content/lib/start-kit.ts';

export default packManifest({
  id: 'skelly.deadvox.scenario.test-house.post-off-look',
  tier: 'scenario',
  optIn: true,
  content: ['starts', 'look'],
  dependencies: dependencies(['skelly.deadvox.scenario.test-house.light-look', 'skelly.graphics']),
  overrides: [{ pack: 'skelly.graphics', entry: 'look:core' }],
});
