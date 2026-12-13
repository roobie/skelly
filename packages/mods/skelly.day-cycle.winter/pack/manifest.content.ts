import { packManifest } from '../../../../tools/content/lib/pack-manifest.ts';

const base = 'skelly.day-cycle';

export default packManifest({
  id: 'skelly.day-cycle.winter',
  tier: 'theme',
  optIn: true,
  content: ['dayCycle'],
  dependencies: [base],
  overrides: [{ pack: base, entry: 'dayCycle:dayCycle' }],
});
