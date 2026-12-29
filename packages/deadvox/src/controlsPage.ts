/** The controls page: the default keys, the interface pack's texts and cursor, and no game. */

import { buildRegistry } from '@skelly/engine/content';
import { claimed } from '@skelly/engine/inventory';
import { applyUiTokens, controlsPageAddress, mountControlsPage } from '@skelly/presentation/controlsPage';
import cursorFile from '../../mods/skelly.ui/cursor.json' with { type: 'json' };
import uiFile from '../../mods/skelly.ui/ui.json' with { type: 'json' };
// The interface row names sounds, and the registry drops a row whose sounds it does not hold.
import soundsFile from '../../mods/skelly.ui/ui-sounds.json' with { type: 'json' };
import { cursorFiles } from './product/cursorFiles.ts';
import { inputBindings, keyboardInput } from './product/input.ts';

const { registry, issues } = buildRegistry([
  { source: '../../../mods/skelly.ui/ui.json', data: uiFile },
  { source: '../../../mods/skelly.ui/cursor.json', data: cursorFile },
  { source: '../../../mods/skelly.ui/ui-sounds.json', data: soundsFile },
]);
const root = document.getElementById('controls-page')!;
const failures = issues.map(({ message }) => message);
applyUiTokens(registry, document.documentElement, {
  report: (message) => failures.push(message),
  files: cursorFiles,
});
const { screenText } = claimed(registry.ui, 'interface')!;
inputBindings.setPointerLabels(screenText.pointerButtonLabels);
const address = controlsPageAddress(location.search);
if (address.debug) {
  inputBindings.setDebugRun();
  // Only the development tools name actors: their spawn keys.
  void import('../mods/skelly.deadvox.actors/enemies.json').then(({ default: file }) =>
    inputBindings.setSpawnActorNames(file.actors),
  );
}
mountControlsPage({ root, text: screenText.controlsPage, keyboard: keyboardInput, address });
if (failures.length > 0) {
  const report = document.createElement('p');
  report.setAttribute('role', 'alert');
  report.textContent = failures.join('; ');
  root.before(report);
}
void inputBindings.loadLayout();
