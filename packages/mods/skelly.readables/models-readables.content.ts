import { glb, itemPresentation } from '../../../tools/content/lib/item-presentation.ts';
import { usedModels } from '../../../tools/content/lib/used-models.ts';
import index from '../../skelly-assets/built/skelly.readables/things/index.json' with { type: 'json' };
import manuals from '../skelly.manuals/manuals-items.json' with { type: 'json' };
import metadata from './presentation/item-materials.json' with { type: 'json' };
import readables from './readables.json' with { type: 'json' };

export default itemPresentation(metadata, {
  paper_sheet: ['paper', 'paper'],
  notebook: ['paper', 'paper'],
  folded_note: ['paper', 'paper'],
}).pack({
  models: [glb('paper_sheet'), glb('folded_note'), ...usedModels(index, [readables, manuals])],
});
