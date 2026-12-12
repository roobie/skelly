import { packManifest } from '../../../../../tools/content/lib/pack-manifest.ts';

export default packManifest({
  id: 'skelly.deadvox.scenario.debug',
  tier: 'scenario',
  optIn: true,
  debugOnly: true,
  debugStartKit: true,
  content: ['catalogue', 'debug-items'],
  dependencies: [
    'skelly.deadvox.buildings',
    'skelly.deadvox.camp',
    'skelly.deadvox.crisis-hq',
    'skelly.deadvox.labs.underground',
    'skelly.deadvox.rural-sites',
    'skelly.deadvox.woods',
    'skelly.containers',
    'skelly.electric-power',
    'skelly.household-electrical',
    'skelly.natural-world',
    'skelly.readables',
    'skelly.structures',
    'skelly.wearables',
  ],
});
