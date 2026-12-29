import { bundledAssetFiles } from '@skelly/presentation/controlsPage';
import { EXTERNAL_ASSET_ROOT } from './externalRoot.ts';
import { bundledPacks } from './packs.ts';

// Apart from the other asset maps so a page that draws the game's cursor loads nothing else with it.
export const cursorFiles = bundledAssetFiles(
  {
    ...import.meta.glob<string>('../../mods/*/assets/cursors/*.png', { eager: true, query: '?url', import: 'default' }),
    ...import.meta.glob<string>('../../../mods/*/assets/cursors/*.png', {
      eager: true,
      query: '?url',
      import: 'default',
    }),
  },
  bundledPacks,
  EXTERNAL_ASSET_ROOT,
);
