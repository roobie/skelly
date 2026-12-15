import { packManifest } from '../../../../../tools/content/lib/pack-manifest.ts';
import { dependencies } from '../../../../../tools/content/lib/start-kit.ts';

// The look runs the thermal plant's module from the start, so it replaces that module's blueprint with one that has no
// seeded failure.
export default packManifest({
  id: 'skelly.deadvox.scenario.holdout.hum-look',
  tier: 'scenario',
  optIn: true,
  content: ['running-plant', 'starts'],
  dependencies: dependencies([
    'skelly.deadvox.scenario.holdout',
    'skelly.deadvox.actors',
    'skelly.electric-power',
    'skelly.senses',
  ]),
  overrides: [{ pack: 'skelly.electric-power', entry: 'partBlueprints:turbo_generator' }],
});
