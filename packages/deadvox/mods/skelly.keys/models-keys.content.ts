import { itemPresentation } from '../../../../tools/content/lib/item-presentation.ts';
import { usedModels } from '../../../../tools/content/lib/used-models.ts';
import index from '../../../skelly-assets/built/skelly.keys/things/index.json' with { type: 'json' };
import camp from '../skelly.deadvox.camp/camp.json' with { type: 'json' };
import ruralPolice from '../skelly.deadvox.rural-sites/rural-police.json' with { type: 'json' };
import templatesMedical from '../skelly.deadvox.rural-sites/templates-medical.json' with { type: 'json' };
import gauntlet from '../skelly.deadvox.scenario.gauntlet.city/gauntlet.json' with { type: 'json' };
import locks from '../skelly.deadvox.scenario.lock-test/locks.json' with { type: 'json' };
import itemsPlaytest from '../skelly.deadvox.scenario.playtest/items-playtest.json' with { type: 'json' };
import metadata from './presentation/item-materials.json' with { type: 'json' };

export default itemPresentation(metadata).pack({
  models: usedModels(index, [camp, templatesMedical, ruralPolice, gauntlet, locks, itemsPlaytest]),
});
