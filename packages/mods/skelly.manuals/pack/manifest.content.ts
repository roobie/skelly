import { packManifest } from '../../../../tools/content/lib/pack-manifest.ts';

export default packManifest({
  id: 'skelly.manuals',
  tier: 'theme',
  content: ['manuals-items'],
  dependencies: [
    'skelly.basic-recipes',
    'skelly.electric-power',
    'skelly.electronics',
    'skelly.firearms',
    'skelly.light-sources',
    'skelly.melee',
    'skelly.readables',
  ],
});
