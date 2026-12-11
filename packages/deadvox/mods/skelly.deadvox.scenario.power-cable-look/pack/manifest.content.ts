import { packManifest } from '../../../../../tools/content/lib/pack-manifest.ts';
import { dependencies } from '../../../../../tools/content/lib/start-kit.ts';

// The look runs the thermal plant's module from the start, so it replaces that module's blueprint with the hum look's,
// which has no seeded failure.
export default packManifest({
  id: 'skelly.deadvox.scenario.power-cable-look',
  tier: 'scenario',
  optIn: true,
  content: ['running-plant', 'starts'],
  dependencies: dependencies([
    'skelly.electric-power',
    'skelly.electronics',
    'skelly.household-electrical',
    'skelly.building-blocks',
    'skelly.materials',
  ]),
  overrides: [{ pack: 'skelly.electric-power', entry: 'partBlueprints:turbo_generator' }],
});
