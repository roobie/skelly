import { packManifest } from '../../../../tools/content/lib/pack-manifest.ts';

export default packManifest({
  id: 'skelly.chemical-lights',
  tier: 'theme',
  content: ['chemical-lights-items'],
  dependencies: ['skelly.inventory', 'skelly.light-sources'],
});
