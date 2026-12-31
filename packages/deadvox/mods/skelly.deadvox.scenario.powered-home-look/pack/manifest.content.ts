import { packManifest } from '../../../../../tools/content/lib/pack-manifest.ts';
import { dependencies } from '../../../../../tools/content/lib/start-kit.ts';

export default packManifest({
  id: 'skelly.deadvox.scenario.powered-home-look',
  tier: 'scenario',
  optIn: true,
  content: ['running-plant', 'supply', 'starts'],
  dependencies: dependencies([
    'skelly.electric-power',
    'skelly.household-electrical',
    'skelly.building-blocks',
    'skelly.structures',
    'skelly.deadvox.actors',
    'skelly.deadvox.work-sites',
  ]),
  overrides: [
    // The look runs the module from the start, without its seeded failure, at this look's smaller output.
    { pack: 'skelly.electric-power', entry: 'partBlueprints:turbo_generator' },
    { pack: 'skelly.electric-power', entry: 'powerDevices:turbo_generator' },
    { pack: 'skelly.deadvox.actors', entry: 'actors:shambler' },
    { pack: 'skelly.body', entry: 'body:player' },
  ],
});
