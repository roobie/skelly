import { packManifest } from '../../../../../tools/content/lib/pack-manifest.ts';
import { dependencies } from '../../../../../tools/content/lib/start-kit.ts';
import layoutsTestHouse from '../../skelly.deadvox.scenario.test-house/layouts-test-house.json' with { type: 'json' };

const [layout] = layoutsTestHouse.layouts;
if (layout === undefined) {
  throw new Error('the test-house scenario has no layout to override');
}
const scenario = 'skelly.deadvox.scenario.test-house';

export default packManifest({
  id: 'skelly.deadvox.scenario.test-house.debug',
  tier: 'scenario',
  optIn: true,
  debugOnly: true,
  content: ['layouts', 'starts'],
  dependencies: dependencies([
    scenario,
    'skelly.building-blocks',
    'skelly.chemical-lights',
    'skelly.containers',
    'skelly.deadvox.buildings',
    'skelly.deadvox.site-generation',
    'skelly.electric-power',
    'skelly.electronics',
    'skelly.firearms',
    'skelly.flame-tools',
    'skelly.fuel',
    'skelly.ground-vehicles',
    'skelly.manuals',
    'skelly.manufactured-blocks',
    'skelly.materials',
    'skelly.readables',
    'skelly.structures',
    'skelly.weathering',
  ]),
  overrides: [{ pack: scenario, entry: `layouts:${layout.id}` }],
});
