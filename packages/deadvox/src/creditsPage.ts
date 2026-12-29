/** The credits page: every bundled pack's credits, the interface pack's texts and cursor, and no game. */

import { buildRegistry } from '@skelly/engine/content';
import { claimed } from '@skelly/engine/inventory';
import { applyUiTokens, mountCreditsPage } from '@skelly/presentation/creditsPage';
import cursorFile from '../../mods/skelly.ui/cursor.json' with { type: 'json' };
import uiFile from '../../mods/skelly.ui/ui.json' with { type: 'json' };
// The interface row names sounds, and the registry drops a row whose sounds it does not hold.
import soundsFile from '../../mods/skelly.ui/ui-sounds.json' with { type: 'json' };
import { bundledCredits } from './bundledCredits.ts';
import { cursorFiles } from './product/cursorFiles.ts';

const { registry, issues } = buildRegistry([
  { source: '../../../mods/skelly.ui/ui.json', data: uiFile },
  { source: '../../../mods/skelly.ui/cursor.json', data: cursorFile },
  { source: '../../../mods/skelly.ui/ui-sounds.json', data: soundsFile },
]);
const root = document.getElementById('credits-page')!;
const credits = bundledCredits();
const failures = [...issues, ...credits.issues].map(({ message }) => message);
applyUiTokens(registry, document.documentElement, {
  report: (message) => failures.push(message),
  files: cursorFiles,
});
mountCreditsPage(root, credits.manifest, claimed(registry.ui, 'interface')!.screenText.credits);
if (failures.length > 0) {
  const report = document.createElement('p');
  report.setAttribute('role', 'alert');
  report.textContent = failures.join('; ');
  root.before(report);
}
