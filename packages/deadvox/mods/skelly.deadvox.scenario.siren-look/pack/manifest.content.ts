import { packManifest } from '../../../../../tools/content/lib/pack-manifest.ts';
import { dependencies } from '../../../../../tools/content/lib/start-kit.ts';

export default packManifest({
  id: 'skelly.deadvox.scenario.siren-look',
  tier: 'scenario',
  optIn: true,
  content: ['starts'],
  dependencies: dependencies(['skelly.electric-power', 'skelly.building-blocks', 'skelly.deadvox.actors']),
  overrides: [
    { pack: 'skelly.deadvox.actors', entry: 'actors:shambler' },
    { pack: 'skelly.body', entry: 'body:player' },
  ],
});
