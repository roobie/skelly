import { packManifest } from '../../../../tools/content/lib/pack-manifest.ts';

export default packManifest({
  id: 'skelly.packaged-foods',
  tier: 'theme',
  content: ['packaged-foods-items'],
  dependencies: ['skelly.basic-foods', 'skelly.hand-tools', 'skelly.inventory'],
});
