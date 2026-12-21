import { packManifest } from '../../../../../tools/content/lib/pack-manifest.ts';
import { dependencies } from '../../../../../tools/content/lib/start-kit.ts';

// The look runs the thermal plant's module from the start, so it replaces that module's blueprint with the hum look's,
// which has no seeded failure.
export default packManifest({
  id: 'skelly.deadvox.scenario.charger-instruments-look',
  tier: 'scenario',
  optIn: true,
  content: ['running-plant', 'load-bank', 'long-life-charger', 'starts'],
  dependencies: dependencies(['skelly.electric-power', 'skelly.household-electrical', 'skelly.building-blocks']),
  overrides: [{ pack: 'skelly.electric-power', entry: 'partBlueprints:turbo_generator' }],
});
